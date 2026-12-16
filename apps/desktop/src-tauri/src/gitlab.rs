//! The user's GitLab accounts, on gitlab.com and on self-hosted instances, linked through the GitLab CLI (`glab`),
//! one per host. Ava stores no token: it asks `glab` for the host's token on every call (or reads glab's own config
//! file when the CLI cannot say), so signing out of `glab` also cuts Ava off.

use std::path::PathBuf;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::github::{GitHubOwner, GitHubRepo, blocking};
use crate::store::Store;
use crate::wsl::Command;

type Result<T> = std::result::Result<T, String>;

pub const DEFAULT_HOST: &str = "gitlab.com";
/// 10 pages of 100, fetched together, as for GitHub.
const MAX_PAGES: usize = 10;
/// Apps started from the Dock get a minimal PATH, so the usual install folders are tried after it (Homebrew on macOS
/// and Linux, the distributions' packages, snap).
const GLAB_CANDIDATES: [&str; 6] = [
    "glab",
    "/opt/homebrew/bin/glab",
    "/usr/local/bin/glab",
    "/usr/bin/glab",
    "/home/linuxbrew/.linuxbrew/bin/glab",
    "/snap/bin/glab",
];

/// A linked GitLab account, on its host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// `gitlab.com` or a self-hosted instance's host.
    pub host: String,
    pub login: String,
    pub name: Option<String>,
    #[serde(default)]
    pub avatar_url: String,
    #[serde(default)]
    pub web_url: String,
}

/// What the GitLab CLI can link: whether it is installed, and the hosts it knows, signed in or not.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliState {
    pub installed: bool,
    pub hosts: Vec<HostState>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostState {
    pub host: String,
    /// glab has a token for it.
    pub signed_in: bool,
}

#[derive(Debug, Deserialize)]
struct ApiUser {
    username: String,
    name: Option<String>,
    avatar_url: Option<String>,
    #[serde(default)]
    web_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiGroup {
    full_path: String,
    full_name: Option<String>,
    avatar_url: Option<String>,
}

/// A project as GitLab's API lists it.
#[derive(Debug, Deserialize)]
pub(crate) struct ApiProject {
    name: String,
    path_with_namespace: String,
    web_url: String,
    description: Option<String>,
    #[serde(default)]
    visibility: Option<String>,
    last_activity_at: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    forked_from_project: Option<serde_json::Value>,
}

impl From<ApiProject> for GitHubRepo {
    fn from(p: ApiProject) -> Self {
        GitHubRepo {
            name: p.name,
            full_name: p.path_with_namespace,
            url: p.web_url,
            description: p.description.filter(|d| !d.trim().is_empty()),
            // Internal projects are seen by the instance's users only: not public.
            private: p.visibility.as_deref() != Some("public"),
            pushed_at: p.last_activity_at,
            created_at: p.created_at,
            archived: p.archived,
            fork: p.forked_from_project.is_some_and(|f| !f.is_null()),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn gitlab_accounts(store: State<'_, Store>) -> Vec<Account> {
    store.read(|d| d.settings.gitlab.clone())
}

/// The GitLab CLI, and the hosts it can link: those in its config, gitlab.com, the hosts of the user's GitLab services
/// and those already linked.
#[tauri::command]
pub async fn gitlab_cli_status(store: State<'_, Store>) -> Result<CliState> {
    let mut hosts: Vec<String> = vec![DEFAULT_HOST.to_owned()];
    store.read(|d| {
        hosts.extend(d.settings.gitlab.iter().map(|a| a.host.clone()));
        hosts.extend(
            d.projects
                .iter()
                .flat_map(|p| &p.services)
                .filter_map(|s| s.repo.as_ref())
                .filter(|r| r.provider == crate::repo::Provider::Gitlab)
                .map(|r| r.host.clone()),
        );
    });
    blocking(move || {
        let glab = glab_path();
        let config = config_hosts();
        hosts.extend(config.iter().map(|h| h.host.clone()));
        let mut seen = std::collections::HashSet::new();
        hosts.retain(|h| seen.insert(h.to_ascii_lowercase()));
        let hosts = hosts
            .into_iter()
            .map(|host| HostState {
                signed_in: token_with(glab.as_ref(), &config, &host).is_some(),
                host,
            })
            .collect();
        Ok(CliState {
            installed: glab.is_some(),
            hosts,
        })
    })
    .await
}

/// Links the account the GitLab CLI is signed in to on `host`.
#[tauri::command]
pub async fn gitlab_connect(store: State<'_, Store>, host: String) -> Result<Account> {
    let host = clean_host(&host)?;
    let token = token_for(&host).await?;
    let user: ApiUser = get(&client()?, &host, Some(&token), "/user").await?;
    let account = Account {
        login: user.username,
        name: user.name.filter(|n| !n.trim().is_empty()),
        avatar_url: user.avatar_url.unwrap_or_default(),
        web_url: user.web_url,
        host: host.clone(),
    };
    store.write(|d| {
        d.settings.gitlab.retain(|a| !a.host.eq_ignore_ascii_case(&host));
        d.settings.gitlab.push(account.clone());
        Ok(account)
    })
}

/// Unlinks the account of `host` in Ava; the GitLab CLI stays signed in.
#[tauri::command]
pub fn gitlab_disconnect(store: State<'_, Store>, host: String) -> Result<()> {
    store.write(|d| {
        d.settings.gitlab.retain(|a| !a.host.eq_ignore_ascii_case(&host));
        Ok(())
    })
}

/// Every project the account on `host` is a member of, most recently active first.
#[tauri::command]
pub async fn gitlab_repos(store: State<'_, Store>, host: String) -> Result<Vec<GitHubRepo>> {
    let (host, token) = linked(&store, &host).await?;
    fetch_projects(
        &host,
        &token,
        "/projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100",
    )
    .await
}

/// The places projects can be listed from on `host`: the user's own namespace first, then their groups.
#[tauri::command]
pub async fn gitlab_groups(store: State<'_, Store>, host: String) -> Result<Vec<GitHubOwner>> {
    let (host, token) = linked(&store, &host).await?;
    let account = store
        .read(|d| d.settings.gitlab.iter().find(|a| a.host == host).cloned())
        .ok_or_else(|| not_linked(&host))?;
    let groups: Vec<ApiGroup> = get(
        &client()?,
        &host,
        Some(&token),
        "/groups?min_access_level=10&order_by=path&per_page=100",
    )
    .await?;
    Ok(owners(account, groups))
}

/// The projects of a group (its subgroups' too) or of a user's namespace, most recently active first. The user's own
/// namespace lists its private projects too.
#[tauri::command]
pub async fn gitlab_group_repos(store: State<'_, Store>, host: String, group: String) -> Result<Vec<GitHubRepo>> {
    let (host, token) = linked(&store, &host).await?;
    let group = clean_group(&group)?;
    let own = store.read(|d| {
        d.settings
            .gitlab
            .iter()
            .any(|a| a.host == host && a.login.eq_ignore_ascii_case(&group))
    });
    if own {
        return fetch_projects(
            &host,
            &token,
            "/projects?owned=true&order_by=last_activity_at&sort=desc&per_page=100",
        )
        .await;
    }
    let path = format!(
        "/groups/{}/projects?include_subgroups=true&order_by=last_activity_at&sort=desc&per_page=100",
        encode(&group)
    );
    match fetch_projects(&host, &token, &path).await {
        Err(e) if e.contains("(404)") => {
            fetch_projects(
                &host,
                &token,
                &format!(
                    "/users/{}/projects?order_by=last_activity_at&sort=desc&per_page=100",
                    encode(&group)
                ),
            )
            .await
        }
        other => other,
    }
}

fn owners(account: Account, groups: Vec<ApiGroup>) -> Vec<GitHubOwner> {
    let mut out = vec![GitHubOwner {
        login: account.login,
        name: account.name,
        avatar_url: account.avatar_url,
        kind: "user".into(),
    }];
    out.extend(groups.into_iter().map(|g| GitHubOwner {
        name: g.full_name.filter(|n| *n != g.full_path),
        login: g.full_path,
        avatar_url: g.avatar_url.unwrap_or_default(),
        kind: "group".into(),
    }));
    out
}

/// The host, cleaned, and its token, for a host whose account is linked.
async fn linked(store: &State<'_, Store>, host: &str) -> Result<(String, String)> {
    let host = clean_host(host)?;
    if store.read(|d| !d.settings.gitlab.iter().any(|a| a.host.eq_ignore_ascii_case(&host))) {
        return Err(not_linked(&host));
    }
    let token = token_for(&host).await?;
    Ok((host, token))
}

fn not_linked(host: &str) -> String {
    format!("Connect your GitLab account on {host} in Settings first.")
}

/// Every page of a project list (`path` without its `page`): the first, then the others at once (GitLab names how many
/// there are in `x-total-pages`).
async fn fetch_projects(host: &str, token: &str, path: &str) -> Result<Vec<GitHubRepo>> {
    let client = client()?;
    let (first, total) = projects_page(&client, host, token, path, 1).await?;
    let mut repos = first;
    let pages = (2..=total.min(MAX_PAGES))
        .map(|page| {
            let (client, host, token, path) = (client.clone(), host.to_owned(), token.to_owned(), path.to_owned());
            tauri::async_runtime::spawn(async move { projects_page(&client, &host, &token, &path, page).await })
        })
        .collect::<Vec<_>>();
    for page in pages {
        repos.extend(page.await.map_err(|e| e.to_string())??.0);
    }
    Ok(repos)
}

async fn projects_page(
    client: &reqwest::Client,
    host: &str,
    token: &str,
    path: &str,
    page: usize,
) -> Result<(Vec<GitHubRepo>, usize)> {
    let response = send(client, &url(host, &format!("{path}&page={page}")), Some(token)).await?;
    let total = header_number(&response, "x-total-pages").unwrap_or(page);
    let batch: Vec<ApiProject> = read(host, response).await?;
    Ok((batch.into_iter().map(GitHubRepo::from).collect(), total))
}

// ---------------------------------------------------------------------------------------------------------------
// The GitLab CLI and its token

/// The first `glab` that runs: on the PATH, in the usual install folders, then wherever [`find_program`] looks (the
/// login shell's PATH, `~/.local/bin`, Linuxbrew), as an app started from a desktop launcher gets a minimal PATH.
///
/// [`find_program`]: crate::agents::find_program
pub(crate) fn glab_path() -> Option<PathBuf> {
    let runs = |glab: &PathBuf| {
        Command::new(glab)
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success())
    };
    GLAB_CANDIDATES
        .iter()
        .map(PathBuf::from)
        .chain(crate::agents::find_program("glab"))
        .find(runs)
}

/// A host in glab's config: its key, and what glab says of it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct GlabHost {
    /// The key under `hosts:`, as glab names the host (`gitlab.acme.lan`, `gitlab.acme.lan:8443`).
    pub host: String,
    /// The token, when written in the file (one in the keyring is not).
    pub token: Option<String>,
    /// Where its API is, when not on `host` itself.
    pub api_host: Option<String>,
    /// `https` or `http`.
    pub api_protocol: Option<String>,
    /// `ssh` or `https`: how `glab repo clone` clones from it.
    pub git_protocol: Option<String>,
}

/// glab's config: the hosts and the default `git_protocol`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct GlabConfig {
    pub git_protocol: Option<String>,
    pub hosts: Vec<GlabHost>,
}

impl GlabConfig {
    /// How glab clones from `host` (a key of its config): its own `git_protocol`, else the default one, else SSH (as
    /// glab does).
    pub fn git_protocol(&self, host: &str) -> &str {
        self.hosts
            .iter()
            .find(|h| h.host.eq_ignore_ascii_case(host))
            .and_then(|h| h.git_protocol.as_deref())
            .or(self.git_protocol.as_deref())
            .unwrap_or("ssh")
    }
}

/// The host of glab's config that `host` (from a repository's URL) is: the same key, the key's `api_host`, or the same
/// name with or without a port (`gitlab.acme.lan` and `gitlab.acme.lan:8443`, an SSH URL keeps none). Case aside.
pub(crate) fn match_host<'a>(hosts: &'a [GlabHost], host: &str) -> Option<&'a GlabHost> {
    let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
    let name = |h: &str| h.split(':').next().unwrap_or(h).to_owned();
    hosts
        .iter()
        .find(|h| same(&h.host, host))
        .or_else(|| {
            hosts
                .iter()
                .find(|h| h.api_host.as_deref().is_some_and(|a| same(a, host)))
        })
        .or_else(|| hosts.iter().find(|h| same(&name(&h.host), &name(host))))
        .or_else(|| {
            hosts
                .iter()
                .find(|h| h.api_host.as_deref().is_some_and(|a| same(&name(a), &name(host))))
        })
}

/// The same, then a host that differs only by a `gitlab.` or `git.` in front (`acme.lan` for `gitlab.acme.lan`) when
/// exactly one does: for a clone, made from that host of glab's, never to send its token elsewhere.
pub(crate) fn match_host_loosely<'a>(hosts: &'a [GlabHost], host: &str) -> Option<&'a GlabHost> {
    match_host(hosts, host).or_else(|| {
        let bare = |h: &str| {
            let h = h.split(':').next().unwrap_or(h).to_ascii_lowercase();
            ["gitlab.", "git."]
                .iter()
                .find_map(|p| h.strip_prefix(p).map(str::to_owned))
                .unwrap_or(h)
        };
        let wanted = bare(host);
        let mut found = hosts.iter().filter(|h| bare(&h.host) == wanted);
        let first = found.next()?;
        found.next().is_none().then_some(first)
    })
}

/// The token glab has for `host`: `glab auth token` (recent versions, the keyring too), else `glab config get token`,
/// else its config file. `None` when signed out, or for a host glab is not signed in to (`may_send_token`). A host
/// spelt otherwise than in glab's config ([`match_host`]) gets the token of the host it is.
pub(crate) fn token(host: &str) -> Option<String> {
    let config = config_hosts();
    let env_host = std::env::var("GITLAB_HOST").ok();
    if !may_send_token(&config, env_host.as_deref(), host) {
        return None;
    }
    let key = match_host(&config, host).map_or(host, |h| h.host.as_str());
    token_with(glab_path().as_ref(), &config, key)
}

/// Whether a token may be asked for `host` and sent there: gitlab.com, a host glab's config has ([`match_host`]), or
/// the one `GITLAB_HOST` names. A link on a shared board (a merge request, a service) can name any host, and glab
/// answers an unknown one with its global or `GITLAB_TOKEN` token, which must not leave for it.
fn may_send_token(config: &[GlabHost], env_host: Option<&str>, host: &str) -> bool {
    let env_host = env_host.map(|h| {
        let h = h.trim().trim_end_matches('/');
        h.strip_prefix("https://")
            .or_else(|| h.strip_prefix("http://"))
            .unwrap_or(h)
            .to_owned()
    });
    host.eq_ignore_ascii_case(DEFAULT_HOST)
        || match_host(config, host).is_some()
        || env_host.is_some_and(|h| h.eq_ignore_ascii_case(host))
}

fn token_with(glab: Option<&PathBuf>, config: &[GlabHost], host: &str) -> Option<String> {
    let from_cli = glab.and_then(|glab| {
        let attempts: [&[&str]; 2] = [
            &["auth", "token", "--hostname", host],
            &["config", "get", "token", "--host", host],
        ];
        attempts
            .into_iter()
            .find_map(|args| {
                let output = Command::new(glab).args(args).output().ok()?;
                output
                    .status
                    .success()
                    .then(|| as_token(&String::from_utf8_lossy(&output.stdout)))
                    .flatten()
            })
            .or_else(|| {
                // A token kept in the system's keyring: `glab auth status --show-token` prints it (on stderr).
                let output = Command::new(glab)
                    .args(["auth", "status", "--hostname", host, "--show-token"])
                    .output()
                    .ok()?;
                status_token(&String::from_utf8_lossy(&output.stderr))
                    .or_else(|| status_token(&String::from_utf8_lossy(&output.stdout)))
            })
    });
    from_cli.or_else(|| {
        config
            .iter()
            .find(|h| h.host.eq_ignore_ascii_case(host))
            .and_then(|h| h.token.clone())
    })
}

/// The token of a host of glab's config, by its key (see [`match_host`]).
pub(crate) fn token_of(host: &GlabHost) -> Option<String> {
    token_with(glab_path().as_ref(), std::slice::from_ref(host), &host.host)
}

/// The host's token, off the async runtime, or why there is none.
pub(crate) async fn token_for(host: &str) -> Result<String> {
    let host = host.to_owned();
    blocking(move || {
        token(&host).ok_or_else(|| {
            if glab_path().is_none() && config_hosts().is_empty() {
                "The GitLab CLI (glab) is not installed.".to_owned()
            } else {
                format!(
                    "The GitLab CLI is signed out of {host}: run `glab auth login --hostname {host}` in a terminal."
                )
            }
        })
    })
    .await
}

/// The host's token when glab has one; `None` reads public projects only.
pub(crate) async fn maybe_token(host: &str) -> Option<String> {
    let host = host.to_owned();
    blocking(move || Ok(token(&host))).await.ok().flatten()
}

/// glab's config file: `$GLAB_CONFIG_DIR`, `$XDG_CONFIG_HOME/glab-cli`, `~/.config/glab-cli`, and on macOS the
/// Application Support folder older versions used.
fn config_files() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = std::env::var_os("GLAB_CONFIG_DIR") {
        dirs.push(PathBuf::from(dir));
    }
    if let Some(dir) = std::env::var_os("XDG_CONFIG_HOME") {
        dirs.push(PathBuf::from(dir).join("glab-cli"));
    }
    let home = crate::agents::home();
    dirs.push(home.join(".config/glab-cli"));
    dirs.push(home.join("Library/Application Support/glab-cli"));
    dirs.into_iter().map(|d| d.join("config.yml")).collect()
}

/// glab's config, from the first of its files there is.
pub(crate) fn config() -> GlabConfig {
    config_files()
        .into_iter()
        .find_map(|f| std::fs::read_to_string(f).ok())
        .map(|text| parse_config(&text))
        .unwrap_or_default()
}

/// The hosts in glab's config file.
pub(crate) fn config_hosts() -> Vec<GlabHost> {
    config().hosts
}

/// glab's YAML config: the default `git_protocol` and the `hosts:` map, each host's key and its `token`, `api_host`,
/// `api_protocol` and `git_protocol`. Read by indentation, as glab writes it; anything else in the file is skipped. A
/// key may hold a port (`gitlab.acme.lan:8443:`).
fn parse_config(text: &str) -> GlabConfig {
    let mut config = GlabConfig::default();
    let mut in_hosts = false;
    let mut host_indent: Option<usize> = None;
    for line in text.lines() {
        let trimmed = line.trim_end();
        let content = trimmed.trim_start();
        if content.is_empty() || content.starts_with('#') {
            continue;
        }
        let indent = trimmed.len() - content.len();
        let Some((key, value)) = key_value(content) else {
            continue;
        };
        let (key, value) = (unquote(key), unquote(value));
        let value = (!value.is_empty() && !value.starts_with("!!null")).then(|| value.to_owned());
        if indent == 0 {
            in_hosts = key == "hosts";
            host_indent = None;
            if key == "git_protocol" {
                config.git_protocol = value;
            }
            continue;
        }
        if !in_hosts {
            continue;
        }
        let host_level = *host_indent.get_or_insert(indent);
        if indent == host_level {
            if !key.is_empty() {
                config.hosts.push(GlabHost {
                    host: key.to_owned(),
                    ..GlabHost::default()
                });
            }
        } else if indent > host_level
            && let Some(last) = config.hosts.last_mut()
        {
            match key {
                "token" => last.token = value,
                "api_host" => last.api_host = value,
                "api_protocol" => last.api_protocol = value,
                "git_protocol" => last.git_protocol = value,
                _ => {}
            }
        }
    }
    config
}

/// A YAML line's key and value: split at the first `:` followed by a space or ending the line, so that a host's port
/// stays in its key.
fn key_value(content: &str) -> Option<(&str, &str)> {
    let bytes = content.as_bytes();
    let at =
        (0..bytes.len()).find(|&i| bytes[i] == b':' && bytes.get(i + 1).is_none_or(|b| b.is_ascii_whitespace()))?;
    Some((&content[..at], &content[at + 1..]))
}

/// The token in `glab auth status --show-token`'s report (`✓ Token: glpat-…`); `None` without one.
fn status_token(report: &str) -> Option<String> {
    report.lines().find_map(|line| {
        let (_, rest) = line.split_once("Token:")?;
        let token = rest.trim();
        (!token.is_empty() && !token.contains(char::is_whitespace) && !token.chars().all(|c| c == '*'))
            .then(|| token.to_owned())
    })
}

/// A CLI's answer when it is a token: one word. An older glab without `auth token` prints its help instead.
fn as_token(output: &str) -> Option<String> {
    let token = output.trim();
    (!token.is_empty() && !token.contains(char::is_whitespace)).then(|| token.to_owned())
}

fn unquote(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix('"')
        .and_then(|t| t.strip_suffix('"'))
        .or_else(|| text.strip_prefix('\'').and_then(|t| t.strip_suffix('\'')))
        .unwrap_or(text)
}

// ---------------------------------------------------------------------------------------------------------------
// GitLab's API

/// A host as typed: `https://` and paths dropped, lowercase.
pub(crate) fn clean_host(host: &str) -> Result<String> {
    let host = host.trim();
    let host = host
        .strip_prefix("https://")
        .or_else(|| host.strip_prefix("http://"))
        .unwrap_or(host);
    let host = host.split('/').next().unwrap_or_default().to_ascii_lowercase();
    if host.is_empty()
        || !(host.contains('.') || host == "localhost" || host.starts_with("localhost:"))
        || !host.chars().all(|c| c.is_ascii_alphanumeric() || "-.:".contains(c))
    {
        return Err(format!("“{host}” is not a GitLab host."));
    }
    Ok(host)
}

/// A group's or a namespace's full path, `acme/platform`.
fn clean_group(group: &str) -> Result<String> {
    let group = group.trim().trim_matches('/');
    if group.is_empty()
        || !group
            .split('/')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))
    {
        return Err(format!("“{group}” is not a GitLab group."));
    }
    Ok(group.to_owned())
}

/// `encodeURIComponent`, for a project's or a group's path in GitLab's API (`acme%2Fapi`).
pub(crate) fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The API's URL for `path` on `host`.
pub(crate) fn url(host: &str, path: &str) -> String {
    format!("https://{host}/api/v4{path}")
}

pub(crate) fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("Ava")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn get<T: DeserializeOwned>(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    path: &str,
) -> Result<T> {
    read(host, send(client, &url(host, path), token).await?).await
}

/// The same, and a number header of the answer (`x-total`, `x-total-pages`).
pub(crate) async fn get_counted<T: DeserializeOwned>(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    path: &str,
    header: &str,
) -> Result<(T, Option<usize>)> {
    let response = send(client, &url(host, path), token).await?;
    let count = header_number(&response, header);
    Ok((read(host, response).await?, count))
}

/// A file's bytes; `None` when it is not there.
pub(crate) async fn get_raw(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    path: &str,
) -> Result<Option<Vec<u8>>> {
    let response = send(client, &url(host, path), token).await?;
    match response.status().as_u16() {
        200..=299 => response
            .bytes()
            .await
            .map(|b| Some(b.to_vec()))
            .map_err(|e| e.to_string()),
        _ => Ok(None),
    }
}

/// Markdown rendered by GitLab as on its site, links made relative to `project`.
pub(crate) async fn render_markdown(
    client: &reqwest::Client,
    host: &str,
    token: Option<&str>,
    project: &str,
    text: &str,
) -> Result<String> {
    #[derive(Deserialize)]
    struct Rendered {
        html: String,
    }
    let mut request = client
        .post(url(host, "/markdown"))
        .json(&serde_json::json!({ "text": text, "gfm": true, "project": project }));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach {host}: {}", chain(&e)))?;
    read::<Rendered>(host, response).await.map(|r| r.html)
}

/// Sends a GET, once more if the first try could not connect or timed out.
async fn send(client: &reqwest::Client, url: &str, token: Option<&str>) -> Result<reqwest::Response> {
    let request = || {
        let request = client.get(url);
        match token {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
        .send()
    };
    let response = match request().await {
        Err(e) if e.is_connect() || e.is_timeout() => request().await,
        other => other,
    };
    response.map_err(|e| format!("Could not reach GitLab: {}", chain(&e)))
}

fn header_number(response: &reqwest::Response, name: &str) -> Option<usize> {
    response.headers().get(name)?.to_str().ok()?.trim().parse().ok()
}

async fn read<T: DeserializeOwned>(host: &str, response: reqwest::Response) -> Result<T> {
    match response.status().as_u16() {
        200..=299 => response
            .json()
            .await
            .map_err(|e| format!("Unexpected answer from {host}: {e}")),
        401 => Err(format!(
            "{host} rejected the token: run `glab auth login --hostname {host}` again."
        )),
        403 | 429 => Err(format!(
            "{host} refused the request (rate limit or missing permission). Try again later."
        )),
        404 => Err(format!(
            "{host} did not find it (404): it may be private, connect your GitLab account on {host} in Settings."
        )),
        status => Err(format!("{host} answered with an error ({status}).")),
    }
}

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

    fn host(name: &str, token: Option<&str>) -> GlabHost {
        GlabHost {
            host: name.to_owned(),
            token: token.map(str::to_owned),
            ..GlabHost::default()
        }
    }

    #[test]
    fn reads_self_hosted_hosts_with_ports_and_protocols() {
        // A Linux machine signed in to a self-hosted GitLab only, as `glab auth login` writes it.
        let config = r#"
git_protocol: ssh
host: gitlab.acme.lan:8443
hosts:
    gitlab.acme.lan:8443:
        api_protocol: https
        api_host: gitlab.acme.lan:8443
        token: glpat-port
        git_protocol: https
        user: jules
    "code.acme.io":
        api_host: api.code.acme.io
        git_protocol: ssh
        token: !!null
"#;
        let parsed = parse_config(config);
        assert_eq!(parsed.hosts.len(), 2);
        let first = &parsed.hosts[0];
        assert_eq!(first.host, "gitlab.acme.lan:8443");
        assert_eq!(first.token.as_deref(), Some("glpat-port"));
        assert_eq!(first.api_protocol.as_deref(), Some("https"));
        assert_eq!(parsed.git_protocol("gitlab.acme.lan:8443"), "https");
        assert_eq!(parsed.git_protocol("code.acme.io"), "ssh");
        assert_eq!(parsed.hosts[1].token, None);
        assert_eq!(parsed.hosts[1].api_host.as_deref(), Some("api.code.acme.io"));
        // No protocol anywhere: glab's default, SSH.
        assert_eq!(GlabConfig::default().git_protocol("x.org"), "ssh");
        let https = parse_config("git_protocol: https\nhosts:\n  a.org:\n    token: t\n");
        assert_eq!(https.git_protocol("a.org"), "https");
    }

    #[test]
    fn matches_a_repositorys_host_to_glabs() {
        let hosts = vec![
            GlabHost {
                api_host: Some("api.code.acme.io".into()),
                ..host("code.acme.io", None)
            },
            host("gitlab.acme.lan:8443", None),
            host("gitlab.halden.dev", None),
        ];
        let found = |h: &str| match_host(&hosts, h).map(|g| g.host.as_str());
        assert_eq!(found("CODE.acme.io"), Some("code.acme.io"));
        assert_eq!(found("api.code.acme.io"), Some("code.acme.io"));
        // An SSH URL names no port; an HTTPS one may name another.
        assert_eq!(found("gitlab.acme.lan"), Some("gitlab.acme.lan:8443"));
        assert_eq!(found("gitlab.acme.lan:443"), Some("gitlab.acme.lan:8443"));
        assert_eq!(found("gitlab.halden.dev:8443"), Some("gitlab.halden.dev"));
        assert_eq!(found("halden.dev"), None, "no token for another name");
        assert_eq!(found("evil.example"), None);
        let loose = |h: &str| match_host_loosely(&hosts, h).map(|g| g.host.as_str());
        assert_eq!(loose("halden.dev"), Some("gitlab.halden.dev"));
        assert_eq!(loose("git.halden.dev"), Some("gitlab.halden.dev"));
        assert_eq!(loose("acme.lan"), Some("gitlab.acme.lan:8443"));
        assert_eq!(loose("evil.example"), None);
        // Two candidates: neither.
        let twins = vec![host("gitlab.acme.io", None), host("git.acme.io", None)];
        assert_eq!(match_host_loosely(&twins, "acme.io"), None);
    }

    #[test]
    fn reads_glabs_config_hosts_and_tokens() {
        let config = r#"
# What protocol to use when performing git operations.
git_protocol: ssh
editor:
check_update: false
hosts:
    gitlab.com:
        token: glpat-AbC123
        api_host: gitlab.com
        git_protocol: ssh
        api_protocol: https
        user: jules
    gitlab.halden.dev:
        api_protocol: https
        api_host: gitlab.halden.dev
        token: "glpat-xyz"
    keyring.example.org:
        token:
        user: jules
aliases:
    ci: pipeline ci
"#;
        let parsed = parse_config(config);
        assert_eq!(parsed.git_protocol.as_deref(), Some("ssh"));
        let hosts: Vec<(&str, Option<&str>)> = parsed
            .hosts
            .iter()
            .map(|h| (h.host.as_str(), h.token.as_deref()))
            .collect();
        assert_eq!(
            hosts,
            vec![
                ("gitlab.com", Some("glpat-AbC123")),
                ("gitlab.halden.dev", Some("glpat-xyz")),
                ("keyring.example.org", None),
            ]
        );
        assert!(parse_config("git_protocol: ssh\n").hosts.is_empty());
        let none = vec![host("a.org", None)];
        assert_eq!(token_with(None, &none, "a.org"), None);
        assert_eq!(as_token("glpat-AbC123\n").as_deref(), Some("glpat-AbC123"));
        assert_eq!(as_token("Manage glab's authentication state.\n\nUSAGE\n"), None);
        assert_eq!(as_token("  \n"), None);
        // `glab auth status --show-token`, as recorded, and without the flag.
        let status = "gitlab.acme.dev\n  ✓ Logged in to gitlab.acme.dev as jules (keyring)\n  ✓ Git operations for gitlab.acme.dev configured to use https protocol.\n  ✓ API calls for gitlab.acme.dev are made over https protocol.\n  ✓ REST API Endpoint: https://gitlab.acme.dev/api/v4/\n  ✓ Token: glpat-Xy12\n";
        assert_eq!(status_token(status).as_deref(), Some("glpat-Xy12"));
        assert_eq!(status_token("  ✓ Token: **************************\n"), None);
        assert_eq!(status_token("  x gitlab.acme.dev: not logged in\n"), None);
        let some = vec![host("A.org", Some("t"))];
        assert_eq!(token_with(None, &some, "a.org").as_deref(), Some("t"));
    }

    #[test]
    fn tokens_go_only_to_hosts_glab_knows() {
        let config = vec![host("gitlab.halden.dev", None)];
        assert!(may_send_token(&config, None, "gitlab.com"));
        assert!(
            may_send_token(&config, None, "gitlab.halden.dev:8443"),
            "the same host, another port"
        );
        assert!(may_send_token(&config, None, "GitLab.Halden.dev"));
        assert!(
            !may_send_token(&config, None, "evil.example"),
            "a link from a shared board"
        );
        assert!(may_send_token(&[], Some("https://git.acme.io/"), "git.acme.io"));
        assert!(!may_send_token(&[], Some("git.acme.io"), "evil.example"));
    }

    #[test]
    fn reads_projects_as_repositories() {
        // GET /api/v4/projects?membership=true, as recorded (fields trimmed).
        let page = r#"[
            {"id":41,"name":"Email worker","path":"email-worker","path_with_namespace":"halden/store/email-worker",
             "web_url":"https://gitlab.com/halden/store/email-worker","description":"Sends the store's emails",
             "visibility":"private","last_activity_at":"2026-12-10T09:12:00.000Z","created_at":"2026-02-01T10:00:00.000Z",
             "archived":false,"default_branch":"main","star_count":2},
            {"id":42,"name":"infra","path_with_namespace":"halden/platform/infra",
             "web_url":"https://gitlab.halden.dev/halden/platform/infra","description":"",
             "visibility":"public","last_activity_at":null,"archived":true,
             "forked_from_project":{"id":7,"path_with_namespace":"upstream/infra"}}
        ]"#;
        let repos: Vec<GitHubRepo> = serde_json::from_str::<Vec<ApiProject>>(page)
            .unwrap()
            .into_iter()
            .map(GitHubRepo::from)
            .collect();
        assert_eq!(repos[0].full_name, "halden/store/email-worker");
        assert_eq!(repos[0].name, "Email worker");
        assert!(repos[0].private && !repos[0].archived && !repos[0].fork);
        assert_eq!(repos[0].created_at.as_deref(), Some("2026-02-01T10:00:00.000Z"));
        assert_eq!(repos[1].description, None);
        assert!(!repos[1].private && repos[1].archived && repos[1].fork);
        // Their URLs parse back to GitLab repositories.
        let repo = crate::repo::parse(&repos[0].url).unwrap();
        assert_eq!(repo.provider, crate::repo::Provider::Gitlab);
        assert_eq!(repo.path, "halden/store/email-worker");
    }

    #[test]
    fn lists_the_account_then_its_groups() {
        // GET /api/v4/groups?min_access_level=10, as recorded.
        let groups: Vec<ApiGroup> = serde_json::from_str(
            r#"[{"id":5,"name":"store","path":"store","full_name":"Halden / store","full_path":"halden/store",
                 "avatar_url":null,"web_url":"https://gitlab.com/groups/halden/store"},
                {"id":4,"name":"halden","full_name":"halden","full_path":"halden",
                 "avatar_url":"https://gitlab.com/uploads/-/system/group/avatar/4/h.png"}]"#,
        )
        .unwrap();
        let account = Account {
            host: "gitlab.com".into(),
            login: "jules".into(),
            name: Some("Jules Marchand".into()),
            avatar_url: "a".into(),
            web_url: "https://gitlab.com/jules".into(),
        };
        let list = owners(account, groups);
        assert_eq!(
            list.iter()
                .map(|o| (o.login.as_str(), o.kind.as_str()))
                .collect::<Vec<_>>(),
            [("jules", "user"), ("halden/store", "group"), ("halden", "group")]
        );
        assert_eq!(list[1].name.as_deref(), Some("Halden / store"));
        assert_eq!(list[2].name, None);
        assert_eq!(list[1].avatar_url, "");
    }

    #[test]
    fn cleans_hosts_and_groups() {
        assert_eq!(clean_host(" https://GitLab.Halden.dev/ ").unwrap(), "gitlab.halden.dev");
        assert_eq!(clean_host("localhost:8080").unwrap(), "localhost:8080");
        assert!(clean_host("not a host").is_err());
        assert!(clean_host("").is_err());
        assert_eq!(clean_group("/halden/store/").unwrap(), "halden/store");
        assert!(clean_group("halden//store").is_err());
        assert!(clean_group("a b").is_err());
        assert_eq!(encode("halden/store api"), "halden%2Fstore%20api");
        assert_eq!(url("gitlab.com", "/user"), "https://gitlab.com/api/v4/user");
    }
}

/// For the tests that run against a live GitLab (ignored): `AVA_TEST_GITLAB_HOST` (`localhost:8929`, a GitLab CE in
/// Docker) that glab is signed in to (`GLAB_CONFIG_DIR` for a login of its own, glab on the PATH). See
/// `docs/HANDOFF.md` for how to start one.
#[cfg(test)]
pub(crate) mod live {
    use super::*;

    /// The GitLab the tests run against.
    pub fn host() -> String {
        std::env::var("AVA_TEST_GITLAB_HOST").expect("AVA_TEST_GITLAB_HOST: a GitLab glab is signed in to")
    }

    /// `glab api` on that GitLab: its JSON answer, or what it said.
    pub fn api(args: &[&str]) -> std::result::Result<serde_json::Value, String> {
        let glab = glab_path().ok_or("glab is not installed")?;
        let out = Command::new(glab)
            .env("GITLAB_HOST", host())
            .arg("api")
            .args(args)
            .output()
            .map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&out.stdout);
        if !out.status.success() {
            return Err(format!("{text} {}", String::from_utf8_lossy(&out.stderr)));
        }
        Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::Null))
    }

    /// A name no project has yet.
    pub fn fresh_name(prefix: &str) -> String {
        format!("{prefix}-{}", uuid::Uuid::new_v4().simple())
    }

    /// Deletes the account's project of that name, when there is one.
    pub fn delete_project(name: &str) {
        let Ok(user) = api(&["user"]) else { return };
        let path = format!("{}/{name}", user["username"].as_str().unwrap_or_default());
        let _ = api(&["-X", "DELETE", &format!("projects/{}", encode(&path))]);
    }
}
