//! What GitHub knows about a repository, for the project's overview: its numbers, README, languages, releases,
//! contributors, last commits and a year of weekly commit counts. Read fresh each time; the UI keeps it a while.
//! A GitLab project's come from `gitlab_overview.rs`, in the same shapes; a GitHub Enterprise's from its own API.

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::github;
use crate::repo::Provider;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoOverview {
    /// Where it lives: its links and marks follow.
    pub provider: Provider,
    /// `owner/name` (a GitLab project's full path, `group/subgroup/name`).
    pub path: String,
    pub url: String,
    pub description: Option<String>,
    pub homepage: Option<String>,
    /// Its GitHub Pages site, when it has one.
    pub pages: Option<String>,
    pub topics: Vec<String>,
    pub stars: u64,
    pub forks: u64,
    pub watchers: u64,
    /// Issues and pull requests together, as GitHub counts them.
    pub open_issues: u64,
    pub default_branch: String,
    pub license: Option<String>,
    pub private: bool,
    pub archived: bool,
    /// ISO 8601.
    pub pushed_at: Option<String>,
    pub created_at: Option<String>,
    /// By bytes of code, largest first.
    pub languages: Vec<Language>,
    /// The README rendered by GitHub, and its path in the repository (its links are relative to it).
    pub readme_html: Option<String>,
    pub readme_path: Option<String>,
    pub releases: Vec<Release>,
    /// The latest tags, for repositories that tag without publishing releases.
    pub tags: Vec<String>,
    pub contributors: Vec<Contributor>,
    pub commits: Vec<Commit>,
    /// Commits per week over the last 52 weeks, oldest first; `None` while GitHub computes it.
    pub activity: Option<Vec<Week>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Language {
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub tag: String,
    pub name: Option<String>,
    pub published_at: Option<String>,
    pub url: String,
    pub prerelease: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributor {
    pub login: String,
    pub avatar: String,
    pub url: String,
    pub contributions: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    /// The first line of the message.
    pub title: String,
    pub author: String,
    pub avatar: Option<String>,
    pub date: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Week {
    /// Unix seconds of the week's Sunday.
    pub week: u64,
    pub total: u64,
}

#[derive(Deserialize)]
struct ApiRepo {
    #[serde(default)]
    has_pages: bool,
    full_name: String,
    html_url: String,
    description: Option<String>,
    homepage: Option<String>,
    #[serde(default)]
    topics: Vec<String>,
    stargazers_count: u64,
    forks_count: u64,
    #[serde(default)]
    subscribers_count: u64,
    open_issues_count: u64,
    default_branch: String,
    license: Option<ApiLicense>,
    private: bool,
    archived: bool,
    pushed_at: Option<String>,
    created_at: Option<String>,
}

#[derive(Deserialize)]
struct ApiLicense {
    spdx_id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct ApiReadme {
    path: String,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    published_at: Option<String>,
    html_url: String,
    prerelease: bool,
    draft: bool,
}

#[derive(Deserialize)]
struct ApiTag {
    name: String,
}

#[derive(Deserialize)]
struct ApiContributor {
    login: Option<String>,
    avatar_url: Option<String>,
    html_url: Option<String>,
    contributions: u64,
}

#[derive(Deserialize)]
struct ApiCommit {
    sha: String,
    html_url: String,
    commit: ApiCommitBody,
    author: Option<ApiUser>,
}

#[derive(Deserialize)]
struct ApiCommitBody {
    message: String,
    author: Option<ApiGitAuthor>,
}

#[derive(Deserialize)]
struct ApiGitAuthor {
    name: Option<String>,
    date: Option<String>,
}

#[derive(Deserialize)]
struct ApiUser {
    login: String,
    avatar_url: String,
}

/// A repository as the UI names it: `owner/name` on github.com, else `host/path` (a GitLab project or a GitHub
/// Enterprise repository), the provider read from the services on that host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RepoKey {
    pub provider: Provider,
    pub host: String,
    pub path: String,
}

impl RepoKey {
    pub(crate) fn parse(key: &str, store: &crate::store::Store) -> Result<RepoKey> {
        let (first, rest) = key
            .split_once('/')
            .ok_or_else(|| format!("{key} is not a repository."))?;
        let hosted = first.contains('.') || first.contains(':') || first == "localhost";
        if !hosted {
            return Ok(RepoKey {
                provider: Provider::Github,
                host: "github.com".into(),
                path: key.to_owned(),
            });
        }
        let host = first.to_ascii_lowercase();
        let saved = store.read(|d| {
            d.projects
                .iter()
                .flat_map(|p| &p.services)
                .filter_map(|s| s.repo.as_ref())
                .find(|r| r.host.eq_ignore_ascii_case(&host))
                .map(|r| r.provider)
        });
        let provider = if host == "github.com" {
            Provider::Github
        } else {
            saved
                .or_else(|| crate::repo::known_provider(&host))
                .unwrap_or(Provider::Gitlab)
        };
        Ok(RepoKey {
            provider,
            host,
            path: rest.trim_matches('/').to_owned(),
        })
    }
}

fn is_github_path(path: &str) -> bool {
    path.split('/').count() == 2 && path.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
}

#[tauri::command]
pub async fn repo_overview(store: tauri::State<'_, crate::store::Store>, path: String) -> Result<RepoOverview> {
    let key = RepoKey::parse(&path, &store)?;
    match key.provider {
        Provider::Gitlab => crate::gitlab_overview::overview(&key.host, &key.path).await,
        Provider::Github | Provider::GithubEnterprise => github_overview(&key.host, &key.path).await,
    }
}

/// A repository on github.com, or on a GitHub Enterprise `host`.
async fn github_overview(host: &str, path: &str) -> Result<RepoOverview> {
    if !is_github_path(path) {
        return Err(format!("{path} is not a GitHub repository."));
    }
    let path = path.to_owned();
    let owned_host = host.to_owned();
    let token = github::blocking(move || github::gh_token_for(&owned_host)).await?;
    let client = github::client()?;
    let enterprise = host != "github.com";
    let api = if enterprise {
        github::api_base(host)
    } else {
        String::new()
    };
    let base = format!("{api}/repos/{path}");

    let repo: ApiRepo = github::get(&client, &token, &base).await?;
    let pages = if repo.has_pages {
        #[derive(Deserialize)]
        struct ApiPages {
            html_url: Option<String>,
        }
        let site = github::get::<ApiPages>(&client, &token, &format!("{base}/pages"))
            .await
            .ok();
        site.and_then(|p| p.html_url).or_else(|| {
            if enterprise {
                return None;
            }
            let (owner, name) = repo.full_name.split_once('/')?;
            Some(format!("https://{}.github.io/{name}/", owner.to_lowercase()))
        })
    } else {
        None
    };

    // The rest at the same time; a part that fails is left empty rather than failing the page.
    let spawn = |suffix: &'static str| {
        let (client, token, url) = (client.clone(), token.clone(), format!("{base}{suffix}"));
        (client, token, url)
    };
    let (c, t, u) = spawn("/languages");
    let languages = tauri::async_runtime::spawn(async move {
        github::get::<serde_json::Map<String, serde_json::Value>>(&c, &t, &u).await
    });
    let (c, t, u) = spawn("/readme");
    let readme = tauri::async_runtime::spawn(async move {
        let html = github::get_html(&c, &t, &u).await?;
        let meta = github::get::<ApiReadme>(&c, &t, &u).await.ok();
        Ok::<_, String>((html, meta.map(|m| m.path)))
    });
    let (c, t, u) = spawn("/releases?per_page=6");
    let releases = tauri::async_runtime::spawn(async move { github::get::<Vec<ApiRelease>>(&c, &t, &u).await });
    let (c, t, u) = spawn("/tags?per_page=8");
    let tags = tauri::async_runtime::spawn(async move { github::get::<Vec<ApiTag>>(&c, &t, &u).await });
    let (c, t, u) = spawn("/contributors?per_page=12");
    let contributors = tauri::async_runtime::spawn(async move { github::get::<Vec<ApiContributor>>(&c, &t, &u).await });
    let (c, t, u) = spawn("/commits?per_page=8");
    let commits = tauri::async_runtime::spawn(async move { github::get::<Vec<ApiCommit>>(&c, &t, &u).await });
    let (c, t, u) = spawn("/stats/commit_activity");
    let activity = tauri::async_runtime::spawn(async move { github::get_computed::<Vec<Week>>(&c, &t, &u).await });

    let mut languages: Vec<Language> = languages
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        .map(|(name, bytes)| Language {
            name,
            bytes: bytes.as_u64().unwrap_or(0),
        })
        .collect();
    languages.sort_by_key(|l| std::cmp::Reverse(l.bytes));
    let (readme_html, readme_path) = readme.await.ok().and_then(Result::ok).unwrap_or((None, None));
    let readme_html = match readme_html {
        Some(html) => Some(
            inline_images(
                &client,
                &token,
                &api,
                &path,
                &repo.default_branch,
                readme_path.as_deref(),
                html,
            )
            .await,
        ),
        None => None,
    };
    let releases: Vec<Release> = releases
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        .filter(|r| !r.draft)
        .map(|r| Release {
            tag: r.tag_name,
            name: r.name.filter(|n| !n.trim().is_empty()),
            published_at: r.published_at,
            url: r.html_url,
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
    let contributors = contributors
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        // Anonymous contributors and bots without a page are left out.
        .filter_map(|c| {
            Some(Contributor {
                login: c.login?,
                avatar: c.avatar_url?,
                url: c.html_url?,
                contributions: c.contributions,
            })
        })
        .collect();
    let commits = commits
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
        .into_iter()
        .map(|c| Commit {
            title: c.commit.message.lines().next().unwrap_or_default().to_owned(),
            author: c
                .author
                .as_ref()
                .map(|a| a.login.clone())
                .or_else(|| c.commit.author.as_ref().and_then(|a| a.name.clone()))
                .unwrap_or_default(),
            avatar: c.author.map(|a| a.avatar_url),
            date: c.commit.author.and_then(|a| a.date),
            sha: c.sha,
            url: c.html_url,
        })
        .collect();
    let activity = activity.await.ok().and_then(Result::ok).flatten();

    Ok(RepoOverview {
        provider: if enterprise {
            Provider::GithubEnterprise
        } else {
            Provider::Github
        },
        path: repo.full_name,
        url: repo.html_url,
        description: repo.description.filter(|d| !d.trim().is_empty()),
        homepage: repo.homepage.filter(|h| !h.trim().is_empty()),
        pages,
        topics: repo.topics,
        stars: repo.stargazers_count,
        forks: repo.forks_count,
        watchers: repo.subscribers_count,
        open_issues: repo.open_issues_count,
        default_branch: repo.default_branch,
        license: repo
            .license
            .and_then(|l| l.spdx_id.filter(|id| id != "NOASSERTION").or(l.name)),
        private: repo.private,
        archived: repo.archived,
        pushed_at: repo.pushed_at,
        created_at: repo.created_at,
        languages,
        readme_html,
        readme_path,
        releases,
        tags,
        contributors,
        commits,
        activity,
    })
}

/// Pictures the README takes from its own repository, put in the page as data: a private repository's files cannot be
/// read without a token, which the page does not have.
async fn inline_images(
    client: &reqwest::Client,
    token: &str,
    api: &str,
    repo: &str,
    branch: &str,
    readme: Option<&str>,
    html: String,
) -> String {
    const MAX_IMAGES: usize = 20;
    const MAX_BYTES: usize = 3 * 1024 * 1024;
    let dir = readme.and_then(|p| p.rsplit_once('/')).map_or("", |(dir, _)| dir);
    let mut wanted: Vec<(String, String)> = Vec::new();
    for src in image_sources(&html) {
        if wanted.len() >= MAX_IMAGES || wanted.iter().any(|(s, _)| *s == src) {
            continue;
        }
        if let Some(file) = repo_file(&src, repo, dir) {
            wanted.push((src, file));
        }
    }
    let tasks: Vec<_> = wanted
        .into_iter()
        .map(|(src, file)| {
            let (client, token) = (client.clone(), token.to_owned());
            let url = format!(
                "{api}/repos/{repo}/contents/{}?ref={}",
                crate::skills::encode(&file),
                crate::skills::encode(branch)
            );
            tauri::async_runtime::spawn(async move {
                let bytes = github::get_raw(&client, &token, &url).await.ok().flatten()?;
                let mime = mime_of(&file)?;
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

/// The `src` of every `<img>`, as written.
pub(crate) fn image_sources(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find("<img") {
        rest = &rest[at + 4..];
        let tag = &rest[..rest.find('>').unwrap_or(rest.len())];
        if let Some(start) = tag.find(" src=\"") {
            let value = &tag[start + 6..];
            if let Some(end) = value.find('"') {
                out.push(value[..end].replace("&amp;", "&"));
            }
        }
    }
    out
}

/// The repository file an image points at: a relative path, from the README's folder or the root, or a GitHub
/// `raw`/`blob` link into this repository. `None` for anything else.
fn repo_file(src: &str, repo: &str, dir: &str) -> Option<String> {
    let src = src.split(['?', '#']).next().unwrap_or(src);
    let path = if let Some(rest) = src
        .strip_prefix("https://github.com/")
        .or_else(|| src.strip_prefix('/').filter(|r| r.starts_with(repo)))
    {
        // owner/name/(raw|blob)/ref/path…: the ref is taken as one segment.
        let rest = rest.strip_prefix(repo)?.strip_prefix('/')?;
        let (kind, rest) = rest.split_once('/')?;
        if kind != "raw" && kind != "blob" {
            return None;
        }
        rest.split_once('/')?.1.to_owned()
    } else if src.contains(':') || src.starts_with("//") || src.is_empty() {
        return None;
    } else if let Some(root) = src.strip_prefix('/') {
        root.to_owned()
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
    let path = parts.join("/");
    let decoded = percent_decode(&path);
    (!decoded.is_empty()).then_some(decoded)
}

pub(crate) fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(byte) = text.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(byte);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn mime_of(file: &str) -> Option<&'static str> {
    let ext = file.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match ext.as_str() {
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_repository_files_of_images() {
        let html = r#"<p><img src="docs/logo.svg" alt=""><img alt="b" src="https://camo.githubusercontent.com/x"></p>"#;
        assert_eq!(
            image_sources(html),
            ["docs/logo.svg", "https://camo.githubusercontent.com/x"]
        );
        assert_eq!(repo_file("docs/logo.svg", "o/r", "").as_deref(), Some("docs/logo.svg"));
        assert_eq!(repo_file("./a%20b.png", "o/r", "web").as_deref(), Some("web/a b.png"));
        assert_eq!(repo_file("../x.png", "o/r", "web").as_deref(), Some("x.png"));
        assert_eq!(repo_file("/root.png", "o/r", "web").as_deref(), Some("root.png"));
        assert_eq!(
            repo_file("https://github.com/o/r/raw/main/i/a.png", "o/r", "").as_deref(),
            Some("i/a.png")
        );
        assert_eq!(repo_file("https://github.com/x/y/raw/main/a.png", "o/r", ""), None);
        assert_eq!(repo_file("https://camo.githubusercontent.com/x", "o/r", ""), None);
        assert_eq!(repo_file("../../escape.png", "o/r", "web"), None);
        assert_eq!(mime_of("a.SVG"), Some("image/svg+xml"));
    }

    #[test]
    fn finds_an_accounts_profile_readme() {
        let (repo, api, file) = profile_readme_source("tidewater-surf", true);
        assert_eq!(repo, "tidewater-surf/.github");
        assert_eq!(api, "/repos/tidewater-surf/.github/contents/profile/README.md");
        assert_eq!(file, "profile/README.md");
        let (repo, api, file) = profile_readme_source("jules", false);
        assert_eq!(repo, "jules/jules");
        assert_eq!(api, "/repos/jules/jules/readme");
        assert_eq!(file, "README.md");
        // Its pictures are found from the README's own folder.
        assert_eq!(
            repo_file("logo.png", "tidewater-surf/.github", "profile").as_deref(),
            Some("profile/logo.png")
        );
    }

    #[test]
    fn merges_releases_by_date() {
        let release = |service: &str, tag: &str, at: Option<&str>| ServiceRelease {
            service_id: service.into(),
            tag: tag.into(),
            name: tag.into(),
            body: String::new(),
            published_at: at.map(str::to_owned),
            prerelease: false,
            url: String::new(),
        };
        let app = vec![
            release("app", "v0.9.0", Some("2026-12-05T10:00:00Z")),
            release("app", "v0.8.2", Some("2026-11-21T10:00:00Z")),
            release("app", "v0.1.0", None),
        ];
        let api = vec![
            release("api", "v1.4.0", Some("2026-12-07T10:00:00Z")),
            release("api", "v1.3.0", Some("2026-11-14T10:00:00Z")),
        ];
        let merged: Vec<String> = newest_first(vec![app, api])
            .into_iter()
            .map(|r| format!("{}@{}", r.service_id, r.tag))
            .collect();
        assert_eq!(
            merged,
            ["api@v1.4.0", "app@v0.9.0", "app@v0.8.2", "api@v1.3.0", "app@v0.1.0"]
        );
    }

    #[test]
    fn names_repositories_by_host() {
        let dir = std::env::temp_dir().join(format!("ava-repo-keys-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = crate::store::Store::open(dir.join("ava-test.json")).unwrap();
        let project: crate::store::Project = serde_json::from_value(serde_json::json!({
            "id": "p1", "name": "Halden", "key": "HAL", "createdAt": 0,
            "services": [{
                "id": "s1", "name": "API", "createdAt": 0,
                "repo": { "provider": "githubEnterprise", "url": "https://github.acme.corp/team/api",
                          "host": "github.acme.corp", "path": "team/api" }
            }]
        }))
        .unwrap();
        store
            .write(|d| {
                d.projects.push(project);
                Ok::<_, String>(())
            })
            .unwrap();
        let key = RepoKey::parse("halden/store-web", &store).unwrap();
        assert_eq!(
            (key.provider, key.host.as_str(), key.path.as_str()),
            (Provider::Github, "github.com", "halden/store-web")
        );
        let key = RepoKey::parse("gitlab.com/halden/store/email-worker", &store).unwrap();
        assert_eq!(
            (key.provider, key.host.as_str(), key.path.as_str()),
            (Provider::Gitlab, "gitlab.com", "halden/store/email-worker")
        );
        // A GitHub Enterprise is known by its saved services.
        let key = RepoKey::parse("GitHub.Acme.Corp/team/api", &store).unwrap();
        assert_eq!(
            (key.provider, key.host.as_str(), key.path.as_str()),
            (Provider::GithubEnterprise, "github.acme.corp", "team/api")
        );
        assert!(RepoKey::parse("nothing", &store).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_repository_summaries() {
        assert!(is_repo_path("tidewater-surf/bookings-api"));
        for bad in ["o/a\") { x", "o/a/b", "/a", "o"] {
            assert!(!is_repo_path(bad), "{bad}");
        }
        let query = summary_query(&["o/a".into(), "o/b".into()]);
        assert!(query.contains("r0: repository(owner: \"o\", name: \"a\")"));
        assert!(query.contains("r1: repository(owner: \"o\", name: \"b\")"));
        let answer = serde_json::json!({
            "r0": {
                "nameWithOwner": "o/a", "url": "https://github.com/o/a", "isPrivate": true, "isArchived": false,
                "pushedAt": "2026-12-10T09:00:00Z", "stargazerCount": 12, "forkCount": 1,
                "watchers": { "totalCount": 5 }, "issues": { "totalCount": 7 }, "pullRequests": { "totalCount": 2 },
                "languages": { "edges": [{ "size": 500, "node": { "name": "TypeScript" } }] },
                "latestRelease": { "tagName": "v0.9.0", "name": "", "publishedAt": null, "url": "u", "isPrerelease": false }
            },
            "r1": null
        });
        let found = summaries_of(&answer, 2);
        assert_eq!(found.len(), 1);
        let a = &found[0];
        assert_eq!(
            (a.stars, a.watchers, a.open_issues, a.open_pull_requests),
            (12, 5, 7, 2)
        );
        assert_eq!(a.languages[0].name, "TypeScript");
        let release = a.latest_release.as_ref().unwrap();
        assert_eq!((release.tag.as_str(), release.name.as_deref()), ("v0.9.0", None));
    }

    #[test]
    #[ignore = "network and GitHub CLI"]
    fn reads_a_real_repository() {
        let o = tauri::async_runtime::block_on(github_overview("github.com", "tauri-apps/tauri")).unwrap();
        assert!(o.stars > 1000);
        assert!(o.readme_html.is_some_and(|h| h.contains("<h")));
        assert!(!o.languages.is_empty());
        println!(
            "{} contributors, {} commits, activity {:?}",
            o.contributors.len(),
            o.commits.len(),
            o.activity.map(|a| a.len())
        );
    }
}

/// A release of one of a project's services, with its notes.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceRelease {
    pub service_id: String,
    pub tag: String,
    pub name: String,
    /// Markdown, as written on GitHub.
    pub body: String,
    pub published_at: Option<String>,
    pub prerelease: bool,
    pub url: String,
}

/// The published releases of a project's services (GitHub, GitHub Enterprise and GitLab), newest first: the Releases
/// tab.
#[tauri::command]
pub async fn project_releases(
    store: tauri::State<'_, crate::store::Store>,
    project_id: String,
) -> Result<Vec<ServiceRelease>> {
    let repos: Vec<(String, crate::repo::Repo)> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| {
                p.services
                    .iter()
                    .filter_map(|s| s.repo.as_ref().map(|r| (s.id.clone(), r.clone())))
                    .collect()
            })
            .unwrap_or_default()
    });
    if repos.is_empty() {
        return Ok(vec![]);
    }
    let client = github::client()?;
    let mut done = std::collections::HashSet::new();
    // Every repository at once; one that fails is left out, unless they all do.
    let tasks: Vec<_> = repos
        .into_iter()
        // Two services on one repository share its releases: listed once, under the first.
        .filter(|(_, r)| done.insert((r.host.clone(), r.path.clone())))
        .map(|(service_id, repo)| {
            let client = client.clone();
            tauri::async_runtime::spawn(async move {
                let list = repo_releases(&client, &repo, 50).await?;
                Ok::<_, String>(
                    list.into_iter()
                        .map(|r| ServiceRelease {
                            service_id: service_id.clone(),
                            name: r.name.unwrap_or_else(|| r.tag.clone()),
                            tag: r.tag,
                            body: r.body,
                            published_at: r.published_at,
                            prerelease: r.prerelease,
                            url: r.url,
                        })
                        .collect::<Vec<_>>(),
                )
            })
        })
        .collect();
    let mut lists = Vec::new();
    let mut failure = None;
    for task in tasks {
        match task.await.map_err(|e| e.to_string()).and_then(|r| r) {
            Ok(list) => lists.push(list),
            Err(e) => failure = Some(e),
        }
    }
    match failure {
        Some(e) if lists.is_empty() => Err(e),
        _ => Ok(newest_first(lists)),
    }
}

/// A repository's published releases (drafts left out), newest first, on whichever host it lives.
async fn repo_releases(
    client: &reqwest::Client,
    repo: &crate::repo::Repo,
    per_page: u32,
) -> Result<Vec<crate::gitlab_overview::Published>> {
    if repo.provider == Provider::Gitlab {
        return crate::gitlab_overview::releases(&repo.host, &repo.path, per_page).await;
    }
    let (api, token) = github_access(repo).await?;
    let url = format!("{api}/repos/{}/releases?per_page={per_page}", repo.path);
    let list = github::get::<Vec<ApiRelease>>(client, &token, &url).await?;
    Ok(list
        .into_iter()
        .filter(|r| !r.draft)
        .map(|r| crate::gitlab_overview::Published {
            name: r.name.filter(|n| !n.is_empty()),
            tag: r.tag_name,
            body: r.body.unwrap_or_default(),
            published_at: r.published_at,
            prerelease: r.prerelease,
            url: r.html_url,
        })
        .collect())
}

/// A repository's latest tags' names.
async fn repo_tags(client: &reqwest::Client, repo: &crate::repo::Repo, per_page: u32) -> Result<Vec<String>> {
    if repo.provider == Provider::Gitlab {
        return crate::gitlab_overview::tags(&repo.host, &repo.path, per_page).await;
    }
    let (api, token) = github_access(repo).await?;
    let url = format!("{api}/repos/{}/tags?per_page={per_page}", repo.path);
    let list = github::get::<Vec<ApiTag>>(client, &token, &url).await?;
    Ok(list.into_iter().map(|t| t.name).collect())
}

/// The API's root for a GitHub repository (empty for github.com, whose paths `github::get` completes) and the token
/// for its host.
async fn github_access(repo: &crate::repo::Repo) -> Result<(String, String)> {
    let host = repo.host.clone();
    let token = github::blocking(move || github::gh_token_for(&host)).await?;
    let api = if repo.provider == Provider::Github {
        String::new()
    } else {
        github::api_base(&repo.host)
    };
    Ok((api, token))
}

/// Every repository's releases in one list, newest first; those without a date last. A repository's own order is kept
/// between releases of the same moment.
fn newest_first(lists: Vec<Vec<ServiceRelease>>) -> Vec<ServiceRelease> {
    let mut out: Vec<ServiceRelease> = lists.into_iter().flatten().collect();
    out.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    out
}

/// The versions a project's services name (GitHub, GitHub Enterprise and GitLab): their releases' and tags' names,
/// newest first, without repeats.
#[tauri::command]
pub async fn project_versions(store: tauri::State<'_, crate::store::Store>, project_id: String) -> Result<Vec<String>> {
    let repos: Vec<crate::repo::Repo> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.services.iter().filter_map(|s| s.repo.clone()).collect())
            .unwrap_or_default()
    });
    if repos.is_empty() {
        return Ok(vec![]);
    }
    let client = github::client()?;
    let mut names = Vec::new();
    let mut seen_repos = std::collections::HashSet::new();
    for repo in repos
        .iter()
        .filter(|r| seen_repos.insert((r.host.clone(), r.path.clone())))
    {
        if let Ok(list) = repo_releases(&client, repo, 20).await {
            names.extend(list.into_iter().map(|r| r.tag));
        }
        if let Ok(list) = repo_tags(&client, repo, 20).await {
            names.extend(list);
        }
    }
    let mut seen = std::collections::HashSet::new();
    names.retain(|n| seen.insert(n.clone()));
    Ok(names)
}

/// A GitHub account's profile README: the page an organization or a user shows above its repositories.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileReadme {
    pub login: String,
    pub organization: bool,
    /// The repository it is written in, `owner/name`, and its page: its links are relative to it.
    pub path: String,
    pub url: String,
    pub default_branch: String,
    pub readme_path: String,
    /// Rendered by GitHub.
    pub readme_html: String,
}

/// Where an account's profile README is: an organization's is `profile/README.md` in its `.github` repository, a
/// user's the README of the repository named after them. The repository, the API path to read it rendered, and its
/// path in the repository.
fn profile_readme_source(login: &str, organization: bool) -> (String, String, &'static str) {
    if organization {
        let repo = format!("{login}/.github");
        let api = format!("/repos/{repo}/contents/profile/README.md");
        (repo, api, "profile/README.md")
    } else {
        let repo = format!("{login}/{login}");
        let api = format!("/repos/{repo}/readme");
        (repo, api, "README.md")
    }
}

/// The profile README of the organization or user a project follows; `None` when it has none.
#[tauri::command]
pub async fn profile_readme(login: String) -> Result<Option<ProfileReadme>> {
    if login.is_empty() || !login.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("{login} is not a GitHub account."));
    }
    #[derive(Deserialize)]
    struct ApiOwner {
        #[serde(rename = "type")]
        kind: String,
    }
    #[derive(Deserialize)]
    struct ApiBranch {
        default_branch: String,
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let owner: ApiOwner = github::get(&client, &token, &format!("/users/{login}")).await?;
    let organization = owner.kind == "Organization";
    let (path, api, readme_path) = profile_readme_source(&login, organization);
    let Some(html) = github::get_html(&client, &token, &api).await? else {
        return Ok(None);
    };
    let default_branch = github::get::<ApiBranch>(&client, &token, &format!("/repos/{path}"))
        .await
        .map_or_else(|_| "HEAD".to_owned(), |r| r.default_branch);
    let readme_html = inline_images(&client, &token, "", &path, &default_branch, Some(readme_path), html).await;
    Ok(Some(ProfileReadme {
        login,
        organization,
        url: format!("https://github.com/{path}"),
        path,
        default_branch,
        readme_path: readme_path.to_owned(),
        readme_html,
    }))
}

/// A repository in a few numbers, for a project's overview of all its repositories at once.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSummary {
    pub provider: Provider,
    /// `owner/name` (a GitLab project's full path).
    pub path: String,
    pub url: String,
    pub private: bool,
    pub archived: bool,
    /// ISO 8601.
    pub pushed_at: Option<String>,
    pub stars: u64,
    pub forks: u64,
    pub watchers: u64,
    /// Issues alone, pull requests apart.
    pub open_issues: u64,
    pub open_pull_requests: u64,
    /// By bytes of code, largest first.
    pub languages: Vec<Language>,
    pub latest_release: Option<Release>,
}

/// Repositories asked of GitHub in one query.
const SUMMARY_BATCH: usize = 25;

fn is_repo_path(path: &str) -> bool {
    path.split('/').count() == 2
        && path
            .split('/')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))
}

/// One GraphQL query for several repositories, each under its own alias (`r0`, `r1`…).
fn summary_query(paths: &[String]) -> String {
    let mut query = String::from("query {");
    for (i, path) in paths.iter().enumerate() {
        let (owner, name) = path.split_once('/').unwrap_or_default();
        query.push_str(&format!(
            " r{i}: repository(owner: \"{owner}\", name: \"{name}\") {{ nameWithOwner url isPrivate isArchived pushedAt \
             stargazerCount forkCount watchers {{ totalCount }} issues(states: OPEN) {{ totalCount }} \
             pullRequests(states: OPEN) {{ totalCount }} \
             languages(first: 10, orderBy: {{ field: SIZE, direction: DESC }}) {{ edges {{ size node {{ name }} }} }} \
             latestRelease {{ tagName name publishedAt url isPrerelease }} }}"
        ));
    }
    query.push_str(" }");
    query
}

/// The repositories of a query's answer, in the order asked; one GitHub did not find is left out.
fn summaries_of(answer: &serde_json::Value, count: usize) -> Vec<RepoSummary> {
    let text = |v: &serde_json::Value| v.as_str().map(str::to_owned);
    let number = |v: &serde_json::Value| v.as_u64().unwrap_or(0);
    (0..count)
        .filter_map(|i| {
            let r = answer.get(format!("r{i}")).filter(|r| !r.is_null())?;
            let languages = r["languages"]["edges"]
                .as_array()
                .map(|edges| {
                    edges
                        .iter()
                        .filter_map(|e| {
                            Some(Language {
                                name: text(&e["node"]["name"])?,
                                bytes: number(&e["size"]),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let release = &r["latestRelease"];
            Some(RepoSummary {
                provider: Provider::Github,
                path: text(&r["nameWithOwner"])?,
                url: text(&r["url"])?,
                private: r["isPrivate"].as_bool().unwrap_or(false),
                archived: r["isArchived"].as_bool().unwrap_or(false),
                pushed_at: text(&r["pushedAt"]),
                stars: number(&r["stargazerCount"]),
                forks: number(&r["forkCount"]),
                watchers: number(&r["watchers"]["totalCount"]),
                open_issues: number(&r["issues"]["totalCount"]),
                open_pull_requests: number(&r["pullRequests"]["totalCount"]),
                languages,
                latest_release: text(&release["tagName"]).map(|tag| Release {
                    tag,
                    name: text(&release["name"]).filter(|n| !n.trim().is_empty()),
                    published_at: text(&release["publishedAt"]),
                    url: text(&release["url"]).unwrap_or_default(),
                    prerelease: release["isPrerelease"].as_bool().unwrap_or(false),
                }),
            })
        })
        .collect()
}

/// A few numbers of each of a project's repositories: the overview's "All repositories". github.com's in one GraphQL
/// query; GitLab's (`host/path` keys) and a GitHub Enterprise's one by one.
#[tauri::command]
pub async fn repos_summary(
    store: tauri::State<'_, crate::store::Store>,
    paths: Vec<String>,
) -> Result<Vec<RepoSummary>> {
    let keys: Vec<RepoKey> = paths.iter().filter_map(|p| RepoKey::parse(p, &store).ok()).collect();
    let github_paths: Vec<String> = keys
        .iter()
        .filter(|k| k.provider == Provider::Github && is_repo_path(&k.path))
        .map(|k| k.path.clone())
        .collect();
    let mut out = Vec::new();
    if !github_paths.is_empty() {
        let token = github::blocking(github::gh_token).await?;
        let client = github::client()?;
        for chunk in github_paths.chunks(SUMMARY_BATCH) {
            let answer: serde_json::Value = github::graphql(&client, &token, &summary_query(chunk)).await?;
            out.extend(summaries_of(&answer, chunk.len()));
        }
    }
    let others: Vec<_> = keys
        .into_iter()
        .filter(|k| k.provider != Provider::Github)
        .map(|k| {
            tauri::async_runtime::spawn(async move {
                match k.provider {
                    Provider::Gitlab => crate::gitlab_overview::summary(&k.host, &k.path).await,
                    _ => github_overview(&k.host, &k.path).await.map(summary_of_overview),
                }
            })
        })
        .collect();
    let mut failure = None;
    for task in others {
        match task.await.map_err(|e| e.to_string()).and_then(|r| r) {
            Ok(summary) => out.push(summary),
            Err(e) => failure = Some(e),
        }
    }
    match failure {
        Some(e) if out.is_empty() => Err(e),
        _ => Ok(out),
    }
}

/// A full overview cut down to a summary: a GitHub Enterprise's, read without GraphQL.
fn summary_of_overview(o: RepoOverview) -> RepoSummary {
    RepoSummary {
        provider: o.provider,
        path: o.path,
        url: o.url,
        private: o.private,
        archived: o.archived,
        pushed_at: o.pushed_at,
        stars: o.stars,
        forks: o.forks,
        watchers: o.watchers,
        open_issues: o.open_issues,
        open_pull_requests: 0,
        languages: o.languages,
        latest_release: o.releases.into_iter().find(|r| !r.prerelease),
    }
}
