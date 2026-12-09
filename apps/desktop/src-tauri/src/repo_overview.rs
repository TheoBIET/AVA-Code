//! What GitHub knows about a repository, for the project's overview: its numbers, README, languages, releases,
//! contributors, last commits and a year of weekly commit counts. Read fresh each time; the UI keeps it a while.

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::github;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoOverview {
    /// `owner/name`.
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

#[tauri::command]
pub async fn repo_overview(path: String) -> Result<RepoOverview> {
    if path.split('/').count() != 2 || !path.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) {
        return Err(format!("{path} is not a GitHub repository."));
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let base = format!("/repos/{path}");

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
                "/repos/{repo}/contents/{}?ref={}",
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
fn image_sources(html: &str) -> Vec<String> {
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

fn percent_decode(text: &str) -> String {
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

fn mime_of(file: &str) -> Option<&'static str> {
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
    #[ignore = "network and GitHub CLI"]
    fn reads_a_real_repository() {
        let o = tauri::async_runtime::block_on(repo_overview("tauri-apps/tauri".into())).unwrap();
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

/// The published releases of a project's GitHub services, newest first: the Releases tab.
#[tauri::command]
pub async fn project_releases(
    store: tauri::State<'_, crate::store::Store>,
    project_id: String,
) -> Result<Vec<ServiceRelease>> {
    let repos: Vec<(String, String)> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| {
                p.services
                    .iter()
                    .filter_map(|s| s.repo.as_ref().map(|r| (s.id.clone(), r)))
                    .filter(|(_, r)| r.provider == crate::repo::Provider::Github)
                    .map(|(id, r)| (id, r.path.clone()))
                    .collect()
            })
            .unwrap_or_default()
    });
    if repos.is_empty() {
        return Ok(vec![]);
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let mut out = Vec::new();
    let mut done = std::collections::HashSet::new();
    for (service_id, path) in repos {
        // Two services on one repository share its releases: listed once, under the first.
        if !done.insert(path.clone()) {
            continue;
        }
        let list =
            github::get::<Vec<ApiRelease>>(&client, &token, &format!("/repos/{path}/releases?per_page=50")).await?;
        out.extend(list.into_iter().filter(|r| !r.draft).map(|r| ServiceRelease {
            service_id: service_id.clone(),
            name: r.name.filter(|n| !n.is_empty()).unwrap_or_else(|| r.tag_name.clone()),
            tag: r.tag_name,
            body: r.body.unwrap_or_default(),
            published_at: r.published_at,
            prerelease: r.prerelease,
            url: r.html_url,
        }));
    }
    out.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    Ok(out)
}

/// The versions a project's GitHub services name: their releases' and tags' names, newest first, without repeats.
#[tauri::command]
pub async fn project_versions(store: tauri::State<'_, crate::store::Store>, project_id: String) -> Result<Vec<String>> {
    let repos: Vec<String> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| {
                p.services
                    .iter()
                    .filter_map(|s| s.repo.as_ref())
                    .filter(|r| r.provider == crate::repo::Provider::Github)
                    .map(|r| r.path.clone())
                    .collect()
            })
            .unwrap_or_default()
    });
    if repos.is_empty() {
        return Ok(vec![]);
    }
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let mut names = Vec::new();
    for path in repos.iter().collect::<std::collections::BTreeSet<_>>() {
        if let Ok(list) =
            github::get::<Vec<ApiRelease>>(&client, &token, &format!("/repos/{path}/releases?per_page=20")).await
        {
            names.extend(list.into_iter().map(|r| r.tag_name));
        }
        if let Ok(list) = github::get::<Vec<ApiTag>>(&client, &token, &format!("/repos/{path}/tags?per_page=20")).await
        {
            names.extend(list.into_iter().map(|t| t.name));
        }
    }
    let mut seen = std::collections::HashSet::new();
    names.retain(|n| seen.insert(n.clone()));
    Ok(names)
}
