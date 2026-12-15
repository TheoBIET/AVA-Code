//! Code repositories a service is linked to, by the URL the user pastes or picks: GitHub, or GitLab on any host.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    /// The default: links saved before GitHub support were all GitLab.
    #[default]
    Gitlab,
    Github,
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
    if host.is_empty() || (!host.contains('.') && host != "localhost") {
        return Err(invalid(input));
    }
    let provider = if host == "github.com" {
        Provider::Github
    } else {
        Provider::Gitlab
    };

    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let rest = rest.split("/-/").next().unwrap_or(rest).trim_end_matches('/');
    let segments: Vec<&str> = rest.split('/').collect();
    // A GitHub repository is always `owner/repo`; what follows is a page of it.
    let segments = match provider {
        Provider::Github => segments.get(..2).ok_or_else(|| invalid(input))?,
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
    fn links_saved_before_providers_are_gitlab() {
        let repo: Repo =
            serde_json::from_str(r#"{"url":"https://gitlab.com/a/b","host":"gitlab.com","path":"a/b"}"#).unwrap();
        assert_eq!(repo.provider, Provider::Gitlab);
    }
}
