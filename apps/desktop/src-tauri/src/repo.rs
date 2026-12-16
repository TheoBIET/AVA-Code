//! Code repositories a service is linked to, by the URL the user pastes or picks: GitHub, GitLab on any host, or a
//! self-hosted GitHub Enterprise (a host that answers as GitHub).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    /// The default: links saved before GitHub support were all GitLab.
    #[default]
    Gitlab,
    /// github.com.
    Github,
    /// A GitHub Enterprise Server on its own host: GitHub's API at `https://host/api/v3`, the GitHub CLI's token for
    /// that host. The features made for github.com alone (pull requests, CI, assignees) leave it out.
    #[serde(rename = "githubEnterprise")]
    GithubEnterprise,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    #[serde(default)]
    pub provider: Provider,
    /// The repository's web page.
    pub url: String,
    pub host: String,
    /// Owner or group(s), then the repository, e.g. `acme/platform/api`.
    pub path: String,
}

/// Accepts `https://host/owner/repo`, with or without `.git` or a page suffix (`/-/...` on GitLab, `/tree/...` on
/// GitHub), and `git@host:owner/repo.git`. `github.com` is GitHub; any other host is taken for a GitLab.
pub fn parse(input: &str) -> Result<Repo, String> {
    parse_as(input, None)
}

/// The same, the provider known (a GitHub Enterprise host was recognised): only `owner/repo` is kept for one.
pub fn parse_as(input: &str, provider: Option<Provider>) -> Result<Repo, String> {
    let input = input.trim();
    let (host, rest) = if let Some(rest) = input.strip_prefix("ssh://") {
        // `ssh://git@git.acme.lan:2222/team/api.git`: the user and the port are not part of the repository.
        let rest = rest
            .split_once('@')
            .filter(|(user, _)| !user.contains('/'))
            .map_or(rest, |(_, r)| r);
        let (host, rest) = rest.split_once('/').ok_or_else(|| invalid(input))?;
        (host.split(':').next().unwrap_or(host), rest)
    } else if let Some(rest) = input.strip_prefix("git@") {
        rest.split_once(':').ok_or_else(|| invalid(input))?
    } else {
        let rest = input
            .strip_prefix("https://")
            .or_else(|| input.strip_prefix("http://"))
            .unwrap_or(input);
        let (host, rest) = rest.split_once('/').ok_or_else(|| invalid(input))?;
        // `https://oauth2:<token>@gitlab.com/...`: the credentials are no part of the repository, and never kept.
        (host.rsplit_once('@').map_or(host, |(_, h)| h), rest)
    };
    let host = host.strip_prefix("www.").unwrap_or(host);
    // A host name has a dot, but an intranet's may have none (`http://gitlab:8080/team/api`) when a scheme says it is
    // a URL. A port stays.
    let name = host.split(':').next().unwrap_or(host);
    let scheme = ["https://", "http://", "ssh://", "git@"]
        .iter()
        .any(|p| input.starts_with(p));
    let plain_name = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if name.is_empty() || !(name.contains('.') || name == "localhost" || (scheme && plain_name)) {
        return Err(invalid(input));
    }
    let provider = if host == "github.com" {
        Provider::Github
    } else {
        provider.filter(|p| *p != Provider::Github).unwrap_or(Provider::Gitlab)
    };

    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let rest = rest.split("/-/").next().unwrap_or(rest).trim_end_matches('/');
    let segments: Vec<&str> = rest.split('/').collect();
    // A GitHub repository is always `owner/repo`; what follows is a page of it.
    let segments = match provider {
        Provider::Github | Provider::GithubEnterprise => segments.get(..2).ok_or_else(|| invalid(input))?,
        Provider::Gitlab => &segments[..],
    };
    if segments.len() < 2 || segments.iter().any(|s| s.is_empty()) {
        return Err(invalid(input));
    }
    let path = segments.join("/");
    let path = path.strip_suffix(".git").unwrap_or(&path).to_owned();
    Ok(Repo {
        provider,
        url: format!("https://{host}/{path}"),
        host: host.to_owned(),
        path,
    })
}

/// The repository with its host's provider made sure of: a host other than github.com and gitlab.com that answers as
/// GitHub is a GitHub Enterprise, not a GitLab. Asked once per host while the app runs; unreachable, it stays GitLab.
pub async fn resolve(repo: Repo) -> Repo {
    // A host glab is signed in to is a GitLab, whatever a probe once said.
    if repo.provider == Provider::GithubEnterprise && is_known_gitlab(&repo.host) {
        return parse_as(&repo.url, Some(Provider::Gitlab)).unwrap_or(repo);
    }
    if repo.provider != Provider::Gitlab || is_known_gitlab(&repo.host) {
        return repo;
    }
    let host = repo.host.clone();
    let cached = probes().lock().ok().and_then(|m| m.get(&host).copied());
    let provider = match cached {
        Some(p) => p,
        None => {
            let found = probe(&host).await;
            if let (Some(p), Ok(mut m)) = (found, probes().lock()) {
                m.insert(host.clone(), p);
            }
            found.unwrap_or(Provider::Gitlab)
        }
    };
    if provider == Provider::Gitlab {
        return repo;
    }
    parse_as(&repo.url, Some(provider)).unwrap_or(repo)
}

/// The provider a host was found to be, once asked; `None` before.
pub fn known_provider(host: &str) -> Option<Provider> {
    if host == "github.com" {
        return Some(Provider::Github);
    }
    probes().lock().ok().and_then(|m| m.get(host).copied())
}

fn probes() -> &'static Mutex<HashMap<String, Provider>> {
    static PROBES: OnceLock<Mutex<HashMap<String, Provider>>> = OnceLock::new();
    PROBES.get_or_init(Default::default)
}

/// gitlab.com, and the hosts the GitLab CLI is signed in to (spelt as glab does or not, see
/// [`crate::gitlab::match_host`]): no need to ask them, and never a GitHub.
pub(crate) fn is_known_gitlab(host: &str) -> bool {
    host.eq_ignore_ascii_case(crate::gitlab::DEFAULT_HOST)
        || crate::gitlab::match_host(&crate::gitlab::config_hosts(), host).is_some()
}

/// Asks the host's GitHub API (`/api/v3/meta`): a GitHub Enterprise answers it, a GitLab does not. `None` when the
/// host could not be reached.
async fn probe(host: &str) -> Option<Provider> {
    let client = reqwest::Client::builder()
        .user_agent("Ava")
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(6))
        .build()
        .ok()?;
    let response = client.get(format!("https://{host}/api/v3/meta")).send().await.ok()?;
    let status = response.status().as_u16();
    let enterprise_header = response.headers().contains_key("x-github-enterprise-version")
        || response.headers().contains_key("x-github-request-id");
    let body = response.text().await.unwrap_or_default();
    Some(if answers_as_github(status, enterprise_header, &body) {
        Provider::GithubEnterprise
    } else {
        Provider::Gitlab
    })
}

/// A GitHub Enterprise's `/api/v3/meta`: its headers name it, or its JSON has GitHub's meta fields. GitLab has no v3
/// API: it answers 404.
fn answers_as_github(status: u16, github_header: bool, body: &str) -> bool {
    if github_header {
        return true;
    }
    if !(200..300).contains(&status) {
        return false;
    }
    serde_json::from_str::<serde_json::Value>(body)
        .is_ok_and(|v| v.get("installed_version").is_some() || v.get("verifiable_password_authentication").is_some())
}

fn invalid(input: &str) -> String {
    format!("“{input}” is not a repository URL (expected https://github.com/owner/repo or a GitLab project URL).")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(input: &str) -> String {
        parse(input).unwrap().path
    }

    #[test]
    fn parses_gitlab_urls() {
        assert_eq!(path("https://gitlab.com/acme/api"), "acme/api");
        assert_eq!(path("https://gitlab.com/acme/platform/api.git"), "acme/platform/api");
        assert_eq!(path("https://gitlab.com/acme/api/-/merge_requests/3"), "acme/api");
        assert_eq!(path("gitlab.com/acme/api/"), "acme/api");
        let repo = parse("git@gitlab.example.org:acme/api.git").unwrap();
        assert_eq!(repo.provider, Provider::Gitlab);
        assert_eq!(repo.url, "https://gitlab.example.org/acme/api");
        assert_eq!(repo.host, "gitlab.example.org");
        let repo = parse("ssh://git@git.acme.lan:2222/platform/billing/api.git").unwrap();
        assert_eq!(repo.host, "git.acme.lan");
        assert_eq!(repo.path, "platform/billing/api");
        let repo = parse("https://oauth2:glpat-secret@gitlab.com/acme/api.git").unwrap();
        assert_eq!(
            (repo.host.as_str(), repo.url.as_str()),
            ("gitlab.com", "https://gitlab.com/acme/api")
        );
        // A clone of a repository on this Mac is no hosted repository.
        assert!(parse("/srv/git/api.git").is_err());
        assert!(parse("file:///srv/git/api.git").is_err());
    }

    #[test]
    fn parses_self_hosted_gitlab_urls() {
        // A web port stays in the host; an SSH port does not (it is no web address).
        let repo = parse("https://gitlab.acme.lan:8443/platform/billing/api.git").unwrap();
        assert_eq!(repo.host, "gitlab.acme.lan:8443");
        assert_eq!(repo.path, "platform/billing/api");
        assert_eq!(repo.url, "https://gitlab.acme.lan:8443/platform/billing/api");
        let repo = parse("ssh://git@gitlab.acme.lan:2222/platform/billing/api.git").unwrap();
        assert_eq!(
            (repo.host.as_str(), repo.path.as_str()),
            ("gitlab.acme.lan", "platform/billing/api")
        );
        // Nested groups, a page of the project.
        let repo = parse("https://gitlab.acme.lan/a/b/c/d/-/tree/main").unwrap();
        assert_eq!(repo.path, "a/b/c/d");
        // GitLab under a sub-path: the URL is kept whole, so a clone over HTTPS reaches it.
        let repo = parse("https://acme.lan/gitlab/team/api").unwrap();
        assert_eq!(repo.url, "https://acme.lan/gitlab/team/api");
        // A host without a dot, on a LAN, with a port.
        assert_eq!(parse("http://localhost:8080/team/api").unwrap().host, "localhost:8080");
        assert_eq!(parse("http://gitlab:8080/team/api").unwrap().host, "gitlab:8080");
        assert_eq!(parse("git@gitlab:team/api.git").unwrap().host, "gitlab");
        assert!(parse("gitlab/team/api").is_err(), "a path, not a URL");
    }

    #[test]
    fn parses_github_urls() {
        let repo = parse("https://github.com/TheoBIET/OpenVI").unwrap();
        assert_eq!(repo.provider, Provider::Github);
        assert_eq!(repo.url, "https://github.com/TheoBIET/OpenVI");
        assert_eq!(path("https://www.github.com/acme/api/tree/main/src"), "acme/api");
        assert_eq!(path("git@github.com:acme/api.git"), "acme/api");
        assert_eq!(path("https://github.com/acme/api.git"), "acme/api");
    }

    #[test]
    fn rejects_non_repo_urls() {
        assert!(parse("").is_err());
        assert!(parse("https://gitlab.com").is_err());
        assert!(parse("https://gitlab.com/acme").is_err());
        assert!(parse("https://github.com/acme").is_err());
        assert!(parse("not a url").is_err());
    }

    #[test]
    fn keeps_owner_and_repo_for_github_enterprise() {
        let repo = parse_as(
            "https://github.acme.corp/team/api/tree/main/src",
            Some(Provider::GithubEnterprise),
        )
        .unwrap();
        assert_eq!(repo.provider, Provider::GithubEnterprise);
        assert_eq!(repo.path, "team/api");
        assert_eq!(repo.url, "https://github.acme.corp/team/api");
        // github.com stays GitHub whatever is said.
        let repo = parse_as("https://github.com/a/b", Some(Provider::GithubEnterprise)).unwrap();
        assert_eq!(repo.provider, Provider::Github);
        let saved: Repo = serde_json::from_str(
            r#"{"provider":"githubEnterprise","url":"https://g.corp/a/b","host":"g.corp","path":"a/b"}"#,
        )
        .unwrap();
        assert_eq!(saved.provider, Provider::GithubEnterprise);
    }

    #[test]
    fn tells_github_enterprise_from_gitlab() {
        // GitHub Enterprise Server's /api/v3/meta, as recorded.
        let meta =
            r#"{"verifiable_password_authentication":true,"installed_version":"3.14.2","hooks":["10.0.0.1/32"]}"#;
        assert!(answers_as_github(200, false, meta));
        // Private mode: 401, but GitHub's headers.
        assert!(answers_as_github(
            401,
            true,
            r#"{"message":"Must authenticate to access this API."}"#
        ));
        // GitLab: no v3 API.
        assert!(!answers_as_github(404, false, r#"{"error":"404 Not Found"}"#));
        assert!(!answers_as_github(200, false, "<!DOCTYPE html><html>sign in</html>"));
    }

    #[test]
    fn links_saved_before_providers_are_gitlab() {
        let repo: Repo =
            serde_json::from_str(r#"{"url":"https://gitlab.com/a/b","host":"gitlab.com","path":"a/b"}"#).unwrap();
        assert_eq!(repo.provider, Provider::Gitlab);
    }
}
