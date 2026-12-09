//! A task's assignees, as Trello shows them: the people who worked on its linked pull request (its author, then whoever
//! wrote its commits), read from GitHub in one GraphQL query for a whole board and kept ten minutes.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::github;

type Result<T> = std::result::Result<T, String>;

/// Pull requests asked in one query, at most.
const BATCH: usize = 40;
const KEEP: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub login: String,
    pub avatar_url: String,
}

/// Each pull request's people, and when they were read.
type Cache = HashMap<String, (Instant, Vec<Person>)>;

static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

/// The people of each GitHub pull request among `urls`, author first then by commits; other links are left out.
#[tauri::command]
pub async fn pull_request_people(urls: Vec<String>) -> Result<HashMap<String, Vec<Person>>> {
    let mut found = HashMap::new();
    let mut missing = Vec::new();
    {
        let cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        for url in urls {
            let Some(pr) = parse(&url) else { continue };
            match cache.as_ref().and_then(|c| c.get(&url)) {
                Some((at, people)) if at.elapsed() < KEEP => {
                    found.insert(url, people.clone());
                }
                _ => missing.push((url, pr)),
            }
        }
    }
    if missing.is_empty() {
        return Ok(found);
    }
    let token = github::gh_token()?;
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
                 author {{ __typename login avatarUrl }} \
                 commits(last: 100) {{ nodes {{ commit {{ authors(first: 5) {{ nodes {{ user {{ login avatarUrl }} }} }} }} }} }} \
                 }} }}"
            )
        })
        .collect::<Vec<_>>()
        .join(" ");
    format!("query {{ {fields} }}")
}

/// The author (unless a bot), then the commit authors, most commits first.
fn people_of(pr: &Value) -> Vec<Person> {
    let person = |v: &Value| {
        Some(Person {
            login: v["login"].as_str()?.to_owned(),
            avatar_url: v["avatarUrl"].as_str()?.to_owned(),
        })
    };
    let mut people: Vec<Person> = Vec::new();
    if pr["author"]["__typename"].as_str() != Some("Bot")
        && let Some(author) = person(&pr["author"])
    {
        people.push(author);
    }
    let mut commits: Vec<(Person, usize)> = Vec::new();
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
            "author": { "__typename": "User", "login": "ana", "avatarUrl": "a" },
            "commits": { "nodes": [
                { "commit": { "authors": { "nodes": [{ "user": { "login": "bo", "avatarUrl": "b" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "cy", "avatarUrl": "c" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "cy", "avatarUrl": "c" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "ana", "avatarUrl": "a" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": { "login": "renovate[bot]", "avatarUrl": "r" } }] } } },
                { "commit": { "authors": { "nodes": [{ "user": null }] } } },
            ] },
        });
        let logins: Vec<_> = people_of(&pr).into_iter().map(|p| p.login).collect();
        assert_eq!(logins, ["ana", "cy", "bo"]);
        let bot = serde_json::json!({ "author": { "__typename": "Bot", "login": "dependabot", "avatarUrl": "d" } });
        assert!(people_of(&bot).is_empty());
    }
}
