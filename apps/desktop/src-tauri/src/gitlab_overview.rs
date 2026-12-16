//! What GitLab knows about a project, for the project's overview, its releases and its versions: the twin of
//! `repo_overview.rs`, in its shapes, on gitlab.com or a self-hosted instance. Read with the GitLab CLI's token for the
//! host when it has one (public projects without). GitLab has no watchers count nor Pages link in its API: they stay
//! empty; the weekly commit counts are counted from the year's commits.

use base64::Engine;
use serde::Deserialize;

use crate::gitlab::{self, encode};
use crate::repo::Provider;
use crate::repo_overview::{Commit, Contributor, Language, Release, RepoOverview, RepoSummary, Week};

type Result<T> = std::result::Result<T, String>;

/// Pages of a hundred commits read for the year's activity: a busier project shows its latest weeks only.
const ACTIVITY_PAGES: usize = 5;
const WEEK: u64 = 7 * 24 * 3600;

#[derive(Debug, Deserialize)]
struct ApiProject {
    path_with_namespace: String,
    web_url: String,
    description: Option<String>,
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default)]
    tag_list: Vec<String>,
    #[serde(default)]
    star_count: u64,
    #[serde(default)]
    forks_count: u64,
    /// Absent when the project's issues are off.
    #[serde(default)]
    open_issues_count: Option<u64>,
    /// `None` for an empty repository.
    default_branch: Option<String>,
    readme_url: Option<String>,
    license: Option<ApiLicense>,
    #[serde(default)]
    visibility: Option<String>,
    #[serde(default)]
    archived: bool,
    last_activity_at: Option<String>,
    created_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiLicense {
    nickname: Option<String>,
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiRelease {
    tag_name: String,
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    released_at: Option<String>,
    #[serde(default)]
    upcoming_release: bool,
    #[serde(rename = "_links", default)]
    links: Option<ApiReleaseLinks>,
}

#[derive(Debug, Deserialize)]
struct ApiReleaseLinks {
    #[serde(rename = "self")]
    page: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiTag {
    name: String,
}

#[derive(Debug, Deserialize)]
struct ApiContributor {
    name: String,
    #[serde(default)]
    email: Option<String>,
    commits: u64,
}

#[derive(Debug, Deserialize)]
struct ApiCommit {
    id: String,
    title: String,
    author_name: Option<String>,
    authored_date: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    web_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiAvatar {
    avatar_url: Option<String>,
}

/// A release, with its notes, as the Releases tab and the versions list need it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Published {
    pub tag: String,
    pub name: Option<String>,
    /// Markdown.
    pub body: String,
    pub published_at: Option<String>,
    pub prerelease: bool,
    pub url: String,
}

fn project_api(path: &str) -> String {
    format!("/projects/{}", encode(path))
}

/// The project's page, numbers, README, languages, releases, tags, contributors, last commits and weekly activity.
pub(crate) async fn overview(host: &str, path: &str) -> Result<RepoOverview> {
    let token = gitlab::maybe_token(host).await;
    let client = gitlab::client()?;
    let base = project_api(path);
    let project: ApiProject = gitlab::get(&client, host, token.as_deref(), &format!("{base}?license=true")).await?;
    let branch = project.default_branch.clone().unwrap_or_else(|| "main".to_owned());

    // The rest at the same time; a part that fails is left empty rather than failing the page.
    let spawn = |suffix: String| {
        (
            client.clone(),
            host.to_owned(),
            token.clone(),
            format!("{base}{suffix}"),
        )
    };
    let (c, h, t, u) = spawn("/languages".into());
    let languages = tauri::async_runtime::spawn(async move {
        gitlab::get::<serde_json::Map<String, serde_json::Value>>(&c, &h, t.as_deref(), &u).await
    });
    let (c, h, t, u) = spawn("/releases?per_page=6".into());
    let releases =
        tauri::async_runtime::spawn(async move { gitlab::get::<Vec<ApiRelease>>(&c, &h, t.as_deref(), &u).await });
    let (c, h, t, u) = spawn("/repository/tags?per_page=8".into());
    let tags = tauri::async_runtime::spawn(async move { gitlab::get::<Vec<ApiTag>>(&c, &h, t.as_deref(), &u).await });
    let (c, h, t, u) = spawn("/repository/contributors?order_by=commits&sort=desc&per_page=12".into());
    let contributors =
        tauri::async_runtime::spawn(async move { gitlab::get::<Vec<ApiContributor>>(&c, &h, t.as_deref(), &u).await });
    let (c, h, t, u) = spawn("/repository/commits?per_page=8".into());
    let commits =
        tauri::async_runtime::spawn(async move { gitlab::get::<Vec<ApiCommit>>(&c, &h, t.as_deref(), &u).await });
    let now = crate::projects::now() / 1000;
    let since = iso_date(now.saturating_sub(52 * WEEK));
    let (c, h, t, u) = spawn(format!("/repository/commits?since={since}&per_page=100"));
    let activity = tauri::async_runtime::spawn(async move {
        let mut dates = Vec::new();
        // Every page full: the year's commits were not all read.
        let mut capped = true;
        for page in 1..=ACTIVITY_PAGES {
            let batch = gitlab::get::<Vec<ApiCommit>>(&c, &h, t.as_deref(), &format!("{u}&page={page}")).await?;
            let done = batch.len() < 100;
            dates.extend(batch.into_iter().filter_map(|c| c.created_at.or(c.authored_date)));
            if done {
                capped = false;
                break;
            }
        }
        Ok::<_, String>((dates, capped))
    });
    let readme_file = project.readme_url.as_deref().and_then(|u| readme_path(u, &branch));
    let readme = match &readme_file {
        Some(file) => readme_html(&client, host, token.as_deref(), path, &branch, file).await,
        None => None,
    };

    let mut languages = languages_of(languages.await.ok().and_then(Result::ok).unwrap_or_default());
    languages.sort_by_key(|l| std::cmp::Reverse(l.bytes));
    let releases = releases_of(releases.await.ok().and_then(Result::ok).unwrap_or_default())
        .into_iter()
        .map(|r| Release {
            tag: r.tag,
            name: r.name,
            published_at: r.published_at,
            url: r.url,
            prerelease: r.prerelease,
        })
        .collect();
    let tags = tags
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        .map(|t| t.name)
        .collect();
    let contributors = contributors.await.ok().and_then(Result::ok).unwrap_or_default();
    let contributors = with_avatars(&client, host, token.as_deref(), &project.web_url, &branch, contributors).await;
    let commits = commits
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        .map(commit_of)
        .collect();
    let activity = activity
        .await
        .ok()
        .and_then(Result::ok)
        .map(|(dates, capped)| weeks_of(&dates, now, capped));

    Ok(RepoOverview {
        provider: Provider::Gitlab,
        path: project.path_with_namespace,
        url: project.web_url,
        description: project.description.filter(|d| !d.trim().is_empty()),
        homepage: None,
        pages: None,
        topics: if project.topics.is_empty() {
            project.tag_list
        } else {
            project.topics
        },
        stars: project.star_count,
        forks: project.forks_count,
        watchers: 0,
        open_issues: project.open_issues_count.unwrap_or(0),
        default_branch: branch,
        license: project.license.and_then(|l| l.nickname.or(l.name)),
        private: project.visibility.as_deref() != Some("public"),
        archived: project.archived,
        pushed_at: project.last_activity_at,
        created_at: project.created_at,
        languages,
        readme_html: readme,
        readme_path: readme_file,
        releases,
        tags,
        contributors,
        commits,
        activity,
    })
}

/// A few numbers of a project: the overview's "All repositories".
pub(crate) async fn summary(host: &str, path: &str) -> Result<RepoSummary> {
    let token = gitlab::maybe_token(host).await;
    let client = gitlab::client()?;
    let base = project_api(path);
    let project: ApiProject = gitlab::get(&client, host, token.as_deref(), &base).await?;
    let languages = gitlab::get::<serde_json::Map<String, serde_json::Value>>(
        &client,
        host,
        token.as_deref(),
        &format!("{base}/languages"),
    )
    .await
    .unwrap_or_default();
    let mut languages = languages_of(languages);
    languages.sort_by_key(|l| std::cmp::Reverse(l.bytes));
    let latest =
        gitlab::get::<Vec<ApiRelease>>(&client, host, token.as_deref(), &format!("{base}/releases?per_page=1"))
            .await
            .unwrap_or_default();
    // GitLab counts the open merge requests in `x-total`.
    let merge_requests = gitlab::get_counted::<Vec<serde_json::Value>>(
        &client,
        host,
        token.as_deref(),
        &format!("{base}/merge_requests?state=opened&per_page=1"),
        "x-total",
    )
    .await
    .ok()
    .and_then(|(_, total)| total)
    .unwrap_or(0);
    Ok(RepoSummary {
        provider: Provider::Gitlab,
        path: project.path_with_namespace,
        url: project.web_url,
        private: project.visibility.as_deref() != Some("public"),
        archived: project.archived,
        pushed_at: project.last_activity_at,
        stars: project.star_count,
        forks: project.forks_count,
        watchers: 0,
        open_issues: project.open_issues_count.unwrap_or(0),
        open_pull_requests: merge_requests as u64,
        languages,
        latest_release: releases_of(latest).into_iter().next().map(|r| Release {
            tag: r.tag,
            name: r.name,
            published_at: r.published_at,
            url: r.url,
            prerelease: r.prerelease,
        }),
    })
}

/// The project's releases, newest first, with their notes.
pub(crate) async fn releases(host: &str, path: &str, per_page: u32) -> Result<Vec<Published>> {
    let token = gitlab::maybe_token(host).await;
    let client = gitlab::client()?;
    let list: Vec<ApiRelease> = gitlab::get(
        &client,
        host,
        token.as_deref(),
        &format!("{}/releases?per_page={per_page}", project_api(path)),
    )
    .await?;
    Ok(releases_of(list))
}

/// The project's latest tags' names.
pub(crate) async fn tags(host: &str, path: &str, per_page: u32) -> Result<Vec<String>> {
    let token = gitlab::maybe_token(host).await;
    let client = gitlab::client()?;
    let list: Vec<ApiTag> = gitlab::get(
        &client,
        host,
        token.as_deref(),
        &format!("{}/repository/tags?per_page={per_page}", project_api(path)),
    )
    .await?;
    Ok(list.into_iter().map(|t| t.name).collect())
}

/// GitLab has no pre-releases: an upcoming release (dated in the future) is shown as one.
fn releases_of(list: Vec<ApiRelease>) -> Vec<Published> {
    list.into_iter()
        .map(|r| Published {
            name: r.name.filter(|n| !n.trim().is_empty() && *n != r.tag_name),
            body: r.description.unwrap_or_default(),
            published_at: r.released_at,
            prerelease: r.upcoming_release,
            url: r.links.and_then(|l| l.page).unwrap_or_default(),
            tag: r.tag_name,
        })
        .collect()
}

/// GitLab gives each language's share in percent: kept as weights (hundredths of a percent), which is all the
/// overview reads of them.
fn languages_of(map: serde_json::Map<String, serde_json::Value>) -> Vec<Language> {
    map.into_iter()
        .map(|(name, share)| Language {
            name,
            bytes: (share.as_f64().unwrap_or(0.0) * 100.0).round() as u64,
        })
        .collect()
}

fn commit_of(c: ApiCommit) -> Commit {
    Commit {
        title: c.title,
        author: c.author_name.unwrap_or_default(),
        avatar: None,
        date: c.authored_date.or(c.created_at),
        sha: c.id,
        url: c.web_url,
    }
}

/// Contributors by name (GitLab knows them by their commits' emails), with their avatar when GitLab has one.
async fn with_avatars(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    web_url: &str,
    branch: &str,
    list: Vec<ApiContributor>,
) -> Vec<Contributor> {
    let tasks: Vec<_> = list
        .into_iter()
        .map(|c| {
            let (client, host, token) = (client.clone(), host.to_owned(), token.map(str::to_owned));
            let url = format!("{web_url}/-/commits/{}?author={}", encode(branch), encode(&c.name));
            tauri::async_runtime::spawn(async move {
                let avatar = match &c.email {
                    Some(email) => gitlab::get::<ApiAvatar>(
                        &client,
                        &host,
                        token.as_deref(),
                        &format!("/avatar?email={}&size=48", encode(email)),
                    )
                    .await
                    .ok()
                    .and_then(|a| a.avatar_url),
                    None => None,
                };
                Contributor {
                    login: c.name,
                    avatar: avatar.unwrap_or_default(),
                    url,
                    contributions: c.commits,
                }
            })
        })
        .collect();
    let mut out: Vec<Contributor> = Vec::new();
    for task in tasks {
        if let Ok(c) = task.await {
            // One person committing under two emails is listed once.
            match out.iter_mut().find(|o| o.login == c.login) {
                Some(o) => {
                    o.contributions += c.contributions;
                    if o.avatar.is_empty() {
                        o.avatar = c.avatar;
                    }
                }
                None => out.push(c),
            }
        }
    }
    out.sort_by_key(|c| std::cmp::Reverse(c.contributions));
    out
}

/// The README's path in the repository, from its page's URL (`…/-/blob/main/docs/README.md`).
fn readme_path(url: &str, branch: &str) -> Option<String> {
    let rest = url.split_once("/-/blob/")?.1;
    let path = rest
        .strip_prefix(&format!("{branch}/"))
        .or_else(|| rest.split_once('/').map(|(_, p)| p))?;
    let path = path.split(['?', '#']).next().unwrap_or(path);
    (!path.is_empty()).then(|| crate::repo_overview::percent_decode(path))
}

/// The README rendered by GitLab, its pictures from the repository put in as data (a private project's files cannot
/// be read by the page) and its links made absolute.
async fn readme_html(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    path: &str,
    branch: &str,
    file: &str,
) -> Option<String> {
    let raw = gitlab::get_raw(
        client,
        host,
        token,
        &format!(
            "{}/repository/files/{}/raw?ref={}",
            project_api(path),
            encode(file),
            encode(branch)
        ),
    )
    .await
    .ok()
    .flatten()?;
    let text = String::from_utf8_lossy(&raw).into_owned();
    let html = gitlab::render_markdown(client, host, token, path, &text).await.ok()?;
    let html = eager_images(&html);
    let dir = file.rsplit_once('/').map_or("", |(dir, _)| dir);
    Some(absolute_links(
        &inline_images(client, host, token, path, branch, dir, html).await,
        host,
    ))
}

/// GitLab's rendered images load lazily: their real address is in `data-src`, a placeholder in `src`. Put it back in
/// `src`.
fn eager_images(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find("<img") {
        out.push_str(&rest[..at]);
        let end = rest[at..].find('>').map_or(rest.len(), |e| at + e + 1);
        let tag = &rest[at..end];
        out.push_str(&match attribute(tag, "data-src") {
            Some(real) => {
                let tag = match attribute(tag, "src") {
                    Some(placeholder) => tag.replacen(&format!(" src=\"{placeholder}\""), "", 1),
                    None => tag.to_owned(),
                };
                tag.replacen(&format!(" data-src=\"{real}\""), &format!(" src=\"{real}\""), 1)
            }
            None => tag.to_owned(),
        });
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// An attribute's value in a tag, as written.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let start = tag.find(&format!(" {name}=\""))? + name.len() + 3;
    let len = tag[start..].find('"')?;
    Some(&tag[start..start + len])
}

/// Links and pictures GitLab wrote from the host's root (`/group/project/-/blob/…`) get the host.
fn absolute_links(html: &str, host: &str) -> String {
    // Protocol-relative ones (`//cdn…`) are set apart first, then made https.
    html.replace("href=\"//", "href=\"\u{1}")
        .replace("src=\"//", "src=\"\u{1}")
        .replace("href=\"/", &format!("href=\"https://{host}/"))
        .replace("src=\"/", &format!("src=\"https://{host}/"))
        .replace("href=\"\u{1}", "href=\"https://")
        .replace("src=\"\u{1}", "src=\"https://")
}

/// The repository file a picture points at: relative to the README's folder, or a `/-/raw/` or `/-/blob/` link into
/// this project (from the host's root, or full). `None` for anything else.
fn repo_file(src: &str, host: &str, project: &str, dir: &str) -> Option<String> {
    let src = src.split(['?', '#']).next().unwrap_or(src);
    let root = format!("/{project}/-/");
    let full = format!("https://{host}{root}");
    let inside = src.strip_prefix(&full).or_else(|| src.strip_prefix(&root));
    let path = if let Some(rest) = inside {
        let (kind, rest) = rest.split_once('/')?;
        if kind != "raw" && kind != "blob" {
            return None;
        }
        // The ref is taken as one segment.
        rest.split_once('/')?.1.to_owned()
    } else if src.contains(':') || src.starts_with('/') || src.is_empty() {
        return None;
    } else if dir.is_empty() {
        src.to_owned()
    } else {
        format!("{dir}/{src}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    let decoded = crate::repo_overview::percent_decode(&parts.join("/"));
    (!decoded.is_empty()).then_some(decoded)
}

async fn inline_images(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    project: &str,
    branch: &str,
    dir: &str,
    html: String,
) -> String {
    const MAX_IMAGES: usize = 20;
    const MAX_BYTES: usize = 3 * 1024 * 1024;
    let mut wanted: Vec<(String, String)> = Vec::new();
    for src in crate::repo_overview::image_sources(&html) {
        if wanted.len() >= MAX_IMAGES || wanted.iter().any(|(s, _)| *s == src) {
            continue;
        }
        if let Some(file) = repo_file(&src, host, project, dir) {
            wanted.push((src, file));
        }
    }
    let tasks: Vec<_> = wanted
        .into_iter()
        .map(|(src, file)| {
            let (client, host, token) = (client.clone(), host.to_owned(), token.map(str::to_owned));
            let url = format!(
                "{}/repository/files/{}/raw?ref={}",
                project_api(project),
                encode(&file),
                encode(branch)
            );
            tauri::async_runtime::spawn(async move {
                let bytes = gitlab::get_raw(&client, &host, token.as_deref(), &url)
                    .await
                    .ok()
                    .flatten()?;
                let mime = crate::repo_overview::mime_of(&file)?;
                (bytes.len() <= MAX_BYTES).then(|| {
                    let data = base64::engine::general_purpose::STANDARD.encode(bytes);
                    (src, format!("data:{mime};base64,{data}"))
                })
            })
        })
        .collect();
    let mut html = html;
    for task in tasks {
        if let Ok(Some((src, data))) = task.await {
            html = html.replace(&format!("src=\"{src}\""), &format!("src=\"{data}\""));
        }
    }
    html
}

/// Commits per week over the last 52 weeks, oldest first, each week from its Sunday as GitHub counts them. When the
/// year's commits were not all read (`capped`), the weeks before the oldest one read are left out rather than shown
/// empty.
fn weeks_of(dates: &[String], now: u64, capped: bool) -> Vec<Week> {
    // 1970-01-01 was a Thursday: Sundays fall 3 days after a multiple of 7 days.
    let sunday = |t: u64| (t.saturating_sub(3 * 24 * 3600)) / WEEK * WEEK + 3 * 24 * 3600;
    let this_week = sunday(now);
    let first = this_week.saturating_sub(51 * WEEK);
    let mut weeks: Vec<Week> = (0..52)
        .map(|i| Week {
            week: first + i * WEEK,
            total: 0,
        })
        .collect();
    let times: Vec<u64> = dates.iter().filter_map(|d| unix_seconds(d)).collect();
    for t in &times {
        if *t >= first {
            let i = ((sunday(*t) - first) / WEEK) as usize;
            if let Some(w) = weeks.get_mut(i) {
                w.total += 1;
            }
        }
    }
    if capped && let Some(oldest) = times.iter().min() {
        let from = sunday(*oldest);
        weeks.retain(|w| w.week >= from);
    }
    weeks
}

/// `2026-12-10T09:12:00.000+01:00` in Unix seconds (UTC).
fn unix_seconds(iso: &str) -> Option<u64> {
    let (date, time) = iso.split_once('T')?;
    let mut d = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let clock: String = time.chars().take(8).collect();
    let mut t = clock.split(':').map(|p| p.parse::<i64>().ok());
    let (hh, mm, ss) = (t.next()??, t.next()??, t.next()??);
    // An offset after the time, `+01:00` or `-05:00`; `Z` is none.
    let zone = &time[8.min(time.len())..];
    let zone = zone.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let offset = match zone.chars().next() {
        Some(sign @ ('+' | '-')) => {
            let mut z = zone[1..].split(':').map(|p| p.parse::<i64>().ok());
            let minutes = z.next()?? * 60 + z.next().flatten().unwrap_or(0);
            if sign == '+' { minutes * 60 } else { -minutes * 60 }
        }
        _ => 0,
    };
    let days = days_from_civil(y, m, day);
    u64::try_from(days * 86400 + hh * 3600 + mm * 60 + ss - offset).ok()
}

/// Days since 1970-01-01 of a date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Unix seconds as `YYYY-MM-DDTHH:MM:SSZ`.
fn iso_date(seconds: u64) -> String {
    let days = (seconds / 86400) as i64;
    let rest = seconds % 86400;
    // The inverse of `days_from_civil`.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_project() {
        // GET /api/v4/projects/halden%2Fstore%2Femail-worker?license=true, as recorded (fields trimmed).
        let project: ApiProject = serde_json::from_str(
            r#"{"id":41,"description":"Sends the store's emails","name":"email-worker",
                "path_with_namespace":"halden/store/email-worker","default_branch":"main","tag_list":["email"],
                "topics":["email","queue"],"web_url":"https://gitlab.com/halden/store/email-worker",
                "readme_url":"https://gitlab.com/halden/store/email-worker/-/blob/main/docs/README.md",
                "forks_count":1,"star_count":4,"last_activity_at":"2026-12-10T09:12:00.000Z",
                "created_at":"2026-02-01T10:00:00.000Z","visibility":"internal","archived":false,
                "open_issues_count":3,"license":{"key":"mit","name":"MIT License","nickname":null}}"#,
        )
        .unwrap();
        assert_eq!(project.open_issues_count, Some(3));
        assert_eq!(project.license.unwrap().name.as_deref(), Some("MIT License"));
        assert_eq!(
            readme_path(project.readme_url.as_deref().unwrap(), "main").as_deref(),
            Some("docs/README.md")
        );
        assert_eq!(
            readme_path("https://gitlab.com/a/b/-/blob/release/2.0/README%20x.md", "develop").as_deref(),
            Some("2.0/README x.md")
        );
        // A project without issues nor a branch yet.
        let empty: ApiProject = serde_json::from_str(
            r#"{"path_with_namespace":"a/b","web_url":"https://gitlab.com/a/b","description":null,
                "default_branch":null,"readme_url":null,"license":null,"last_activity_at":null,"created_at":null}"#,
        )
        .unwrap();
        assert_eq!((empty.open_issues_count, empty.default_branch), (None, None));
    }

    #[test]
    fn reads_releases_languages_and_commits() {
        // GET /projects/:id/releases, as recorded.
        let list: Vec<ApiRelease> = serde_json::from_str(
            r#"[{"name":"Faster sends","tag_name":"v1.8.2","description":"- Batches","released_at":"2026-12-07T10:00:00.000Z",
                 "upcoming_release":false,"_links":{"self":"https://gitlab.com/halden/store/email-worker/-/releases/v1.8.2"}},
                {"name":"v1.9.0","tag_name":"v1.9.0","description":null,"released_at":"2027-01-10T10:00:00.000Z",
                 "upcoming_release":true}]"#,
        )
        .unwrap();
        let releases = releases_of(list);
        assert_eq!(releases[0].name.as_deref(), Some("Faster sends"));
        assert_eq!(releases[0].body, "- Batches");
        assert_eq!(
            releases[0].url,
            "https://gitlab.com/halden/store/email-worker/-/releases/v1.8.2"
        );
        assert!(!releases[0].prerelease);
        // Named after its tag: no name of its own; upcoming: a pre-release.
        assert_eq!(releases[1].name, None);
        assert!(releases[1].prerelease);

        let mut languages =
            languages_of(serde_json::from_str(r#"{"TypeScript":71.52,"Go":28.0,"Shell":0.48}"#).unwrap());
        languages.sort_by_key(|l| std::cmp::Reverse(l.bytes));
        assert_eq!(
            languages.iter().map(|l| (l.name.as_str(), l.bytes)).collect::<Vec<_>>(),
            [("TypeScript", 7152), ("Go", 2800), ("Shell", 48)]
        );

        let commit: ApiCommit = serde_json::from_str(
            r#"{"id":"ed899a2f4b50b4370feeea94676502b42383c746","short_id":"ed899a2f","title":"Retry failed sends",
                "author_name":"Jules Marchand","author_email":"jules@halden.dev","authored_date":"2026-12-10T09:12:00.000+01:00",
                "created_at":"2026-12-10T09:12:00.000+01:00","message":"Retry failed sends\n\nThree times.",
                "web_url":"https://gitlab.com/halden/store/email-worker/-/commit/ed899a2f"}"#,
        )
        .unwrap();
        let c = commit_of(commit);
        assert_eq!(
            (c.title.as_str(), c.author.as_str()),
            ("Retry failed sends", "Jules Marchand")
        );
        assert_eq!(c.avatar, None);
    }

    #[test]
    fn counts_commits_by_week() {
        assert_eq!(unix_seconds("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(unix_seconds("2026-12-10T09:12:00.000Z"), Some(1_796_893_920));
        assert_eq!(unix_seconds("2026-12-10T10:12:00.000+01:00"), Some(1_796_893_920));
        assert_eq!(unix_seconds("2026-12-10T04:12:00-05:00"), Some(1_796_893_920));
        assert_eq!(iso_date(1_796_893_920), "2026-12-10T09:12:00Z");
        assert_eq!(iso_date(0), "1970-01-01T00:00:00Z");

        // Thursday 2026-12-10: its week's Sunday is 2026-12-06.
        let now = 1_796_893_920;
        let dates = vec![
            "2026-12-10T09:00:00Z".to_owned(),
            "2026-12-06T00:30:00Z".to_owned(),
            "2026-12-05T23:00:00Z".to_owned(),
            "2024-01-01T00:00:00Z".to_owned(),
        ];
        let weeks = weeks_of(&dates, now, false);
        assert_eq!(weeks.len(), 52);
        let last = weeks.last().unwrap();
        assert_eq!(iso_date(last.week), "2026-12-06T00:00:00Z");
        assert_eq!(last.total, 2);
        assert_eq!(weeks[50].total, 1);
        assert_eq!(weeks.iter().map(|w| w.total).sum::<u64>(), 3);
        // Not all read: only the weeks from the oldest one read.
        let capped = weeks_of(&dates[..2], now, true);
        assert_eq!(capped.len(), 1);
    }

    #[test]
    fn inlines_and_fixes_a_rendered_readme() {
        // POST /api/v4/markdown with `project`, as recorded: lazy images, links from the host's root.
        let html = r#"<p data-sourcepos="1:1-1:30" dir="auto"><a class="no-attachment-icon" href="/halden/store/api/-/raw/main/docs/logo.png" target="_blank" rel="noopener noreferrer"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" alt="Logo" class="lazy" data-src="/halden/store/api/-/raw/main/docs/logo.png"></a> See <a href="/halden/store/api/-/blob/main/CONTRIBUTING.md">CONTRIBUTING</a>.</p>"#;
        let eager = eager_images(html);
        assert!(
            eager.contains(r#"<img alt="Logo" class="lazy" src="/halden/store/api/-/raw/main/docs/logo.png">"#),
            "{eager}"
        );
        let sources = crate::repo_overview::image_sources(&eager);
        assert_eq!(sources, ["/halden/store/api/-/raw/main/docs/logo.png"]);
        assert_eq!(
            repo_file(&sources[0], "gitlab.com", "halden/store/api", "docs").as_deref(),
            Some("docs/logo.png")
        );
        assert_eq!(
            repo_file(
                "https://gitlab.com/halden/store/api/-/blob/v2/a%20b.png",
                "gitlab.com",
                "halden/store/api",
                ""
            )
            .as_deref(),
            Some("a b.png")
        );
        assert_eq!(
            repo_file("../x.png", "gitlab.com", "a/b", "docs").as_deref(),
            Some("x.png")
        );
        assert_eq!(
            repo_file("/other/project/-/raw/main/x.png", "gitlab.com", "a/b", ""),
            None
        );
        assert_eq!(repo_file("https://img.shields.io/badge", "gitlab.com", "a/b", ""), None);
        let fixed = absolute_links(&eager, "gitlab.halden.dev");
        assert!(fixed.contains(r#"href="https://gitlab.halden.dev/halden/store/api/-/blob/main/CONTRIBUTING.md""#));
        assert!(fixed.contains(r#"src="https://gitlab.halden.dev/halden/store/api/-/raw/main/docs/logo.png""#));
    }
}
