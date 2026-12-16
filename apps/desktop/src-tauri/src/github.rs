//! The user's GitHub account, linked through the GitHub CLI (`gh`). Ava stores no token: it asks `gh` for one on every
//! call, so signing out of `gh` also cuts Ava off.

use crate::wsl::Command;
use std::path::PathBuf;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const API: &str = "https://api.github.com";
/// 10 pages of 100, fetched together: enough for an MVP picker; most recently pushed first.
const MAX_PAGES: usize = 10;
/// Apps started from the Dock get a minimal PATH, so the usual install folders are tried after it.
const GH_CANDIDATES: [&str; 4] = ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];

/// The linked account, as the settings show it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
}

/// Whether the GitHub CLI can link an account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CliStatus {
    NotInstalled,
    SignedOut,
    Ready,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepo {
    pub name: String,
    pub full_name: String,
    pub url: String,
    pub description: Option<String>,
    pub private: bool,
    /// ISO 8601.
    pub pushed_at: Option<String>,
    /// ISO 8601: an organization's repositories made after it was followed are suggested.
    pub created_at: Option<String>,
    pub archived: bool,
    pub fork: bool,
}

/// An account repositories can be listed from: the user's own, or one of their organizations.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubOwner {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: String,
    /// `user` for the user's own account, `org` for an organization.
    pub kind: String,
}

#[derive(Debug, Deserialize)]
struct ApiOrg {
    login: String,
    avatar_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiUser {
    login: String,
    name: Option<String>,
    avatar_url: String,
}

#[derive(Deserialize)]
struct ApiRepo {
    name: String,
    full_name: String,
    html_url: String,
    description: Option<String>,
    private: bool,
    pushed_at: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    fork: bool,
}

impl From<ApiRepo> for GitHubRepo {
    fn from(r: ApiRepo) -> Self {
        GitHubRepo {
            name: r.name,
            full_name: r.full_name,
            url: r.html_url,
            description: r.description,
            private: r.private,
            pushed_at: r.pushed_at,
            created_at: r.created_at,
            archived: r.archived,
            fork: r.fork,
        }
    }
}

#[tauri::command]
pub fn github_account(store: State<'_, Store>) -> Option<Account> {
    store.read(|d| d.settings.github.clone())
}

#[tauri::command]
pub async fn github_cli_status() -> Result<CliStatus> {
    blocking(|| {
        Ok(match gh_path() {
            None => CliStatus::NotInstalled,
            Some(gh) if gh_token_at(&gh).is_some() => CliStatus::Ready,
            Some(_) => CliStatus::SignedOut,
        })
    })
    .await
}

/// Links the account the GitHub CLI is signed in to.
#[tauri::command]
pub async fn github_connect(store: State<'_, Store>) -> Result<Account> {
    let token = blocking(gh_token).await?;
    let user: ApiUser = get(&client()?, &token, "/user").await?;
    let account = Account {
        login: user.login,
        name: user.name,
        avatar_url: user.avatar_url,
    };
    store.write(|d| {
        d.settings.github = Some(account.clone());
        Ok(account)
    })
}

/// Unlinks the account in Ava; the GitHub CLI stays signed in.
#[tauri::command]
pub fn github_disconnect(store: State<'_, Store>) -> Result<()> {
    store.write(|d| {
        d.settings.github = None;
        Ok(())
    })
}

#[tauri::command]
pub async fn github_repos(store: State<'_, Store>) -> Result<Vec<GitHubRepo>> {
    if store.read(|d| d.settings.github.is_none()) {
        return Err("Connect your GitHub account in Settings first.".into());
    }
    let token = blocking(gh_token).await?;
    fetch_repos(&token).await
}

/// The first page, then the others at once: GitHub's `Link` header names the last page.
async fn fetch_repos(token: &str) -> Result<Vec<GitHubRepo>> {
    fetch_pages(
        token,
        "/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
    )
    .await
}

/// Every page of a repository list (`path` without its `page`), the first then the others at once.
async fn fetch_pages(token: &str, path: &str) -> Result<Vec<GitHubRepo>> {
    let client = client()?;
    let (mut repos, last) = repos_page(&client, token, path, 1).await?;
    let pages = (2..=last.min(MAX_PAGES))
        .map(|page| {
            let (client, token, path) = (client.clone(), token.to_owned(), path.to_owned());
            tauri::async_runtime::spawn(async move { repos_page(&client, &token, &path, page).await })
        })
        .collect::<Vec<_>>();
    for page in pages {
        repos.extend(page.await.map_err(|e| e.to_string())??.0);
    }
    Ok(repos)
}

/// One page of a repository list, and the number of the last page.
async fn repos_page(
    client: &reqwest::Client,
    token: &str,
    path: &str,
    page: usize,
) -> Result<(Vec<GitHubRepo>, usize)> {
    let response = send(client, token, &format!("{path}&page={page}")).await?;
    let last = response
        .headers()
        .get("link")
        .and_then(|v| v.to_str().ok())
        .and_then(last_page)
        .unwrap_or(page);
    let batch: Vec<ApiRepo> = read(response).await?;
    Ok((batch.into_iter().map(GitHubRepo::from).collect(), last))
}

/// The accounts the user can list repositories from: their own first, then their organizations.
#[tauri::command]
pub async fn github_owners(store: State<'_, Store>) -> Result<Vec<GitHubOwner>> {
    let Some(account) = store.read(|d| d.settings.github.clone()) else {
        return Err("Connect your GitHub account in Settings first.".into());
    };
    let token = blocking(gh_token).await?;
    let orgs: Vec<ApiOrg> = get(&client()?, &token, "/user/orgs?per_page=100").await?;
    let mut owners = vec![GitHubOwner {
        login: account.login,
        name: account.name,
        avatar_url: account.avatar_url,
        kind: "user".into(),
    }];
    owners.extend(orgs.into_iter().map(|o| GitHubOwner {
        login: o.login,
        name: None,
        avatar_url: o.avatar_url,
        kind: "org".into(),
    }));
    Ok(owners)
}

/// The repositories of an organization or account, most recently pushed first. The user's own account lists its
/// private repositories too; another user's, its public ones.
#[tauri::command]
pub async fn github_owner_repos(store: State<'_, Store>, login: String) -> Result<Vec<GitHubRepo>> {
    let Some(account) = store.read(|d| d.settings.github.clone()) else {
        return Err("Connect your GitHub account in Settings first.".into());
    };
    let login = login.trim().to_owned();
    if login.is_empty() || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("This is not a GitHub account name.".into());
    }
    let token = blocking(gh_token).await?;
    if login.eq_ignore_ascii_case(&account.login) {
        return fetch_pages(&token, "/user/repos?per_page=100&sort=pushed&affiliation=owner").await;
    }
    match fetch_pages(
        &token,
        &format!("/orgs/{login}/repos?per_page=100&sort=pushed&type=all"),
    )
    .await
    {
        Err(e) if e.contains("(404)") => {
            fetch_pages(
                &token,
                &format!("/users/{login}/repos?per_page=100&sort=pushed&type=owner"),
            )
            .await
        }
        other => other,
    }
}

/// `<…&page=3>; rel="last"` in a `Link` header gives 3.
fn last_page(link: &str) -> Option<usize> {
    let last = link.split(',').find(|part| part.contains(r#"rel="last""#))?;
    let url = last.split(['<', '>']).nth(1)?;
    url.split(['?', '&'])
        .find_map(|pair| pair.strip_prefix("page=")?.parse().ok())
}

/// Runs a short blocking call (spawning `gh`) off the async runtime.
pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// The first `gh` that runs: on the PATH, in the usual install folders, then wherever `find_program` looks.
pub(crate) fn gh_path() -> Option<PathBuf> {
    GH_CANDIDATES
        .iter()
        .map(PathBuf::from)
        .chain(crate::agents::find_program("gh"))
        .find(|gh| {
            Command::new(gh)
                .arg("--version")
                .output()
                .is_ok_and(|o| o.status.success())
        })
}

fn gh_token_at(gh: &PathBuf) -> Option<String> {
    let output = Command::new(gh)
        .args(["auth", "token", "--hostname", "github.com"])
        .output()
        .ok()?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && !token.is_empty()).then_some(token)
}

pub(crate) fn gh_token() -> Result<String> {
    let gh = gh_path().ok_or("The GitHub CLI (gh) is not installed.")?;
    gh_token_at(&gh).ok_or_else(|| "The GitHub CLI is signed out: run `gh auth login` in a terminal.".to_owned())
}

/// The GitHub CLI's token for a GitHub Enterprise host (github.com's for `github.com`).
pub(crate) fn gh_token_for(host: &str) -> Result<String> {
    if host == "github.com" {
        return gh_token();
    }
    let gh = gh_path().ok_or("The GitHub CLI (gh) is not installed.")?;
    let output = Command::new(&gh)
        .args(["auth", "token", "--hostname", host])
        .output()
        .map_err(|e| e.to_string())?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if output.status.success() && !token.is_empty() {
        Ok(token)
    } else {
        Err(format!(
            "The GitHub CLI is signed out of {host}: run `gh auth login --hostname {host}` in a terminal."
        ))
    }
}

/// Where a host's GitHub API is: api.github.com, or a GitHub Enterprise's `/api/v3`. The paths given to `get` and the
/// others may start with it; a path alone is github.com's.
pub(crate) fn api_base(host: &str) -> String {
    if host == "github.com" {
        API.to_owned()
    } else {
        format!("https://{host}/api/v3")
    }
}

/// A full URL as is, a path on api.github.com.
fn url_of(path: &str) -> String {
    if path.starts_with("https://") || path.starts_with("http://") {
        path.to_owned()
    } else {
        format!("{API}{path}")
    }
}

pub(crate) fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Ava")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn get<T: DeserializeOwned>(client: &reqwest::Client, token: &str, path: &str) -> Result<T> {
    read(send(client, token, path).await?).await
}

/// `None` while GitHub is still computing a statistic: it answers 202 and asks to come back.
pub(crate) async fn get_computed<T: DeserializeOwned>(
    client: &reqwest::Client,
    token: &str,
    path: &str,
) -> Result<Option<T>> {
    let response = send(client, token, path).await?;
    if response.status().as_u16() == 202 {
        return Ok(None);
    }
    read(response).await.map(Some)
}

/// A file rendered to HTML by GitHub, as on its site (a README); `None` when there is none.
pub(crate) async fn get_html(client: &reqwest::Client, token: &str, path: &str) -> Result<Option<String>> {
    let response = client
        .get(url_of(path))
        .bearer_auth(token)
        .header("Accept", "application/vnd.github.html+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {}", chain(&e)))?;
    match response.status().as_u16() {
        404 => Ok(None),
        200..=299 => response.text().await.map(Some).map_err(|e| e.to_string()),
        status => Err(format!("GitHub answered with an error ({status}).")),
    }
}

/// A file's bytes, through the contents API so that private repositories work too; `None` when it is not there.
pub(crate) async fn get_raw(client: &reqwest::Client, token: &str, path: &str) -> Result<Option<Vec<u8>>> {
    let response = client
        .get(url_of(path))
        .bearer_auth(token)
        .header("Accept", "application/vnd.github.raw")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {}", chain(&e)))?;
    match response.status().as_u16() {
        200..=299 => response
            .bytes()
            .await
            .map(|b| Some(b.to_vec()))
            .map_err(|e| e.to_string()),
        _ => Ok(None),
    }
}

/// A GraphQL query. Partial answers are kept: a field the token may not read comes back `null` with an error.
pub(crate) async fn graphql<T: DeserializeOwned>(client: &reqwest::Client, token: &str, query: &str) -> Result<T> {
    #[derive(Deserialize)]
    struct Answer<T> {
        data: Option<T>,
        #[serde(default)]
        errors: Vec<Problem>,
    }
    #[derive(Deserialize)]
    struct Problem {
        message: String,
    }
    let response = client
        .post(format!("{API}/graphql"))
        .bearer_auth(token)
        .header("X-GitHub-Api-Version", "2022-11-28")
        .json(&serde_json::json!({ "query": query }))
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {}", chain(&e)))?;
    let answer: Answer<T> = read(response).await?;
    answer.data.ok_or_else(|| match answer.errors.first() {
        Some(problem) => format!("GitHub answered: {}", problem.message),
        None => "GitHub sent no data.".to_owned(),
    })
}

/// Sends a GET, once more if the first try could not connect or timed out: some connections to GitHub stall.
async fn send(client: &reqwest::Client, token: &str, path: &str) -> Result<reqwest::Response> {
    let request = || {
        client
            .get(url_of(path))
            .bearer_auth(token)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .send()
    };
    let response = match request().await {
        Err(e) if e.is_connect() || e.is_timeout() => request().await,
        other => other,
    };
    response.map_err(|e| format!("Could not reach GitHub: {}", chain(&e)))
}

async fn read<T: DeserializeOwned>(response: reqwest::Response) -> Result<T> {
    match response.status().as_u16() {
        200..=299 => response
            .json()
            .await
            .map_err(|e| format!("Unexpected answer from GitHub: {e}")),
        401 => Err("GitHub rejected the token: it may be wrong, expired or revoked.".into()),
        403 | 429 => Err("GitHub refused the request (rate limit or missing permission). Try again later.".into()),
        status => Err(format!("GitHub answered with an error ({status}).")),
    }
}

/// An error and its causes, e.g. "error sending request: connection timed out", not just the outer message.
fn chain(error: &dyn std::error::Error) -> String {
    let mut text = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        text.push_str(": ");
        text.push_str(&cause.to_string());
        source = cause.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_organizations_repositories() {
        let page = r#"[
            {"name":"tidewater-app","full_name":"halden/tidewater-app","html_url":"https://github.com/halden/tidewater-app",
             "description":"The app","private":true,"pushed_at":"2026-12-01T10:00:00Z","created_at":"2026-03-01T10:00:00Z",
             "archived":false,"fork":false,"stargazers_count":3},
            {"name":"old-site","full_name":"halden/old-site","html_url":"https://github.com/halden/old-site",
             "description":null,"private":false,"pushed_at":null,"archived":true,"fork":true}
        ]"#;
        let repos: Vec<GitHubRepo> = serde_json::from_str::<Vec<ApiRepo>>(page)
            .unwrap()
            .into_iter()
            .map(GitHubRepo::from)
            .collect();
        assert_eq!(repos.len(), 2);
        assert_eq!(repos[0].full_name, "halden/tidewater-app");
        assert_eq!(repos[0].created_at.as_deref(), Some("2026-03-01T10:00:00Z"));
        assert!(!repos[0].archived && !repos[0].fork && repos[0].private);
        assert!(repos[1].archived && repos[1].fork);
        assert_eq!(repos[1].created_at, None);
    }

    #[test]
    fn finds_a_hosts_api() {
        assert_eq!(api_base("github.com"), "https://api.github.com");
        assert_eq!(api_base("github.acme.corp"), "https://github.acme.corp/api/v3");
        assert_eq!(url_of("/user"), "https://api.github.com/user");
        assert_eq!(
            url_of("https://github.acme.corp/api/v3/repos/a/b"),
            "https://github.acme.corp/api/v3/repos/a/b"
        );
    }

    #[test]
    fn reads_the_last_page_from_the_link_header() {
        let link = r#"<https://api.github.com/user/repos?per_page=100&page=2>; rel="next", <https://api.github.com/user/repos?per_page=100&page=3>; rel="last""#;
        assert_eq!(last_page(link), Some(3));
        assert_eq!(last_page(r#"<https://x/?page=1>; rel="prev""#), None);
    }

    /// Live check against the GitHub API with the GitHub CLI's token: `cargo test -- --ignored`.
    #[test]
    #[ignore = "network: needs `gh auth login`"]
    fn reads_the_account_and_repos_live() {
        assert_eq!(
            tauri::async_runtime::block_on(github_cli_status()),
            Ok(CliStatus::Ready)
        );
        let token = gh_token().unwrap();
        tauri::async_runtime::block_on(async {
            let client = client().unwrap();
            let user: ApiUser = get(&client, &token, "/user").await.unwrap();
            assert!(!user.login.is_empty());
            let repos: Vec<ApiRepo> = get(&client, &token, "/user/repos?per_page=5&sort=pushed")
                .await
                .unwrap();
            for repo in &repos {
                assert_eq!(crate::repo::parse(&repo.html_url).unwrap().url, repo.html_url);
            }
            let all = fetch_repos(&token).await.unwrap();
            assert!(!all.is_empty());
            let rejected = get::<ApiUser>(&client, "not-a-token", "/user").await.unwrap_err();
            assert!(rejected.contains("rejected"), "{rejected}");
        });
    }
}
