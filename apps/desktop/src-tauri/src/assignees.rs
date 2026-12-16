//! A task's assignees: people and bots alike. The user is `you`; the team's bots are its members; everyone else is one
//! of the project's people (`Team::people`): a teammate added by name, someone met on GitHub, or a bot of theirs. When a
//! task's pull request shows who worked on it (its author, then whoever wrote its commits; a GitLab merge request's
//! author, then its assignees), AVA assigns them once: a person removed since is not added back. GitHub is read in one
//! GraphQL query for a whole board, GitLab one merge request at a time, both kept ten minutes.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::github;
use crate::projects::{find, not_found};
use crate::store::{Data, Project, Store};
use crate::tasks::{self, TaskFields, YOU};

type Result<T> = std::result::Result<T, String>;

/// Pull requests asked in one query, at most.
const BATCH: usize = 40;
const KEEP: Duration = Duration::from_secs(10 * 60);

/// Someone tasks are assigned to, besides the user and the team's members.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: String,
    pub name: String,
    /// Their GitHub account, when known.
    #[serde(default)]
    pub login: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    /// For a bot: the person it belongs to (`Person::id`), shown "Bot (Owner)".
    #[serde(default)]
    pub owner: Option<String>,
}

/// Someone to assign: by name, or a GitHub account.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewPerson {
    pub name: String,
    #[serde(default)]
    pub login: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    /// For a bot, its owner's name.
    #[serde(default)]
    pub owner: Option<String>,
}

/// A GitHub account seen on a pull request or a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubPerson {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
}

/// Each pull request's people (or each repository's contributors), and when they were read.
type Cache = HashMap<String, (Instant, Vec<GitHubPerson>)>;

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

/// Assigns someone new to a task: a person found by GitHub login or name (case aside), else added to the project.
#[tauri::command]
pub fn assign_person(
    store: State<'_, Store>,
    project_id: String,
    task_id: String,
    person: NewPerson,
) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        let id = person_id(project, person)?;
        let task = project.tasks.iter().find(|t| t.id == task_id).ok_or_else(not_found)?;
        let mut fields = TaskFields::of(task);
        let mut list = task.assignees.clone();
        if !list.contains(&id) {
            list.push(id);
        }
        fields.assignees = Some(list);
        tasks::update(project, &task_id, fields, YOU)?;
        Ok(project.clone())
    })
}

/// Assigns the people of each task's GitHub pull request that were never assigned from it, the user's own account as
/// `you`, and tells the UI when the board changed.
#[tauri::command]
pub async fn sync_task_people(app: AppHandle, store: State<'_, Store>, project_id: String) -> Result<()> {
    let urls: Vec<String> = store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == project_id);
        let mut urls: Vec<String> = project
            .into_iter()
            .flat_map(|p| &p.tasks)
            .filter(|t| !t.archived)
            .filter_map(|t| t.pull_request.clone())
            .filter(|url| parse(url).is_some() || crate::gitlab_mr::parse(url).is_some())
            .collect();
        urls.sort();
        urls.dedup();
        urls
    });
    if urls.is_empty() {
        return Ok(());
    }
    let found = pull_request_people(urls).await?;
    let pending = store.read(|d| {
        let Some(project) = d.projects.iter().find(|p| p.id == project_id) else {
            return false;
        };
        project.tasks.iter().any(|t| !new_people(t, &found).is_empty())
    });
    if !pending {
        return Ok(());
    }
    let project = store.write(|d| {
        let github_me = d.settings.github.as_ref().map(|a| a.login.clone());
        let gitlab_me = d.settings.gitlab.clone();
        let project = find(d, &project_id)?;
        for i in 0..project.tasks.len() {
            let people: Vec<GitHubPerson> = new_people(&project.tasks[i], &found).into_iter().cloned().collect();
            if people.is_empty() {
                continue;
            }
            // The user's own account where the pull request is: GitHub's, or GitLab's on the merge request's host.
            let me = match project.tasks[i]
                .pull_request
                .as_deref()
                .and_then(crate::gitlab_mr::parse)
            {
                Some(mr) => gitlab_me.iter().find(|a| a.host == mr.host).map(|a| a.login.clone()),
                None => github_me.clone(),
            };
            let mut added = Vec::new();
            for p in &people {
                let id = if me.as_deref().is_some_and(|m| m.eq_ignore_ascii_case(&p.login)) {
                    YOU.to_owned()
                } else {
                    person_id(
                        project,
                        NewPerson {
                            name: p.name.clone().unwrap_or_else(|| p.login.clone()),
                            login: Some(p.login.clone()),
                            avatar_url: Some(p.avatar_url.clone()),
                            owner: None,
                        },
                    )?
                };
                added.push(id);
            }
            let task = &mut project.tasks[i];
            let before = task.assignees.join(",");
            task.github_people.extend(people.into_iter().map(|p| p.login));
            for id in added {
                if !task.assignees.contains(&id) {
                    task.assignees.push(id);
                }
            }
            let after = task.assignees.join(",");
            if after != before {
                tasks::log(
                    task,
                    if task
                        .pull_request
                        .as_deref()
                        .is_some_and(|u| crate::gitlab_mr::parse(u).is_some())
                    {
                        "GitLab"
                    } else {
                        "GitHub"
                    },
                    "assignees",
                    Some(before).filter(|b| !b.is_empty()),
                    Some(after),
                );
            }
        }
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(())
}

/// The people of the task's pull request AVA has not assigned from it yet.
fn new_people<'a>(task: &tasks::Task, found: &'a HashMap<String, Vec<GitHubPerson>>) -> Vec<&'a GitHubPerson> {
    let Some(people) = task.pull_request.as_ref().and_then(|url| found.get(url)) else {
        return Vec::new();
    };
    people
        .iter()
        .filter(|p| !task.github_people.iter().any(|l| l.eq_ignore_ascii_case(&p.login)))
        .collect()
}

/// Who committed to the project's GitHub repositories, most commits first: people the picker offers.
#[tauri::command]
pub async fn repo_people(store: State<'_, Store>, project_id: String) -> Result<Vec<GitHubPerson>> {
    let paths: Vec<String> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .into_iter()
            .flat_map(|p| &p.services)
            .filter_map(|s| s.repo.as_ref())
            .filter(|r| r.provider == crate::repo::Provider::Github)
            .map(|r| r.path.clone())
            .filter(|path| {
                path.split('/').count() == 2 && path.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
            })
            .collect()
    });
    let mut out: Vec<GitHubPerson> = Vec::new();
    let mut client = None;
    for path in paths {
        let key = format!("repo:{path}");
        let cached = {
            let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
            cache
                .as_ref()
                .and_then(|c| c.get(&key))
                .filter(|(at, _)| at.elapsed() < KEEP)
                .map(|(_, people)| people.clone())
        };
        let people = match cached {
            Some(people) => people,
            None => {
                if client.is_none() {
                    client = Some((github::client()?, github::blocking(github::gh_token).await?));
                }
                let Some((http, token)) = &client else { continue };
                let people = contributors(http, token, &path).await.unwrap_or_default();
                let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
                cache
                    .get_or_insert_with(HashMap::new)
                    .insert(key, (Instant::now(), people.clone()));
                people
            }
        };
        for p in people {
            if !out.iter().any(|q| q.login == p.login) {
                out.push(p);
            }
        }
    }
    Ok(out)
}

async fn contributors(client: &reqwest::Client, token: &str, path: &str) -> Result<Vec<GitHubPerson>> {
    #[derive(Deserialize)]
    struct ApiContributor {
        login: Option<String>,
        avatar_url: Option<String>,
        #[serde(rename = "type")]
        kind: Option<String>,
    }
    let list: Vec<ApiContributor> =
        github::get(client, token, &format!("/repos/{path}/contributors?per_page=30")).await?;
    Ok(list
        .into_iter()
        .filter(|c| c.kind.as_deref() != Some("Bot"))
        .filter_map(|c| {
            let login = c.login.filter(|l| !l.ends_with("[bot]"))?;
            Some(GitHubPerson {
                login,
                name: None,
                avatar_url: c.avatar_url.unwrap_or_default(),
            })
        })
        .collect())
}

/// A person of the project, found by GitHub login, then by name (case aside), or added: their id. A bot's owner is
/// found or added the same way.
pub(crate) fn person_id(project: &mut Project, new: NewPerson) -> Result<String> {
    let name = new.name.trim().to_owned();
    let login = new.login.map(|l| l.trim().to_owned()).filter(|l| !l.is_empty());
    if name.is_empty() && login.is_none() {
        return Err("A person needs a name.".into());
    }
    let owner = match new.owner.map(|o| o.trim().to_owned()).filter(|o| !o.is_empty()) {
        Some(owner) => Some(person_id(
            project,
            NewPerson {
                name: owner,
                ..NewPerson::default()
            },
        )?),
        None => None,
    };
    let people = &mut project.team.people;
    let same_login = |p: &&mut Person| {
        login
            .as_deref()
            .is_some_and(|l| p.login.as_deref().is_some_and(|x| x.eq_ignore_ascii_case(l)))
    };
    let same_name = |p: &&mut Person| !name.is_empty() && p.name.eq_ignore_ascii_case(&name) && p.owner == owner;
    if let Some(found) = people.iter_mut().find(same_login) {
        return Ok(found.id.clone());
    }
    if let Some(found) = people.iter_mut().find(same_name) {
        // Added by name first, met on GitHub since: the account is theirs.
        if found.login.is_none() && login.is_some() {
            found.login.clone_from(&login);
            found.avatar_url.clone_from(&new.avatar_url);
        }
        return Ok(found.id.clone());
    }
    let id = Uuid::new_v4().to_string();
    people.push(Person {
        id: id.clone(),
        name: if name.is_empty() {
            login.clone().unwrap_or_default()
        } else {
            name
        },
        login,
        avatar_url: new.avatar_url.filter(|u| u.starts_with("https://")),
        owner,
    });
    Ok(id)
}

/// The name an assignee goes by: You, a person (a bot as "Bot (Owner)"), or a team member's bot.
pub(crate) fn name_of(data: &Data, project: &Project, id: &str) -> String {
    if let Some(person) = project.team.people.iter().find(|p| p.id == id) {
        let owner = person
            .owner
            .as_ref()
            .and_then(|o| project.team.people.iter().find(|p| &p.id == o));
        return match owner {
            Some(owner) => format!("{} ({})", person.name, owner.name),
            None => person.name.clone(),
        };
    }
    crate::bots::display_name(data, project, id)
}

/// Everyone a task of the project can be assigned to, by name: the user, the project's people, the team's members.
pub(crate) fn everyone(data: &Data, project: &Project) -> Vec<String> {
    std::iter::once(YOU.to_owned())
        .chain(project.team.people.iter().map(|p| name_of(data, project, &p.id)))
        .chain(project.team.members.iter().map(|m| name_of(data, project, &m.id)))
        .collect()
}

/// The assignee an agent names: `you` (or the user's GitHub name or login), an id, a team member's bot, a person by
/// name or login, "Bot (Owner)" for someone's bot; anyone else is added to the project's people.
pub(crate) fn resolve(data: &mut Data, index: usize, key: &str) -> Result<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("An assignee needs a name.".into());
    }
    let is_me = key.eq_ignore_ascii_case(YOU)
        || data.settings.github.as_ref().is_some_and(|a| {
            let name = a.name.as_deref().unwrap_or_default();
            a.login.eq_ignore_ascii_case(key)
                || name.eq_ignore_ascii_case(key)
                || name
                    .split_whitespace()
                    .next()
                    .is_some_and(|first| first.eq_ignore_ascii_case(key))
        });
    if is_me {
        return Ok(YOU.to_owned());
    }
    let project = &data.projects[index];
    if let Some(person) = project.team.people.iter().find(|p| {
        p.id == key
            || p.login.as_deref().is_some_and(|l| l.eq_ignore_ascii_case(key))
            || name_of(data, project, &p.id).eq_ignore_ascii_case(key)
    }) {
        return Ok(person.id.clone());
    }
    if let Some(member) = crate::bots::find_member(data, project, key) {
        return Ok(member.id.clone());
    }
    // "Codex (Lucas)": Lucas's bot.
    let (name, owner) = match key.strip_suffix(')').and_then(|k| k.rsplit_once(" (")) {
        Some((name, owner)) => (name.trim().to_owned(), Some(owner.trim().to_owned())),
        None => (key.to_owned(), None),
    };
    person_id(
        &mut data.projects[index],
        NewPerson {
            name,
            owner,
            ..NewPerson::default()
        },
    )
}

/// The people of each GitHub pull request among `urls`, author first then by commits, and of each GitLab merge
/// request, author then assignees; other links are left out.
async fn pull_request_people(urls: Vec<String>) -> Result<HashMap<String, Vec<GitHubPerson>>> {
    let mut found = HashMap::new();
    let mut missing = Vec::new();
    let mut merge_requests = Vec::new();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        for url in urls {
            let fresh = cache
                .as_ref()
                .and_then(|c| c.get(&url))
                .filter(|(at, _)| at.elapsed() < KEEP)
                .map(|(_, people)| people.clone());
            if let Some(people) = fresh {
                found.insert(url, people);
            } else if let Some(pr) = parse(&url) {
                missing.push((url, pr));
            } else if crate::gitlab_mr::parse(&url).is_some() {
                merge_requests.push(url);
            }
        }
    }
    for url in merge_requests {
        // One merge request GitLab cannot show (private, signed out) leaves the others be.
        let Ok(people) = crate::gitlab_mr::people(&url)
            .await
            .map_err(|e| eprintln!("assignees: could not read {url}: {e}"))
        else {
            continue;
        };
        CACHE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_or_insert_with(HashMap::new)
            .insert(url.clone(), (Instant::now(), people.clone()));
        found.insert(url, people);
    }
    if missing.is_empty() {
        return Ok(found);
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    for chunk in missing.chunks(BATCH) {
        let answer: Value = github::graphql(&client, &token, &query(chunk)).await?;
        let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let cache = cache.get_or_insert_with(HashMap::new);
        for (i, (url, _)) in chunk.iter().enumerate() {
            let people = people_of(&answer[format!("p{i}")]["pullRequest"]);
            cache.insert(url.clone(), (Instant::now(), people.clone()));
            found.insert(url.clone(), people);
        }
    }
    Ok(found)
}

/// `https://github.com/owner/repo/pull/12` as its parts.
fn parse(url: &str) -> Option<(String, String, u64)> {
    let rest = url.trim().strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let (owner, repo, kind, number) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let safe = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let number = number.split(['#', '?']).next()?.parse().ok()?;
    (kind == "pull" && safe(owner) && safe(repo)).then(|| (owner.to_owned(), repo.to_owned(), number))
}

fn query(prs: &[(String, (String, String, u64))]) -> String {
    let fields = prs
        .iter()
        .enumerate()
        .map(|(i, (_, (owner, repo, number)))| {
            format!(
                "p{i}: repository(owner: \"{owner}\", name: \"{repo}\") {{ pullRequest(number: {number}) {{ \
                 author {{ __typename login avatarUrl ... on User {{ name }} }} \
                 commits(last: 100) {{ nodes {{ commit {{ authors(first: 5) {{ nodes {{ user {{ login avatarUrl name }} }} }} }} }} }} \
                 }} }}"
            )
        })
        .collect::<Vec<_>>()
        .join(" ");
    format!("query {{ {fields} }}")
}

/// The author (unless a bot), then the commit authors, most commits first.
fn people_of(pr: &Value) -> Vec<GitHubPerson> {
    let person = |v: &Value| {
        Some(GitHubPerson {
            login: v["login"].as_str()?.to_owned(),
            name: v["name"]
                .as_str()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(str::to_owned),
            avatar_url: v["avatarUrl"].as_str()?.to_owned(),
        })
    };
    let mut people: Vec<GitHubPerson> = Vec::new();
    if pr["author"]["__typename"].as_str() != Some("Bot")
        && let Some(author) = person(&pr["author"])
    {
        people.push(author);
    }
    let mut commits: Vec<(GitHubPerson, usize)> = Vec::new();
    for commit in pr["commits"]["nodes"].as_array().into_iter().flatten() {
        for author in commit["commit"]["authors"]["nodes"].as_array().into_iter().flatten() {
            let Some(p) = person(&author["user"]) else { continue };
            if p.login.ends_with("[bot]") {
                continue;
            }
            match commits.iter_mut().find(|(c, _)| c.login == p.login) {
                Some((_, n)) => *n += 1,
                None => commits.push((p, 1)),
            }
        }
    }
    commits.sort_by_key(|a| std::cmp::Reverse(a.1));
    for (p, _) in commits {
        if !people.iter().any(|q| q.login == p.login) {
            people.push(p);
        }
    }
    people
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "network: needs `gh auth login`"]
    fn reads_a_real_pull_request() {
        let url = "https://github.com/tauri-apps/tauri/pull/10000".to_owned();
        let found = tauri::async_runtime::block_on(pull_request_people(vec![url.clone()])).unwrap();
        assert!(!found[&url].is_empty(), "{found:?}");
    }

    #[test]
    fn reads_pull_request_links() {
        assert_eq!(
            parse("https://github.com/acme/web-app/pull/42#issuecomment-1"),
            Some(("acme".into(), "web-app".into(), 42))
        );
        assert_eq!(parse("https://github.com/acme/web/issues/3"), None);
        assert_eq!(parse("https://gitlab.com/acme/web/-/merge_requests/3"), None);
        assert_eq!(parse("https://github.com/a\"b/web/pull/1"), None);
    }

    #[test]
    fn puts_the_author_first_then_committers_by_commits() {
        let pr = serde_json::json!({
            "author": { "__typename": "User", "login": "ana", "avatarUrl": "a", "name": "Ana" },
            "commits": { "nodes": [
                { "commit": { "authors": { "nodes": [{ "user": { "login": "bo", "avatarUrl": "b" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "cy", "avatarUrl": "c" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "cy", "avatarUrl": "c" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "ana", "avatarUrl": "a" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "renovate[bot]", "avatarUrl": "r" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": null }] } } },
            ] },
        });
        let people = people_of(&pr);
        let logins: Vec<_> = people.iter().map(|p| p.login.as_str()).collect();
        assert_eq!(logins, ["ana", "cy", "bo"]);
        assert_eq!(people[0].name.as_deref(), Some("Ana"));
        let bot = serde_json::json!({ "author": { "__typename": "Bot", "login": "dependabot", "avatarUrl": "d" } });
        assert!(people_of(&bot).is_empty());
    }

    fn data() -> Data {
        serde_json::from_str(
            r#"{"projects":[{"id":"p","name":"P","createdAt":1,"team":{"members":[{"id":"m1","botId":"b1","createdAt":1}]}}],
               "workforce":{"bots":[{"id":"b1","slug":"developer","name":"Developer","createdAt":1}]},
               "settings":{"github":{"login":"theobiet","name":"Théo Biet","avatarUrl":"https://a"}}}"#,
        )
        .unwrap()
    }

    #[test]
    fn agents_name_people_and_bots() {
        let mut d = data();
        assert_eq!(resolve(&mut d, 0, "you").unwrap(), YOU);
        assert_eq!(resolve(&mut d, 0, "Théo").unwrap(), YOU, "the user's first name");
        assert_eq!(resolve(&mut d, 0, "theobiet").unwrap(), YOU);
        assert_eq!(resolve(&mut d, 0, "developer").unwrap(), "m1");
        let lucas = resolve(&mut d, 0, "Lucas").unwrap();
        assert_eq!(resolve(&mut d, 0, "lucas").unwrap(), lucas, "added once");
        let bot = resolve(&mut d, 0, "Codex (Lucas)").unwrap();
        let p = &d.projects[0];
        assert_eq!(p.team.people.len(), 2);
        assert_eq!(name_of(&d, p, &bot), "Codex (Lucas)");
        assert_eq!(resolve(&mut d, 0, "codex (lucas)").unwrap(), bot);
        assert_eq!(name_of(&d, &d.projects[0], "m1"), "Developer");
    }

    #[test]
    fn a_person_met_on_github_is_the_one_added_by_name() {
        let mut d = data();
        let lucas = resolve(&mut d, 0, "Lucas").unwrap();
        let p = &mut d.projects[0];
        let again = person_id(
            p,
            NewPerson {
                name: "lucas".into(),
                login: Some("lucas-m".into()),
                avatar_url: Some("https://avatars.githubusercontent.com/u/1".into()),
                owner: None,
            },
        )
        .unwrap();
        assert_eq!(again, lucas);
        assert_eq!(p.team.people[0].login.as_deref(), Some("lucas-m"));
        let by_login = person_id(
            p,
            NewPerson {
                name: "Lucas Martin".into(),
                login: Some("Lucas-M".into()),
                ..NewPerson::default()
            },
        )
        .unwrap();
        assert_eq!(by_login, lucas);
    }

    #[test]
    fn github_people_are_assigned_once() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"tasks":[
               {"id":"t","title":"T","createdAt":1,"pullRequest":"https://github.com/a/b/pull/1"}]}"#,
        )
        .unwrap();
        let found = HashMap::from([(
            "https://github.com/a/b/pull/1".to_owned(),
            vec![GitHubPerson {
                login: "lucas-m".into(),
                name: Some("Lucas".into()),
                avatar_url: "https://a".into(),
            }],
        )]);
        assert_eq!(new_people(&p.tasks[0], &found).len(), 1);
        // Assigned, then removed by the user: not new any more.
        p.tasks[0].github_people.push("Lucas-M".into());
        assert!(new_people(&p.tasks[0], &found).is_empty());
    }
}
