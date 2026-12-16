//! The user's page for a GitLab account, in the shape GitHub's fills (`profile.rs`), for someone whose code lives on
//! GitLab: profile, status, socials, followers, owned projects (stars, top ones, languages), groups for organisations,
//! the contribution calendar (`/users/<name>/calendar.json`, as GitLab's own profile page draws it), and the last
//! year's events counted into commits, merge requests, issues and reviews, and where the commits went. GitLab has no
//! pinned projects nor gists: the top projects stand for the pinned ones, gists stay at zero. Read with the GitLab
//! CLI's token for the host (`gitlab.rs`), never kept.

use std::collections::HashMap;

use chrono::{Datelike, Duration, Local, NaiveDate};
use serde::Deserialize;
use serde_json::Value;

use crate::gitlab::{self, encode};
use crate::profile::{ActiveRepo, Contributions, Day, GitHubProfile, LanguageShare, Org, RepoCard, Social, Status};

type Result<T> = std::result::Result<T, String>;

/// Projects whose languages are read: the most active ones.
const LANGUAGE_PROJECTS: usize = 8;
/// Pages of a hundred events read for the year's counts.
const EVENT_PAGES: usize = 5;

#[derive(Debug, Deserialize)]
struct ApiUser {
    id: u64,
    username: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
    #[serde(default)]
    web_url: String,
    #[serde(default)]
    bio: Option<String>,
    #[serde(default)]
    organization: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    website_url: Option<String>,
    #[serde(default)]
    twitter: Option<String>,
    #[serde(default)]
    linkedin: Option<String>,
    #[serde(default)]
    discord: Option<String>,
    #[serde(default)]
    mastodon: Option<String>,
    #[serde(default)]
    bluesky: Option<String>,
    #[serde(default)]
    github: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    followers: u64,
    #[serde(default)]
    following: u64,
}

/// GitLab's status: its emoji is a name (`coffee`) from GitLab's own set, not a character, so the message alone shows.
#[derive(Debug, Default, Deserialize)]
struct ApiStatus {
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiStatistics {
    #[serde(default)]
    repository_size: u64,
}

#[derive(Debug, Deserialize)]
struct ApiProject {
    id: u64,
    name: String,
    path_with_namespace: String,
    web_url: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    star_count: u64,
    #[serde(default)]
    forks_count: u64,
    #[serde(default)]
    visibility: Option<String>,
    #[serde(default)]
    last_activity_at: Option<String>,
    #[serde(default)]
    forked_from_project: Option<Value>,
    #[serde(default)]
    statistics: Option<ApiStatistics>,
}

#[derive(Debug, Deserialize)]
struct ApiGroup {
    full_path: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
    #[serde(default)]
    web_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiEvent {
    #[serde(default)]
    action_name: String,
    #[serde(default)]
    target_type: Option<String>,
    #[serde(default)]
    project_id: Option<u64>,
    #[serde(default)]
    push_data: Option<ApiPush>,
    #[serde(default)]
    note: Option<ApiNote>,
}

#[derive(Debug, Deserialize)]
struct ApiPush {
    #[serde(default)]
    commit_count: u64,
}

#[derive(Debug, Deserialize)]
struct ApiNote {
    #[serde(default)]
    noteable_type: Option<String>,
}

fn trimmed(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
}

fn card(p: &ApiProject, language: Option<String>) -> RepoCard {
    RepoCard {
        name: p.name.clone(),
        full_name: p.path_with_namespace.clone(),
        description: trimmed(p.description.clone()),
        url: p.web_url.clone(),
        stars: p.star_count,
        forks: p.forks_count,
        language,
        language_color: None,
        private: p.visibility.as_deref() != Some("public"),
        pushed_at: p.last_activity_at.clone(),
    }
}

/// The socials a GitLab profile lists, as links.
fn socials(u: &ApiUser) -> Vec<Social> {
    let handle = |v: &Option<String>| trimmed(v.clone()).map(|h| h.trim_start_matches('@').to_owned());
    let mut out = Vec::new();
    let mut push = |provider: &str, label: Option<String>, url: String| {
        out.push(Social {
            provider: provider.to_owned(),
            label,
            url,
        });
    };
    if let Some(h) = handle(&u.twitter) {
        push("twitter", Some(format!("@{h}")), format!("https://x.com/{h}"));
    }
    if let Some(h) = handle(&u.linkedin) {
        let url = if h.starts_with("http") {
            h.clone()
        } else {
            format!("https://www.linkedin.com/in/{h}")
        };
        push("linkedin", Some(h), url);
    }
    if let Some(h) = handle(&u.github) {
        push(
            "generic",
            Some(format!("github.com/{h}")),
            format!("https://github.com/{h}"),
        );
    }
    if let Some(h) = handle(&u.bluesky) {
        push("bluesky", Some(h.clone()), format!("https://bsky.app/profile/{h}"));
    }
    if let Some(h) = handle(&u.mastodon) {
        // `@name@instance` → `https://instance/@name`.
        if let Some((name, instance)) = h.split_once('@') {
            push("mastodon", Some(format!("@{h}")), format!("https://{instance}/@{name}"));
        }
    }
    if let Some(id) = handle(&u.discord) {
        push(
            "generic",
            Some("Discord".to_owned()),
            format!("https://discord.com/users/{id}"),
        );
    }
    out
}

/// Every day from a year ago (back to a Sunday, as the grid's weeks start) to today, with the calendar's counts.
fn year_of_days(calendar: &HashMap<String, u64>, today: NaiveDate) -> Vec<Day> {
    let mut day = today - Duration::days(364);
    day -= Duration::days(i64::from(day.weekday().num_days_from_sunday()));
    let mut out = Vec::new();
    while day <= today {
        let date = day.format("%Y-%m-%d").to_string();
        out.push(Day {
            count: calendar.get(&date).copied().unwrap_or(0),
            date,
        });
        day += Duration::days(1);
    }
    out
}

/// What the year's events add up to: commits, merge requests opened, issues opened, reviews (approvals and comments on
/// merge requests), and the commits per project.
#[derive(Debug, Default, PartialEq, Eq)]
struct Counts {
    commits: u64,
    merge_requests: u64,
    issues: u64,
    reviews: u64,
    by_project: HashMap<u64, u64>,
}

fn count(events: &[ApiEvent]) -> Counts {
    let mut c = Counts::default();
    for e in events {
        let target = e.target_type.as_deref().unwrap_or_default();
        match e.action_name.as_str() {
            "pushed to" | "pushed new" => {
                let commits = e.push_data.as_ref().map_or(0, |p| p.commit_count);
                c.commits += commits;
                if let Some(id) = e.project_id {
                    *c.by_project.entry(id).or_default() += commits;
                }
            }
            "opened" if target == "MergeRequest" => c.merge_requests += 1,
            "opened" if target == "Issue" => c.issues += 1,
            "approved" => c.reviews += 1,
            "commented on"
                if e.note.as_ref().and_then(|n| n.noteable_type.as_deref()) == Some("MergeRequest")
                    || target == "DiffNote" =>
            {
                c.reviews += 1;
            }
            _ => {}
        }
    }
    c
}

/// The languages over the projects read, weighted by each project's repository size when GitLab gives it.
fn languages(read: &[(&ApiProject, HashMap<String, f64>)]) -> Vec<LanguageShare> {
    let mut totals: HashMap<String, f64> = HashMap::new();
    for (project, shares) in read {
        let size = project
            .statistics
            .as_ref()
            .map_or(0, |s| s.repository_size)
            .max(1_000_000) as f64;
        for (language, percent) in shares {
            *totals.entry(language.clone()).or_default() += size * percent / 100.0;
        }
    }
    let mut out: Vec<LanguageShare> = totals
        .into_iter()
        .map(|(name, bytes)| LanguageShare {
            name,
            color: None,
            bytes: bytes.round() as u64,
        })
        .collect();
    out.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.name.cmp(&b.name)));
    out
}

/// The page's data for the GitLab account linked on `host` (the first linked one when `None`).
pub(crate) async fn read(host: &str) -> Result<GitHubProfile> {
    let token = gitlab::token_for(host).await?;
    let token = Some(token.as_str());
    let client = gitlab::client()?;
    let user: ApiUser = gitlab::get(&client, host, token, "/user").await?;
    let status: ApiStatus = gitlab::get(&client, host, token, "/user/status")
        .await
        .unwrap_or_default();
    let (mut projects, total): (Vec<ApiProject>, Option<usize>) = gitlab::get_counted(
        &client,
        host,
        token,
        "/projects?owned=true&statistics=true&per_page=100&order_by=last_activity_at",
        "x-total",
    )
    .await?;
    let groups: Vec<ApiGroup> = gitlab::get(
        &client,
        host,
        token,
        "/groups?min_access_level=10&top_level_only=true&per_page=24&order_by=name",
    )
    .await
    .unwrap_or_default();

    // The most active own projects' languages, and each one's main language.
    let mut read_languages = Vec::new();
    for p in projects
        .iter()
        .filter(|p| p.forked_from_project.is_none())
        .take(LANGUAGE_PROJECTS)
    {
        let path = format!("/projects/{}/languages", p.id);
        if let Ok(shares) = gitlab::get::<HashMap<String, f64>>(&client, host, token, &path).await {
            read_languages.push((p, shares));
        }
    }
    let main_language: HashMap<u64, String> = read_languages
        .iter()
        .filter_map(|(p, shares)| {
            let top = shares.iter().max_by(|a, b| a.1.total_cmp(b.1))?;
            Some((p.id, top.0.clone()))
        })
        .collect();
    let languages = languages(&read_languages);

    // The year's calendar, as GitLab's profile page draws it; and its events, counted.
    let today = Local::now().date_naive();
    let calendar_url = format!("https://{host}/users/{}/calendar.json", encode(&user.username));
    // A public page of the profile's, not the API: no token goes with it.
    let calendar: HashMap<String, u64> = match client.get(&calendar_url).send().await {
        Ok(r) if r.status().is_success() => r.json().await.unwrap_or_default(),
        _ => HashMap::new(),
    };
    let days = year_of_days(&calendar, today);
    let after = (today - Duration::days(366)).format("%Y-%m-%d");
    let mut events: Vec<ApiEvent> = Vec::new();
    for page in 1..=EVENT_PAGES {
        let path = format!("/users/{}/events?after={after}&per_page=100&page={page}", user.id);
        let Ok(batch) = gitlab::get::<Vec<ApiEvent>>(&client, host, token, &path).await else {
            break;
        };
        let last = batch.len() < 100;
        events.extend(batch);
        if last {
            break;
        }
    }
    let counts = count(&events);

    let stars = projects.iter().map(|p| p.star_count).sum();
    let mut active: Vec<ActiveRepo> = counts
        .by_project
        .iter()
        .filter(|(_, commits)| **commits > 0)
        .filter_map(|(id, commits)| {
            let p = projects.iter().find(|p| p.id == *id)?;
            Some(ActiveRepo {
                repo: card(p, main_language.get(id).cloned()),
                commits: *commits,
            })
        })
        .collect();
    active.sort_by_key(|a| std::cmp::Reverse(a.commits));
    active.truncate(6);
    projects.sort_by_key(|p| std::cmp::Reverse(p.star_count));
    let top_repos: Vec<RepoCard> = projects
        .iter()
        .filter(|p| p.visibility.as_deref() == Some("public") && p.forked_from_project.is_none())
        .take(6)
        .map(|p| card(p, main_language.get(&p.id).cloned()))
        .collect();
    let socials = socials(&user);
    Ok(GitHubProfile {
        provider: "gitlab".into(),
        login: user.username,
        name: trimmed(user.name),
        avatar_url: user.avatar_url.unwrap_or_default(),
        url: user.web_url,
        bio: trimmed(user.bio),
        company: trimmed(user.organization),
        location: trimmed(user.location),
        website: trimmed(user.website_url),
        twitter: trimmed(user.twitter),
        hireable: false,
        created_at: user.created_at.unwrap_or_default(),
        status: trimmed(status.message).map(|message| Status {
            emoji: None,
            emoji_url: None,
            message: Some(message),
        }),
        followers: user.followers,
        following: user.following,
        repositories: total.map_or(projects.len() as u64, |t| t as u64),
        gists: 0,
        stars,
        socials,
        orgs: groups
            .into_iter()
            .map(|g| Org {
                login: g.full_path,
                name: trimmed(g.name),
                avatar_url: g.avatar_url.filter(|u| u.starts_with("https://")).unwrap_or_default(),
                url: g.web_url,
            })
            .collect(),
        // No pinned projects on GitLab: its most starred public ones.
        pinned: top_repos.clone(),
        top_repos,
        active,
        languages,
        contributions: Contributions {
            total: days.iter().map(|d| d.count).sum(),
            commits: counts.commits,
            pull_requests: counts.merge_requests,
            issues: counts.issues,
            reviews: counts.reviews,
            private: 0,
            days,
        },
    })
}

/// The user's page from their GitLab account on `host`, or the first one linked: for someone without GitHub.
#[tauri::command]
pub async fn gitlab_profile(
    store: tauri::State<'_, crate::store::Store>,
    host: Option<String>,
) -> Result<GitHubProfile> {
    let accounts = store.read(|d| d.settings.gitlab.clone());
    let account = match host {
        Some(host) => accounts.into_iter().find(|a| a.host == host),
        None => accounts.into_iter().next(),
    }
    .ok_or("Connect your GitLab account in Settings first.")?;
    read(&account.host).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn counts_the_years_events() {
        let events: Vec<ApiEvent> = serde_json::from_value(json!([
            { "action_name": "pushed to", "project_id": 1, "push_data": { "commit_count": 3 } },
            { "action_name": "pushed new", "project_id": 2, "push_data": { "commit_count": 1 } },
            { "action_name": "pushed to", "project_id": 1, "push_data": { "commit_count": 2 } },
            { "action_name": "opened", "target_type": "MergeRequest" },
            { "action_name": "opened", "target_type": "Issue" },
            { "action_name": "approved", "target_type": "MergeRequest" },
            { "action_name": "commented on", "target_type": "Note", "note": { "noteable_type": "MergeRequest" } },
            { "action_name": "commented on", "target_type": "Note", "note": { "noteable_type": "Issue" } },
            { "action_name": "joined" }
        ]))
        .unwrap();
        let c = count(&events);
        assert_eq!((c.commits, c.merge_requests, c.issues, c.reviews), (6, 1, 1, 2));
        assert_eq!(c.by_project[&1], 5);
    }

    #[test]
    fn lays_the_calendar_on_weeks() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 16).unwrap();
        let calendar = HashMap::from([("2026-12-15".to_owned(), 4), ("2025-12-14".to_owned(), 2)]);
        let days = year_of_days(&calendar, today);
        let first = NaiveDate::parse_from_str(&days[0].date, "%Y-%m-%d").unwrap();
        assert_eq!(first.weekday(), chrono::Weekday::Sun);
        assert_eq!(days.last().unwrap().date, "2026-12-16");
        assert_eq!(days.iter().map(|d| d.count).sum::<u64>(), 6);
    }

    #[test]
    fn reads_socials_and_languages() {
        let user: ApiUser = serde_json::from_value(json!({
            "id": 1, "username": "kai", "web_url": "https://gitlab.com/kai",
            "twitter": "@kai_o", "linkedin": "kai-oduya", "mastodon": "@kai@hachyderm.io", "discord": ""
        }))
        .unwrap();
        let links: Vec<_> = socials(&user).into_iter().map(|s| s.url).collect();
        assert_eq!(
            links,
            [
                "https://x.com/kai_o",
                "https://www.linkedin.com/in/kai-oduya",
                "https://hachyderm.io/@kai"
            ]
        );
        let project = |id: u64, size: u64| ApiProject {
            id,
            name: "p".into(),
            path_with_namespace: "kai/p".into(),
            web_url: String::new(),
            description: None,
            star_count: 0,
            forks_count: 0,
            visibility: None,
            last_activity_at: None,
            forked_from_project: None,
            statistics: Some(ApiStatistics { repository_size: size }),
        };
        let (a, b) = (project(1, 4_000_000), project(2, 1_000_000));
        let shares = languages(&[
            (&a, HashMap::from([("Go".to_owned(), 75.0), ("Shell".to_owned(), 25.0)])),
            (&b, HashMap::from([("Shell".to_owned(), 100.0)])),
        ]);
        let names: Vec<_> = shares.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, ["Go", "Shell"]);
        assert_eq!(shares[0].bytes, 3_000_000);
    }
}
