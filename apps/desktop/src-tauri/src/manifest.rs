//! What a service's repository says about it: its manifest (name, version, description, stack) and, for a monorepo,
//! the packages it holds, which can become sub-services.
//!
//! Read through the GitHub API with the GitHub CLI's token (the repository's file list, then only the manifests; a GitHub
//! Enterprise's API with its host's token), from the service's clone on this Mac for other hosts, or through GitLab's
//! API with the GitLab CLI's token for the host (public repositories without one).

use std::collections::{BTreeMap, HashSet};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

use crate::github;
use crate::projects::{find, not_found, now};
use crate::repo::{Provider, Repo};
use crate::store::{Project, Service, Store};

type Result<T> = std::result::Result<T, String>;

/// At most this many package manifests are read in one repository.
const MAX_PACKAGES: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ecosystem {
    Node,
    Rust,
    Python,
    Go,
}

/// One manifest: `package.json`, `Cargo.toml`, `pyproject.toml` or `go.mod`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    /// The folder in the repository, `""` at the root.
    pub path: String,
    pub ecosystem: Ecosystem,
    pub name: Option<String>,
    pub version: Option<String>,
    pub description: Option<String>,
    /// Frameworks found in its dependencies, e.g. `Next.js`, `Tauri`.
    #[serde(default)]
    pub stack: Vec<String>,
}

/// A monorepo: the tool that declares its packages, and the packages.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    /// `pnpm workspace`, `Cargo workspace`, or `Several packages` when nothing declares them.
    pub tool: String,
    pub packages: Vec<Manifest>,
}

/// Reads the service's repository and saves what it found on the service.
#[tauri::command]
pub async fn inspect_service(store: State<'_, Store>, project_id: String, service_id: String) -> Result<Project> {
    let repo = store
        .read(|d| {
            let project = d.projects.iter().find(|p| p.id == project_id)?;
            let service = project.services.iter().find(|s| s.id == service_id)?;
            // A sub-service's clone is its parent's.
            let parent = service
                .parent_id
                .as_ref()
                .and_then(|id| project.services.iter().find(|s| &s.id == id));
            let folders: Vec<String> = [
                service.folder.clone(),
                parent.and_then(|p| p.folder.clone()),
                project.path.clone(),
            ]
            .into_iter()
            .flatten()
            .collect();
            Some((service.repo.clone(), service.path.clone(), folders))
        })
        .ok_or_else(not_found)?;
    let (Some(repo), path, folders) = repo else {
        return Err("This service has no repository to read.".to_owned());
    };
    let root = path.as_deref().unwrap_or("");
    // The service's clone (else the project's folder) when it holds this repository: GitLab and other hosts are read
    // there first, GitHub when its API fails.
    let local = folders.into_iter().map(std::path::PathBuf::from).find(|dir| {
        crate::folders::folder_repo(dir).is_some_and(|r| r.host == repo.host && r.path.eq_ignore_ascii_case(&repo.path))
    });
    let (manifest, workspace) = match local {
        Some(dir) if repo.provider != Provider::Github => read_folder(&dir, root).await?,
        Some(dir) => match read_repo(&repo, root).await {
            Ok(found) => found,
            Err(_) => read_folder(&dir, root).await?,
        },
        None => read_repo(&repo, root).await?,
    };
    store.write(|d| {
        let project = find(d, &project_id)?;
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?;
        service.manifest = manifest;
        service.workspace = workspace;
        service.inspected_at = Some(now());
        Ok(project.clone())
    })
}

/// Adds the monorepo's packages at `paths` as sub-services of the service.
#[tauri::command]
pub fn split_service(
    store: State<'_, Store>,
    project_id: String,
    service_id: String,
    paths: Vec<String>,
) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        split(project, &service_id, &paths)?;
        Ok(project.clone())
    })
}

/// Adds the monorepo packages at `paths` of the service as its sub-services, skipping those already there.
pub(crate) fn split(project: &mut Project, service_id: &str, paths: &[String]) -> Result<()> {
    let parent = project
        .services
        .iter()
        .find(|s| s.id == service_id)
        .ok_or_else(not_found)?
        .clone();
    let workspace = parent.workspace.as_ref().ok_or("This service is not a monorepo.")?;
    let existing: HashSet<&str> = project
        .services
        .iter()
        .filter(|s| s.parent_id.as_deref() == Some(service_id))
        .filter_map(|s| s.path.as_deref())
        .collect();
    let added: Vec<Service> = workspace
        .packages
        .iter()
        .filter(|m| paths.contains(&m.path) && !existing.contains(m.path.as_str()))
        .map(|m| Service {
            properties: Default::default(),
            extra: Default::default(),
            id: Uuid::new_v4().to_string(),
            name: service_name(m),
            repo: parent.repo.clone(),
            created_at: now(),
            parent_id: Some(service_id.to_owned()),
            path: Some(m.path.clone()),
            manifest: Some(m.clone()),
            workspace: None,
            inspected_at: parent.inspected_at,
            icon: None,
            folder: None,
            place: None,
            remote: None,
        })
        .collect();
    // Sub-services go right after their parent and its existing sub-services.
    let at = project
        .services
        .iter()
        .rposition(|s| s.id == service_id || s.parent_id.as_deref() == Some(service_id))
        .map_or(project.services.len(), |i| i + 1);
    project.services.splice(at..at, added);
    Ok(())
}

/// `@acme/web` reads `web`; a package without a name takes its folder's.
fn service_name(manifest: &Manifest) -> String {
    manifest
        .name
        .as_deref()
        .map(|n| n.rsplit('/').next().unwrap_or(n).to_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| manifest.path.rsplit('/').next().unwrap_or(&manifest.path).to_owned())
}

// ---------------------------------------------------------------------------------------------------------------
// Reading a repository

#[derive(Deserialize)]
struct ApiRepo {
    default_branch: String,
}

#[derive(Deserialize)]
struct ApiTree {
    tree: Vec<ApiEntry>,
}

#[derive(Deserialize)]
struct ApiEntry {
    path: String,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Deserialize)]
struct ApiFile {
    content: String,
}

/// Where a repository's files are read: GitHub's API, GitLab's (public repositories), or the folder on this Mac.
#[derive(Clone)]
enum Source {
    Github {
        client: reqwest::Client,
        token: String,
        base: String,
        prefix: String,
    },
    Gitlab {
        client: reqwest::Client,
        token: Option<String>,
        base: String,
        branch: String,
        prefix: String,
    },
    Local {
        root: std::path::PathBuf,
    },
}

impl Source {
    /// One file, by its path from the folder read; None when it cannot be read.
    async fn read(self, path: String) -> Option<(String, String)> {
        let text = match self {
            Source::Github {
                client,
                token,
                base,
                prefix,
            } => {
                let file: ApiFile = github::get(&client, &token, &format!("{base}/contents/{prefix}{path}"))
                    .await
                    .ok()?;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(file.content.replace('\n', ""))
                    .ok()?;
                String::from_utf8(bytes).ok()?
            }
            Source::Gitlab {
                client,
                token,
                base,
                branch,
                prefix,
            } => {
                let url = format!(
                    "{base}/repository/files/{}/raw?ref={}",
                    encode(&format!("{prefix}{path}")),
                    encode(&branch)
                );
                let mut request = client.get(url);
                if let Some(token) = &token {
                    request = request.bearer_auth(token);
                }
                let response = request.send().await.ok()?;
                if !response.status().is_success() {
                    return None;
                }
                response.text().await.ok()?
            }
            Source::Local { root } => {
                let file = root.join(&path);
                tauri::async_runtime::spawn_blocking(move || std::fs::read_to_string(file).ok())
                    .await
                    .ok()??
            }
        };
        Some((path, text))
    }
}

/// `encodeURIComponent`, for GitLab's API paths.
fn encode(text: &str) -> String {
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

/// The manifest at `root` (a folder of the repository) and, if `root` holds a monorepo, its packages.
pub(crate) async fn read_repo(repo: &Repo, root: &str) -> Result<(Option<Manifest>, Option<Workspace>)> {
    let prefix = if root.is_empty() {
        String::new()
    } else {
        format!("{root}/")
    };
    let under = |paths: Vec<String>| -> Vec<String> {
        paths
            .into_iter()
            .filter_map(|p| p.strip_prefix(&prefix).map(str::to_owned))
            .collect()
    };
    match repo.provider {
        Provider::Github | Provider::GithubEnterprise => {
            let host = repo.host.clone();
            let token = github::blocking(move || github::gh_token_for(&host)).await?;
            let client = github::client()?;
            // github.com's API by path; a GitHub Enterprise's by its full URL.
            let api = if repo.provider == Provider::Github {
                String::new()
            } else {
                github::api_base(&repo.host)
            };
            let base = format!("{api}/repos/{}", repo.path);
            let info: ApiRepo = github::get(&client, &token, &base).await?;
            let tree: ApiTree = github::get(
                &client,
                &token,
                &format!("{base}/git/trees/{}?recursive=1", info.default_branch),
            )
            .await?;
            let files = under(
                tree.tree
                    .into_iter()
                    .filter(|e| e.kind == "blob")
                    .map(|e| e.path)
                    .collect(),
            );
            read_from(
                Source::Github {
                    client,
                    token,
                    base,
                    prefix: prefix.clone(),
                },
                files,
            )
            .await
        }
        Provider::Gitlab => {
            let client = github::client()?;
            // The GitLab CLI's token for the host reads private repositories; without one, public ones only.
            let token = crate::gitlab::maybe_token(&repo.host).await;
            let base = format!("https://{}/api/v4/projects/{}", repo.host, encode(&repo.path));
            let info: ApiRepo = gitlab_get(&client, token.as_deref(), &base).await?;
            let mut paths = vec![];
            // A hundred entries a page; a very large repository is read in part.
            for page in 1..=30 {
                let url = format!(
                    "{base}/repository/tree?recursive=true&per_page=100&page={page}&ref={}",
                    encode(&info.default_branch)
                );
                let entries: Vec<ApiEntry> = gitlab_get(&client, token.as_deref(), &url).await?;
                let done = entries.len() < 100;
                paths.extend(entries.into_iter().filter(|e| e.kind == "blob").map(|e| e.path));
                if done {
                    break;
                }
            }
            let source = Source::Gitlab {
                client,
                token,
                base,
                branch: info.default_branch,
                prefix: prefix.clone(),
            };
            read_from(source, under(paths)).await
        }
    }
}

async fn gitlab_get<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    token: Option<&str>,
    url: &str,
) -> Result<T> {
    let mut request = client.get(url);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    match response.status().as_u16() {
        200..=299 => response.json().await.map_err(|e| e.to_string()),
        401 | 403 | 404 if token.is_some() => {
            Err("GitLab did not show this repository: your GitLab account may not reach it.".into())
        }
        401 | 403 | 404 => Err(
            "GitLab did not show this repository: connect your GitLab account for its host in Settings, or clone it \
             on this Mac."
                .into(),
        ),
        code => Err(format!("GitLab answered {code}.")),
    }
}

/// The same, from the repository's folder on this Mac (`root` inside it): the files git tracks.
pub(crate) async fn read_folder(dir: &std::path::Path, root: &str) -> Result<(Option<Manifest>, Option<Workspace>)> {
    let folder = if root.is_empty() {
        dir.to_path_buf()
    } else {
        dir.join(root)
    };
    let listed = folder.clone();
    let files = github::blocking(move || {
        let output = crate::wsl::Command::new("git")
            .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
            .current_dir(&listed)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("This folder is not a git repository.".to_owned());
        }
        Ok(String::from_utf8_lossy(&output.stdout)
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>())
    })
    .await?;
    read_from(Source::Local { root: folder }, files).await
}

/// The manifests among `files` (paths from the folder read), read from `source`.
async fn read_from(source: Source, files: Vec<String>) -> Result<(Option<Manifest>, Option<Workspace>)> {
    let read = |path: String| source.clone().read(path);

    // The root's manifests and workspace files first: they say where the packages are.
    let wanted: Vec<String> = ROOT_FILES
        .iter()
        .filter(|f| files.iter().any(|p| p == *f))
        .map(|f| (*f).to_owned())
        .collect();
    let root_files: BTreeMap<String, String> = futures_join(wanted.into_iter().map(read))
        .await
        .into_iter()
        .flatten()
        .collect();

    let root_manifest = manifest_in(&root_files, "");
    let plan = plan_packages(&files, &root_files);
    let workspace = match plan {
        Some((tool, manifests)) => {
            let contents: BTreeMap<String, String> = futures_join(manifests.into_iter().map(read))
                .await
                .into_iter()
                .flatten()
                .collect();
            let mut packages: Vec<Manifest> = package_dirs(&contents)
                .into_iter()
                .filter_map(|dir| manifest_in(&contents, &dir))
                .map(|mut m| {
                    inherit_versions(&mut m, &root_files);
                    m
                })
                .collect();
            packages.sort_by(|a, b| a.path.cmp(&b.path));
            (!packages.is_empty()).then_some(Workspace { tool, packages })
        }
        None => None,
    };
    Ok((root_manifest, workspace))
}

/// Runs the futures at the same time; the ones that panicked are left out.
async fn futures_join<F>(futures: impl Iterator<Item = F>) -> Vec<F::Output>
where
    F: std::future::Future + Send + 'static,
    F::Output: Send + 'static,
{
    let handles: Vec<_> = futures.map(tauri::async_runtime::spawn).collect();
    let mut out = Vec::with_capacity(handles.len());
    for handle in handles {
        if let Ok(value) = handle.await {
            out.push(value);
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// Pure part: which files to read, and what they say

const MANIFESTS: [&str; 4] = ["package.json", "Cargo.toml", "pyproject.toml", "go.mod"];
const ROOT_FILES: [&str; 7] = [
    "package.json",
    "Cargo.toml",
    "pyproject.toml",
    "go.mod",
    "pnpm-workspace.yaml",
    "lerna.json",
    "go.work",
];
/// Folders that hold packages by convention, when nothing declares them.
const PACKAGE_DIRS: [&str; 12] = [
    "apps", "packages", "services", "crates", "libs", "modules", "backend", "frontend", "api", "web", "server",
    "client",
];
const IGNORED: [&str; 12] = [
    "node_modules",
    "vendor",
    "dist",
    "build",
    "target",
    "out",
    "fixtures",
    "__tests__",
    "test",
    "tests",
    "examples",
    "example",
];

/// The monorepo's tool and the package manifests to read, or `None` for a single-package repository.
fn plan_packages(files: &[String], root: &BTreeMap<String, String>) -> Option<(String, Vec<String>)> {
    let manifests: Vec<&String> = files
        .iter()
        .filter(|path| {
            let (dir, file) = path.rsplit_once('/').unwrap_or(("", path));
            !dir.is_empty()
                && MANIFESTS.contains(&file)
                && dir.split('/').count() <= 3
                && !dir.split('/').any(|seg| seg.starts_with('.') || IGNORED.contains(&seg))
        })
        .collect();
    let in_dirs = |patterns: &[String]| -> Vec<String> {
        let (exclude, include): (Vec<&String>, Vec<&String>) = patterns.iter().partition(|p| p.starts_with('!'));
        manifests
            .iter()
            .filter(|path| {
                let dir = path.rsplit_once('/').map_or("", |(d, _)| d);
                include
                    .iter()
                    .any(|p| glob(p.trim_start_matches("./").trim_end_matches('/'), dir))
                    && !exclude
                        .iter()
                        .any(|p| glob(p[1..].trim_start_matches("./").trim_end_matches('/'), dir))
            })
            .map(|p| (*p).clone())
            .collect()
    };

    let declared = workspace_patterns(root);
    if let Some((tool, patterns)) = declared {
        let found = in_dirs(&patterns);
        if !found.is_empty() {
            return Some((tool, found.into_iter().take(MAX_PACKAGES).collect()));
        }
    }
    // Nothing declared: several manifests in the usual package folders still make a monorepo.
    let conventional: Vec<String> = manifests
        .iter()
        .filter(|p| p.split('/').next().is_some_and(|top| PACKAGE_DIRS.contains(&top)))
        .map(|p| (*p).clone())
        .collect();
    let dirs: HashSet<&str> = conventional
        .iter()
        .map(|p| p.rsplit_once('/').map_or("", |(d, _)| d))
        .collect();
    (dirs.len() >= 2).then(|| {
        (
            "Several packages".to_owned(),
            conventional.into_iter().take(MAX_PACKAGES).collect(),
        )
    })
}

/// The tools and their package globs, from the root's workspace files: a repository can have several, like a pnpm
/// workspace next to a Cargo one.
fn workspace_patterns(root: &BTreeMap<String, String>) -> Option<(String, Vec<String>)> {
    let mut tools: Vec<&str> = Vec::new();
    let mut patterns: Vec<String> = Vec::new();
    let json = |name: &str| root.get(name).and_then(|t| serde_json::from_str::<Value>(t).ok());

    if let Some(yaml) = root.get("pnpm-workspace.yaml") {
        tools.push("pnpm");
        patterns.extend(yaml_list(yaml, "packages"));
    } else if let Some(package) = json("package.json")
        && let Some(list) = package["workspaces"]
            .as_array()
            .or_else(|| package["workspaces"]["packages"].as_array())
    {
        tools.push(if root.contains_key("lerna.json") {
            "Lerna"
        } else {
            "npm"
        });
        patterns.extend(strings(list));
    } else if let Some(lerna) = json("lerna.json") {
        tools.push("Lerna");
        patterns.extend(
            lerna["packages"]
                .as_array()
                .map_or_else(|| vec!["packages/*".to_owned()], |l| strings(l)),
        );
    }
    if let Some(cargo) = root.get("Cargo.toml").and_then(|t| t.parse::<toml::Table>().ok())
        && let Some(members) = cargo
            .get("workspace")
            .and_then(|w| w.get("members"))
            .and_then(|m| m.as_array())
    {
        tools.push("Cargo");
        patterns.extend(members.iter().filter_map(|m| m.as_str().map(str::to_owned)));
    }
    if let Some(work) = root.get("go.work") {
        tools.push("Go");
        patterns.extend(
            work.lines()
                .map(|l| {
                    l.trim()
                        .trim_start_matches("use")
                        .trim()
                        .trim_matches(['(', ')'])
                        .trim()
                })
                .filter(|l| l.starts_with("./"))
                .map(str::to_owned),
        );
    }
    (!tools.is_empty()).then(|| (format!("{} workspace", tools.join(" + ")), patterns))
}

/// The items of a top-level YAML list: `packages:` then `  - 'apps/*'` lines.
pub(crate) fn yaml_list(yaml: &str, key: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut inside = false;
    for line in yaml.lines() {
        let trimmed = line.trim();
        if !line.starts_with([' ', '\t', '-']) && !trimmed.is_empty() {
            inside = trimmed.trim_end_matches(':') == key && trimmed.ends_with(':');
            continue;
        }
        if inside && let Some(item) = trimmed.strip_prefix('-') {
            let item = item.split(" #").next().unwrap_or(item).trim().trim_matches(['\'', '"']);
            if !item.is_empty() {
                items.push(item.to_owned());
            }
        }
    }
    items
}

fn strings(list: &[Value]) -> Vec<String> {
    list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()
}

/// `*` is one folder, `**` any number of them.
pub(crate) fn glob(pattern: &str, path: &str) -> bool {
    fn matches(pattern: &[&str], path: &[&str]) -> bool {
        match (pattern.first(), path.first()) {
            (None, None) => true,
            (Some(&"**"), _) => matches(&pattern[1..], path) || (!path.is_empty() && matches(pattern, &path[1..])),
            (Some(p), Some(s)) => segment(p, s) && matches(&pattern[1..], &path[1..]),
            _ => false,
        }
    }
    fn segment(pattern: &str, text: &str) -> bool {
        match pattern.split_once('*') {
            None => pattern == text,
            Some((before, after)) => {
                text.len() >= before.len() + after.len() && text.starts_with(before) && text.ends_with(after)
            }
        }
    }
    let pattern: Vec<&str> = pattern.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    let path: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    matches(&pattern, &path)
}

/// The folders of the manifests read, each once.
fn package_dirs(contents: &BTreeMap<String, String>) -> Vec<String> {
    let mut dirs: Vec<String> = contents
        .keys()
        .map(|p| p.rsplit_once('/').map_or(String::new(), |(d, _)| d.to_owned()))
        .collect();
    dirs.dedup();
    dirs
}

/// The folder's manifest, the first of `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod` there.
fn manifest_in(files: &BTreeMap<String, String>, dir: &str) -> Option<Manifest> {
    MANIFESTS.iter().find_map(|file| {
        let path = if dir.is_empty() {
            (*file).to_owned()
        } else {
            format!("{dir}/{file}")
        };
        parse_manifest(file, files.get(&path)?, dir)
    })
}

fn parse_manifest(file: &str, text: &str, dir: &str) -> Option<Manifest> {
    let mut manifest = Manifest {
        path: dir.to_owned(),
        ecosystem: Ecosystem::Node,
        name: None,
        version: None,
        description: None,
        stack: vec![],
    };
    match file {
        "package.json" => {
            let json: Value = serde_json::from_str(text).ok()?;
            manifest.name = text_of(&json["name"]);
            manifest.version = text_of(&json["version"]);
            manifest.description = text_of(&json["description"]);
            let deps = ["dependencies", "devDependencies", "peerDependencies"]
                .iter()
                .filter_map(|k| json[*k].as_object())
                .flat_map(|o| o.keys().cloned())
                .collect::<Vec<_>>();
            manifest.stack = stack(&deps, NODE_STACK);
        }
        "Cargo.toml" => {
            let toml: toml::Table = text.parse().ok()?;
            manifest.ecosystem = Ecosystem::Rust;
            let package = toml.get("package");
            manifest.name = package
                .and_then(|p| p.get("name"))
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            manifest.version = package
                .and_then(|p| p.get("version"))
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            manifest.description = package
                .and_then(|p| p.get("description"))
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            let deps: Vec<String> = ["dependencies", "dev-dependencies", "build-dependencies"]
                .iter()
                .filter_map(|k| toml.get(*k).and_then(|d| d.as_table()))
                .flat_map(|t| t.keys().cloned())
                .collect();
            manifest.stack = stack(&deps, RUST_STACK);
            if package.is_none() && toml.contains_key("workspace") {
                return None;
            }
        }
        "pyproject.toml" => {
            let toml: toml::Table = text.parse().ok()?;
            manifest.ecosystem = Ecosystem::Python;
            let project = toml.get("project");
            let poetry = toml.get("tool").and_then(|t| t.get("poetry"));
            let field = |key: &str| {
                project
                    .and_then(|p| p.get(key))
                    .or_else(|| poetry.and_then(|p| p.get(key)))
                    .and_then(|v| v.as_str())
                    .map(str::to_owned)
            };
            manifest.name = field("name");
            manifest.version = field("version");
            manifest.description = field("description");
            let mut deps: Vec<String> = project
                .and_then(|p| p.get("dependencies"))
                .and_then(|d| d.as_array())
                .map(|l| {
                    l.iter()
                        .filter_map(|d| d.as_str())
                        .map(|d| {
                            d.split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_'))
                                .next()
                                .unwrap_or(d)
                                .to_lowercase()
                        })
                        .collect()
                })
                .unwrap_or_default();
            if let Some(table) = poetry.and_then(|p| p.get("dependencies")).and_then(|d| d.as_table()) {
                deps.extend(table.keys().map(|k| k.to_lowercase()));
            }
            manifest.stack = stack(&deps, PYTHON_STACK);
        }
        "go.mod" => {
            manifest.ecosystem = Ecosystem::Go;
            let module = text.lines().find_map(|l| l.trim().strip_prefix("module "))?.trim();
            manifest.name = Some(module.rsplit('/').next().unwrap_or(module).to_owned());
            let deps: Vec<String> = text
                .lines()
                .filter_map(|l| l.split_whitespace().next().map(str::to_owned))
                .collect();
            manifest.stack = stack(&deps, GO_STACK);
        }
        _ => return None,
    }
    Some(manifest)
}

/// A Cargo package can take its version from the workspace: `version.workspace = true`.
fn inherit_versions(manifest: &mut Manifest, root: &BTreeMap<String, String>) {
    if manifest.ecosystem != Ecosystem::Rust || manifest.version.is_some() {
        return;
    }
    manifest.version = root
        .get("Cargo.toml")
        .and_then(|t| t.parse::<toml::Table>().ok())
        .and_then(|t| {
            t.get("workspace")?
                .get("package")?
                .get("version")?
                .as_str()
                .map(str::to_owned)
        });
}

fn text_of(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

const NODE_STACK: &[(&str, &str)] = &[
    ("next", "Next.js"),
    ("@sveltejs/kit", "SvelteKit"),
    ("nuxt", "Nuxt"),
    ("astro", "Astro"),
    ("@remix-run/react", "Remix"),
    ("expo", "Expo"),
    ("react-native", "React Native"),
    ("@tauri-apps/api", "Tauri"),
    ("electron", "Electron"),
    ("@nestjs/core", "NestJS"),
    ("express", "Express"),
    ("fastify", "Fastify"),
    ("hono", "Hono"),
    ("gatsby", "Gatsby"),
    ("@docusaurus/core", "Docusaurus"),
    ("vitepress", "VitePress"),
    ("@builder.io/qwik", "Qwik"),
    ("@capacitor/core", "Capacitor"),
    ("@ionic/core", "Ionic"),
    ("koa", "Koa"),
    ("@adonisjs/core", "AdonisJS"),
    ("discord.js", "discord.js"),
    ("react", "React"),
    ("vue", "Vue"),
    ("svelte", "Svelte"),
    ("vite", "Vite"),
    ("@prisma/client", "Prisma"),
    ("drizzle-orm", "Drizzle"),
    ("tailwindcss", "Tailwind"),
    ("@angular/core", "Angular"),
    ("solid-js", "Solid"),
    ("preact", "Preact"),
    ("lit", "Lit"),
    ("@reduxjs/toolkit", "Redux"),
    ("redux", "Redux"),
    ("@tanstack/react-query", "TanStack Query"),
    ("react-router-dom", "React Router"),
    ("react-router", "React Router"),
    ("@mui/material", "MUI"),
    ("@chakra-ui/react", "Chakra UI"),
    ("vuetify", "Vuetify"),
    ("quasar", "Quasar"),
    ("pinia", "Pinia"),
    ("mobx", "MobX"),
    ("xstate", "XState"),
    ("framer-motion", "Framer Motion"),
    ("motion", "Framer Motion"),
    ("gsap", "GSAP"),
    ("@babylonjs/core", "Babylon.js"),
    ("socket.io", "Socket.IO"),
    ("@apollo/client", "Apollo"),
    ("@apollo/server", "Apollo"),
    ("pg", "PostgreSQL"),
    ("postgres", "PostgreSQL"),
    ("mysql2", "MySQL"),
    ("better-sqlite3", "SQLite"),
    ("ioredis", "Redis"),
    ("redis", "Redis"),
    ("sequelize", "Sequelize"),
    ("typeorm", "TypeORM"),
    ("knex", "Knex"),
    ("convex", "Convex"),
    ("pocketbase", "PocketBase"),
    ("appwrite", "Appwrite"),
    ("@sanity/client", "Sanity"),
    ("@strapi/strapi", "Strapi"),
    ("contentful", "Contentful"),
    ("stripe", "Stripe"),
    ("@stripe/stripe-js", "Stripe"),
    ("@clerk/nextjs", "Clerk"),
    ("@auth0/nextjs-auth0", "Auth0"),
    ("better-auth", "Better Auth"),
    ("passport", "Passport"),
    ("@anthropic-ai/sdk", "Anthropic"),
    ("langchain", "LangChain"),
    ("resend", "Resend"),
    ("algoliasearch", "Algolia"),
    ("meilisearch", "Meilisearch"),
    ("pusher", "Pusher"),
    ("livekit-client", "LiveKit"),
    ("@sentry/node", "Sentry"),
    ("@sentry/react", "Sentry"),
    ("@sentry/nextjs", "Sentry"),
    ("chart.js", "Chart.js"),
    ("leaflet", "Leaflet"),
    ("mapbox-gl", "Mapbox"),
    ("htmx.org", "htmx"),
    ("alpinejs", "Alpine.js"),
    ("jquery", "jQuery"),
    ("bootstrap", "Bootstrap"),
    ("styled-components", "styled-components"),
    ("sass", "Sass"),
    ("zod", "Zod"),
    ("axios", "Axios"),
    ("i18next", "i18next"),
    ("@trpc/server", "tRPC"),
    ("graphql", "GraphQL"),
    ("mongoose", "MongoDB"),
    ("@supabase/supabase-js", "Supabase"),
    ("firebase", "Firebase"),
    ("three", "Three.js"),
    ("typescript", "TypeScript"),
    ("vitest", "Vitest"),
    ("jest", "Jest"),
    ("@playwright/test", "Playwright"),
    ("storybook", "Storybook"),
    ("cypress", "Cypress"),
    ("puppeteer", "Puppeteer"),
    ("mocha", "Mocha"),
    ("@testing-library/react", "Testing Library"),
    ("turbo", "Turborepo"),
    ("nx", "Nx"),
    ("webpack", "Webpack"),
    ("esbuild", "esbuild"),
    ("rollup", "Rollup"),
    ("@biomejs/biome", "Biome"),
    ("eslint", "ESLint"),
    ("prettier", "Prettier"),
];
const RUST_STACK: &[(&str, &str)] = &[
    ("tauri", "Tauri"),
    ("axum", "Axum"),
    ("actix-web", "Actix"),
    ("leptos", "Leptos"),
    ("bevy", "Bevy"),
    ("sqlx", "SQLx"),
    ("tokio", "Tokio"),
    ("rocket", "Rocket"),
    ("yew", "Yew"),
    ("redis", "Redis"),
];
const PYTHON_STACK: &[(&str, &str)] = &[
    ("django", "Django"),
    ("fastapi", "FastAPI"),
    ("flask", "Flask"),
    ("streamlit", "Streamlit"),
    ("torch", "PyTorch"),
    ("pydantic", "Pydantic"),
    ("langchain", "LangChain"),
    ("anthropic", "Anthropic"),
    ("transformers", "Hugging Face"),
    ("tensorflow", "TensorFlow"),
    ("keras", "Keras"),
    ("gradio", "Gradio"),
    ("ray", "Ray"),
    ("mlflow", "MLflow"),
    ("scikit-learn", "scikit-learn"),
    ("opencv-python", "OpenCV"),
    ("pandas", "pandas"),
    ("polars", "Polars"),
    ("numpy", "NumPy"),
    ("dask", "Dask"),
    ("plotly", "Plotly"),
    ("jupyter", "Jupyter"),
    ("celery", "Celery"),
    ("apache-airflow", "Airflow"),
    ("prefect", "Prefect"),
    ("scrapy", "Scrapy"),
    ("aiohttp", "aiohttp"),
    ("sqlalchemy", "SQLAlchemy"),
    ("psycopg", "PostgreSQL"),
    ("psycopg2", "PostgreSQL"),
    ("redis", "Redis"),
    ("discord.py", "Discord"),
    ("python-telegram-bot", "Telegram"),
    ("pyside6", "Qt"),
    ("ollama", "Ollama"),
    ("pytest", "pytest"),
];
const GO_STACK: &[(&str, &str)] = &[
    ("github.com/gin-gonic/gin", "Gin"),
    ("github.com/labstack/echo/v4", "Echo"),
    ("github.com/gofiber/fiber/v2", "Fiber"),
];

/// The known frameworks among `deps`, in the table's order (the most telling first), four at most.
fn stack(deps: &[String], known: &[(&str, &str)]) -> Vec<String> {
    let deps: HashSet<&str> = deps.iter().map(String::as_str).collect();
    let mut out: Vec<String> = vec![];
    // Several packages name one thing (redux, @reduxjs/toolkit): it shows once.
    for (_, label) in known.iter().filter(|(dep, _)| deps.contains(dep)) {
        if !out.iter().any(|l| l == label) {
            out.push((*label).to_owned());
        }
    }
    out.truncate(6);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_this_repository_from_its_folder() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let (manifest, workspace) = tauri::async_runtime::block_on(read_folder(&root, "")).unwrap();
        assert!(manifest.is_some());
        let workspace = workspace.unwrap();
        assert!(
            workspace.packages.iter().any(|p| p.path == "apps/desktop"),
            "{workspace:?}"
        );
    }

    #[test]
    fn encodes_gitlab_paths() {
        assert_eq!(encode("group/sub/repo"), "group%2Fsub%2Frepo");
        assert_eq!(encode("a b.é"), "a%20b.%C3%A9");
    }

    fn files(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn matches_workspace_globs() {
        assert!(glob("apps/*", "apps/web"));
        assert!(!glob("apps/*", "apps/web/src"));
        assert!(glob("packages/**", "packages/ui/icons"));
        assert!(glob("crates/ava-*", "crates/ava-core"));
        assert!(!glob("crates/ava-*", "crates/other"));
    }

    #[test]
    fn finds_pnpm_workspace_packages() {
        let root = BTreeMap::from([(
            "pnpm-workspace.yaml".to_owned(),
            "packages:\n  - 'apps/*'\n  - \"packages/*\" # shared\n  - '!packages/legacy'\ncatalog:\n  - nope\n"
                .to_owned(),
        )]);
        let tree = files(&[
            "package.json",
            "apps/web/package.json",
            "apps/desktop/package.json",
            "apps/desktop/src-tauri/Cargo.toml",
            "packages/ui/package.json",
            "packages/legacy/package.json",
            "node_modules/x/package.json",
            "docs/package.json",
        ]);
        let (tool, manifests) = plan_packages(&tree, &root).unwrap();
        assert_eq!(tool, "pnpm workspace");
        assert_eq!(
            manifests,
            [
                "apps/web/package.json",
                "apps/desktop/package.json",
                "packages/ui/package.json"
            ]
        );
    }

    #[test]
    fn finds_cargo_workspace_members() {
        let root = BTreeMap::from([(
            "Cargo.toml".to_owned(),
            "[workspace]\nmembers = [\"crates/*\"]\n[workspace.package]\nversion = \"0.4.0\"\n".to_owned(),
        )]);
        let tree = files(&["Cargo.toml", "crates/core/Cargo.toml", "crates/cli/Cargo.toml"]);
        let (tool, manifests) = plan_packages(&tree, &root).unwrap();
        assert_eq!((tool.as_str(), manifests.len()), ("Cargo workspace", 2));

        let both = BTreeMap::from([
            (
                "pnpm-workspace.yaml".to_owned(),
                "packages:\n  - packages/*\n".to_owned(),
            ),
            (
                "Cargo.toml".to_owned(),
                "[workspace]\nmembers = [\"crates/*\"]\n".to_owned(),
            ),
        ]);
        let tree = files(&["packages/ui/package.json", "crates/core/Cargo.toml"]);
        let (tool, manifests) = plan_packages(&tree, &both).unwrap();
        assert_eq!((tool.as_str(), manifests.len()), ("pnpm + Cargo workspace", 2));

        let mut m = parse_manifest(
            "Cargo.toml",
            "[package]\nname = \"core\"\nversion.workspace = true\n[dependencies]\naxum = \"0.7\"\ntokio = \"1\"\n",
            "crates/core",
        )
        .unwrap();
        inherit_versions(&mut m, &root);
        assert_eq!(m.version.as_deref(), Some("0.4.0"));
        assert_eq!(m.stack, ["Axum", "Tokio"]);
        assert!(parse_manifest("Cargo.toml", "[workspace]\nmembers = []\n", "").is_none());
    }

    #[test]
    fn spots_undeclared_monorepos_and_single_packages() {
        let none = BTreeMap::new();
        let tree = files(&["backend/pyproject.toml", "frontend/package.json", "README.md"]);
        assert_eq!(plan_packages(&tree, &none).unwrap().0, "Several packages");
        assert!(plan_packages(&files(&["package.json", "src/index.ts"]), &none).is_none());
    }

    #[test]
    fn reads_manifests() {
        let node = parse_manifest(
            "package.json",
            r#"{"name":"@acme/web","version":"1.2.0","description":"Storefront","dependencies":{"next":"15","react":"19"}}"#,
            "apps/web",
        )
        .unwrap();
        assert_eq!(
            (node.name.as_deref(), node.version.as_deref()),
            (Some("@acme/web"), Some("1.2.0"))
        );
        assert_eq!(node.stack, ["Next.js", "React"]);
        assert_eq!(service_name(&node), "web");

        let py = parse_manifest(
            "pyproject.toml",
            "[project]\nname = \"api\"\nversion = \"0.3.1\"\ndependencies = [\"fastapi>=0.110\", \"pydantic\"]\n",
            "services/api",
        )
        .unwrap();
        assert_eq!(py.stack, ["FastAPI", "Pydantic"]);

        let go = parse_manifest("go.mod", "module github.com/acme/worker\n\ngo 1.22\n", "worker").unwrap();
        assert_eq!(go.name.as_deref(), Some("worker"));
    }

    /// A real repository: `cargo test -- --ignored`, with the GitHub CLI signed in.
    #[test]
    #[ignore = "network and GitHub CLI"]
    fn reads_a_real_monorepo() {
        let repo = crate::repo::parse("https://github.com/tauri-apps/tauri").unwrap();
        let (root, workspace) = tauri::async_runtime::block_on(read_repo(&repo, "")).unwrap();
        println!("{root:#?}\n{workspace:#?}");
        assert!(workspace.is_some_and(|w| w.packages.len() > 3));
    }
}
