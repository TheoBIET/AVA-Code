//! A project's repositories on this Mac: its services' clones (found under the project's folder by their remote, or
//! cloned there), the one the one-repo views follow, the GitHub organization it follows, and turning a project of one
//! repository into one of several, whose folder is a parent of their clones.

use crate::wsl::Command;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::projects::{find, now, slug};
use crate::store::{OrgLink, Project, Service, Store};

type Result<T> = std::result::Result<T, String>;

/// A repository of the project on this Mac: its folder, or one of its services' clones.
#[derive(Debug, Clone, PartialEq)]
pub struct RepoRoot {
    /// The service it is the clone of; `None` for a project folder no service names.
    pub service_id: Option<String>,
    pub name: String,
    pub path: PathBuf,
}

/// A git repository's top folder (`.git` is a folder, or a file in a worktree).
pub fn is_repo(dir: &Path) -> bool {
    dir.join(".git").exists()
}

fn top_level(services: &[Service]) -> impl Iterator<Item = &Service> {
    services.iter().filter(|s| s.parent_id.is_none())
}

/// The project's repositories: its folder when it is one, then its services' clones, each once.
pub fn roots(path: Option<&str>, services: &[Service]) -> Vec<RepoRoot> {
    let mut out: Vec<RepoRoot> = Vec::new();
    if let Some(path) = path.map(PathBuf::from).filter(|p| is_repo(p)) {
        let own = top_level(services).find(|s| s.folder.as_deref().map(Path::new) == Some(path.as_path()));
        out.push(RepoRoot {
            service_id: own.map(|s| s.id.clone()),
            name: own.map_or_else(|| name_of(&path), |s| s.name.clone()),
            path,
        });
    }
    for service in top_level(services) {
        let Some(folder) = service.folder.as_deref().map(PathBuf::from) else {
            continue;
        };
        if is_repo(&folder) && !out.iter().any(|r| r.path == folder) {
            out.push(RepoRoot {
                service_id: Some(service.id.clone()),
                name: service.name.clone(),
                path: folder,
            });
        }
    }
    out
}

/// The repository the one-repo views follow: the focused service's clone, else the first repository.
fn focused<'a>(roots: &'a [RepoRoot], repo_focus: Option<&str>) -> Option<&'a RepoRoot> {
    repo_focus
        .and_then(|id| roots.iter().find(|r| r.service_id.as_deref() == Some(id)))
        .or(roots.first())
}

/// Where git runs for Source control, the branch and commits.
pub struct Focus {
    pub root: PathBuf,
    /// The repository's folder below the explorer's root, `web/` say, put before the paths git gives; empty when the
    /// explorer shows the repository itself.
    pub prefix: String,
    /// Its name, when the project has several repositories and no session is open.
    pub name: Option<String>,
}

/// A session's worktree when one is open; else the focused repository; else the project's folder (as before).
pub(crate) fn focus(store: &Store, project_id: &str) -> Result<Focus> {
    let files = crate::files::root(store, project_id)?;
    let project = store.read(|d| {
        d.projects.iter().find(|p| p.id == project_id).map(|p| {
            (
                p.path.clone(),
                p.workspace.clone(),
                p.repo_focus.clone(),
                p.services.clone(),
            )
        })
    });
    let (path, workspace, repo_focus, services) = project.ok_or_else(crate::projects::not_found)?;
    // A multi-repo session: its member in focus, below the group's folder.
    let member = store.read(|d| {
        let p = d.projects.iter().find(|p| p.id == project_id)?;
        let group = p.session_groups.iter().find(|g| Path::new(&g.path) == files)?;
        let member = crate::session_groups::focus_member(p, group)?;
        Some((PathBuf::from(&member.path), member.name.clone()))
    });
    if let Some((root, name)) = member {
        let prefix = root
            .strip_prefix(&files)
            .map(|rel| format!("{}/", rel.to_string_lossy().replace('\\', "/")))
            .unwrap_or_default();
        return Ok(Focus {
            root,
            prefix,
            name: Some(name),
        });
    }
    if workspace.is_some_and(|w| Path::new(&w) == files) {
        return Ok(Focus {
            root: files,
            prefix: String::new(),
            name: None,
        });
    }
    let roots = roots(path.as_deref(), &services);
    let Some(focused) = focused(&roots, repo_focus.as_deref()) else {
        return Ok(Focus {
            root: files,
            prefix: String::new(),
            name: None,
        });
    };
    let prefix = focused
        .path
        .strip_prefix(&files)
        .ok()
        .map(|rel| {
            let rel = rel.to_string_lossy().replace('\\', "/");
            if rel.is_empty() { rel } else { format!("{rel}/") }
        })
        .unwrap_or_default();
    Ok(Focus {
        root: focused.path.clone(),
        prefix,
        name: (roots.len() > 1).then(|| focused.name.clone()),
    })
}

/// The project's main copy, whatever session is open: the focused repository, else the project's folder.
pub(crate) fn main_root(store: &Store, project_id: &str) -> Result<PathBuf> {
    let (path, repo_focus, services) = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| (p.path.clone(), p.repo_focus.clone(), p.services.clone()))
        })
        .ok_or_else(crate::projects::not_found)?;
    let roots = roots(path.as_deref(), &services);
    if let Some(focused) = focused(&roots, repo_focus.as_deref()) {
        return Ok(focused.path.clone());
    }
    let root = PathBuf::from(path.ok_or("Choose the project's folder first.")?);
    if root.is_dir() {
        Ok(root)
    } else {
        Err(format!("{} does not exist anymore.", root.display()))
    }
}

/// How deep below a project's folder its clones are looked for (`products/shop/web/api` is 4), and how many folders
/// are read and clones kept at most: a folder of a whole company's repositories stays quick to open.
const DEPTH: usize = 4;
const MAX_FOLDERS: usize = 5000;
const MAX_CLONES: usize = 300;

/// Folders no clone of the project lives in: dependencies and build output (hidden folders are skipped as well).
const SKIPPED: [&str; 12] = [
    "node_modules",
    "bower_components",
    "vendor",
    "target",
    "dist",
    "build",
    "out",
    "Pods",
    "DerivedData",
    "__pycache__",
    "venv",
    "coverage",
];

/// A clone found below a project's folder.
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub path: PathBuf,
    pub remotes: Vec<String>,
    /// Its name in the folder's `.code-workspace`, when the file names it.
    pub name: Option<String>,
}

/// A clone of its own: `.git` is a folder. A `.git` file is a worktree's or a submodule's, which belong to another.
fn is_clone(dir: &Path) -> bool {
    dir.join(".git").is_dir()
}

fn found(path: PathBuf, name: Option<String>) -> Found {
    Found {
        remotes: crate::folders::remotes_of(&path),
        path,
        name,
    }
}

/// The clones below `base`, at any layout up to [`DEPTH`] folders down, sorted by path, then those its
/// `.code-workspace` lists elsewhere; `base` alone when it is a repository itself. A clone is not looked into.
pub fn find_clones(base: &Path) -> Vec<Found> {
    if is_repo(base) {
        return vec![found(base.to_path_buf(), None)];
    }
    let mut out: Vec<Found> = Vec::new();
    let mut queue = std::collections::VecDeque::from([(base.to_path_buf(), 0usize)]);
    let mut read = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        read += 1;
        if read > MAX_FOLDERS || out.len() >= MAX_CLONES {
            break;
        }
        for sub in crate::folders::subfolders(&dir) {
            if SKIPPED.contains(&name_of(&sub).as_str()) {
                continue;
            }
            if is_clone(&sub) {
                out.push(found(sub, None));
            } else if !sub.join(".git").exists() && depth + 1 < DEPTH {
                queue.push_back((sub, depth + 1));
            }
        }
    }
    out.truncate(MAX_CLONES);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    for (path, name) in workspace_folders(base) {
        if let Some(f) = out.iter_mut().find(|f| f.path == path) {
            f.name = name;
        } else if path != base && is_clone(&path) && out.len() < MAX_CLONES {
            out.push(found(path, name));
        }
    }
    out
}

/// The folders the `.code-workspace` files right in `base` list, made absolute, with the names they give them.
fn workspace_folders(base: &Path) -> Vec<(PathBuf, Option<String>)> {
    let Ok(entries) = std::fs::read_dir(base) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "code-workspace"))
        .collect();
    files.sort();
    let mut out = Vec::new();
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&crate::user_settings::strip_jsonc(&text)) else {
            continue;
        };
        let folders = value
            .get("folders")
            .and_then(|f| f.as_array())
            .cloned()
            .unwrap_or_default();
        for folder in folders {
            let Some(path) = folder.get("path").and_then(|p| p.as_str()) else {
                continue;
            };
            let name = folder
                .get("name")
                .and_then(|n| n.as_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(str::to_owned);
            out.push((normalize(&base.join(path)), name));
        }
    }
    out
}

/// `a/./b/../c` reads `a/c`, without touching the disk (the folder may be gone).
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `products/shop/web` for a clone below the project's folder; `None` for the folder itself or one outside it.
fn place_of(base: &Path, dir: &Path) -> Option<String> {
    let rel = dir.strip_prefix(base).ok()?.to_string_lossy().replace('\\', "/");
    (!rel.is_empty()).then_some(rel)
}

/// A place that stays inside the project's folder: relative, plain folder names only.
fn safe_place(place: &str) -> Option<&Path> {
    let path = Path::new(place);
    (!place.is_empty() && path.components().all(|c| matches!(c, std::path::Component::Normal(_)))).then_some(path)
}

/// Two URLs of the same remote, give or take a trailing `/`, `.git` or the credentials of an `https` one.
fn same_remote(a: &str, b: &str) -> bool {
    let trim = |u: &str| {
        without_credentials(u.trim())
            .trim_end_matches('/')
            .trim_end_matches(".git")
            .to_owned()
    };
    trim(a) == trim(b)
}

/// An `http(s)` URL without the user and token some clones carry (`https://oauth2:<token>@gitlab.com/...`): `ava.json`
/// holds no token, and git asks its credential helper when it clones. Other URLs as they are (`git@host:...` names
/// no secret).
fn without_credentials(url: &str) -> String {
    let Some((scheme, rest)) = url.split_once("://").filter(|(s, _)| matches!(*s, "http" | "https")) else {
        return url.to_owned();
    };
    let (authority, path) = rest.split_once('/').map_or((rest, None), |(a, p)| (a, Some(p)));
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    match path {
        Some(path) => format!("{scheme}://{host}/{path}"),
        None => format!("{scheme}://{host}"),
    }
}

/// The URL the clone fetches from: its `origin`, else its first remote, without credentials.
pub fn fetch_url(dir: &Path) -> Option<String> {
    let config = std::fs::read_to_string(dir.join(".git/config")).ok()?;
    let url =
        crate::folders::origin_url(&config).or_else(|| crate::folders::remote_urls(&config).into_iter().next())?;
    Some(without_credentials(&url))
}

/// Finds the clones of the project's services below its folder (see [`find_clones`]): at their place first, else by
/// their remote. A clone gone from disk is forgotten; a clone below a parent folder gets its place. `true` when
/// anything changed.
pub fn locate(project: &mut Project) -> bool {
    let Some(base) = project.path.as_deref().map(PathBuf::from).filter(|p| p.is_dir()) else {
        return false;
    };
    let candidates = find_clones(&base);
    let mut changed = false;
    // Clones below a folder that is not a repository: it is the parent of the project's repositories.
    if !is_repo(&base) && candidates.iter().any(|c| c.path != base) && !project.parent_folder {
        project.parent_folder = true;
        changed = true;
    }
    let parent = !is_repo(&base);
    for service in project.services.iter_mut().filter(|s| s.parent_id.is_none()) {
        if service.folder.as_deref().is_some_and(|f| !Path::new(f).is_dir()) {
            service.folder = None;
            changed = true;
        }
        if service.folder.is_none() {
            let fits = |c: &Found| {
                let by_repo = service
                    .repo
                    .as_ref()
                    .is_some_and(|repo| c.remotes.iter().any(|r| crate::folders::same_repo(r, repo)));
                let by_remote = service
                    .remote
                    .as_deref()
                    .is_some_and(|remote| c.remotes.iter().any(|r| same_remote(r, remote)));
                (by_repo, by_remote)
            };
            let at_place = service.place.as_deref().and_then(safe_place).and_then(|place| {
                let dir = base.join(place);
                candidates.iter().find(|c| {
                    let (by_repo, by_remote) = fits(c);
                    c.path == dir && (by_repo || by_remote || (service.repo.is_none() && service.remote.is_none()))
                })
            });
            let found = at_place.or_else(|| {
                candidates.iter().find(|c| {
                    let (by_repo, by_remote) = fits(c);
                    by_repo || by_remote
                })
            });
            if let Some(c) = found {
                service.folder = Some(c.path.to_string_lossy().into_owned());
                changed = true;
            }
        }
        if parent
            && let Some(place) = service.folder.as_deref().and_then(|f| place_of(&base, Path::new(f)))
            && service.place.as_deref() != Some(place.as_str())
        {
            service.place = Some(place);
            changed = true;
        }
    }
    changed
}

/// Makes a service of every clone below the project's folder that no service has yet, from its remote on any host (a
/// clone without a remote, or with a remote AVA does not read, is a service too), at its place. The project's folder
/// becomes the parent of its repositories when there is any. The names of the services added.
pub fn adopt_clones(project: &mut Project) -> Vec<String> {
    let Some(base) = project
        .path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir() && !is_repo(p))
    else {
        return Vec::new();
    };
    locate(project);
    let new: Vec<Found> = find_clones(&base)
        .into_iter()
        .filter(|clone| {
            !project
                .services
                .iter()
                .any(|s| s.parent_id.is_none() && s.folder.as_deref().map(Path::new) == Some(clone.path.as_path()))
        })
        .collect();
    let names = clone_names(&base, &new);
    let mut added = Vec::new();
    for (clone, name) in new.into_iter().zip(names) {
        let remote = fetch_url(&clone.path);
        project.services.push(Service {
            extra: Default::default(),
            id: uuid::Uuid::new_v4().to_string(),
            name: name.clone(),
            repo: remote.as_deref().and_then(|r| crate::repo::parse(r).ok()),
            created_at: now(),
            parent_id: None,
            path: None,
            manifest: None,
            workspace: None,
            inspected_at: None,
            icon: None,
            folder: Some(clone.path.to_string_lossy().into_owned()),
            place: place_of(&base, &clone.path),
            remote,
            properties: Default::default(),
        });
        added.push(name);
    }
    if !added.is_empty() {
        project.parent_folder = true;
    }
    added
}

/// The services' names for these clones: the `.code-workspace`'s, else the folder's; two clones of the same folder
/// name (`shop/api`, `billing/api`) take their group's name before it.
fn clone_names(base: &Path, clones: &[Found]) -> Vec<String> {
    let plain: Vec<String> = clones.iter().map(|c| name_of(&c.path)).collect();
    clones
        .iter()
        .zip(&plain)
        .map(|(clone, name)| {
            if let Some(given) = &clone.name {
                return given.clone();
            }
            let twins = plain.iter().filter(|n| *n == name).count() > 1;
            let group = clone
                .path
                .parent()
                .filter(|p| *p != base)
                .map(name_of)
                .filter(|g| !g.is_empty());
            match group {
                Some(group) if twins => format!("{group}/{name}"),
                _ => name.clone(),
            }
        })
        .collect()
}

/// Looks again for the services' clones on this Mac.
#[tauri::command]
pub fn locate_service_folders(store: State<'_, Store>, project_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        locate(project);
        Ok(project.clone())
    })
}

/// Follows a GitHub organization or account, or a GitLab group (`provider` `gitlab`, on `host`); `None` stops following
/// it (the services stay).
#[tauri::command]
pub fn link_project_org(
    store: State<'_, Store>,
    project_id: String,
    login: Option<String>,
    provider: Option<String>,
    host: Option<String>,
) -> Result<Project> {
    let login = login
        .map(|l| l.trim().trim_matches('/').to_owned())
        .filter(|l| !l.is_empty());
    let gitlab = provider.as_deref() == Some("gitlab");
    let host = if gitlab {
        Some(crate::gitlab::clean_host(
            host.as_deref().unwrap_or(crate::gitlab::DEFAULT_HOST),
        )?)
    } else {
        None
    };
    if let Some(login) = &login
        && !valid_org(login, gitlab)
    {
        return Err(if gitlab {
            "This is not a GitLab group.".into()
        } else {
            "This is not a GitHub account name.".into()
        });
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        let same = project
            .org
            .as_ref()
            .zip(login.as_ref())
            .is_some_and(|(o, l)| o.login.eq_ignore_ascii_case(l) && o.host == host);
        if !same {
            project.org = login.map(|login| OrgLink {
                provider: if gitlab { "gitlab" } else { "github" }.into(),
                host,
                login,
                linked_at: now(),
                dismissed: Vec::new(),
            });
        }
        Ok(project.clone())
    })
}

/// A GitHub login (letters, digits, dashes), or a GitLab group's full path (`acme/platform`, with `_` and `.` too).
fn valid_org(login: &str, gitlab: bool) -> bool {
    if gitlab {
        login
            .split('/')
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)))
    } else {
        login.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    }
}

/// Repositories of the followed organization not to suggest again (`owner/name`).
#[tauri::command]
pub fn dismiss_org_repos(store: State<'_, Store>, project_id: String, names: Vec<String>) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        let org = project.org.as_mut().ok_or("This project follows no organization.")?;
        for name in names {
            if !org.dismissed.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
                org.dismissed.push(name);
            }
        }
        Ok(project.clone())
    })
}

/// The repository the one-repo views follow; `None` goes back to the first.
#[tauri::command]
pub fn set_repo_focus(store: State<'_, Store>, project_id: String, service_id: Option<String>) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        if let Some(id) = &service_id
            && !project.services.iter().any(|s| &s.id == id)
        {
            return Err("This service is not in the project anymore.".into());
        }
        // In a multi-repo session, the member the views follow.
        if let Some(workspace) = project.workspace.clone()
            && let Some(group) = project.session_groups.iter_mut().find(|g| g.path == workspace)
        {
            group.focus = service_id;
            return Ok(project.clone());
        }
        project.repo_focus = service_id;
        Ok(project.clone())
    })
}

/// Clones the service's repository into the project's folder, at its place when it has one (`products/shop/web`),
/// else right in it under the repository's name: `gh repo clone` for GitHub, `git clone` of its remote otherwise. Takes
/// the folder already there when it is that repository.
#[tauri::command]
pub async fn clone_service(store: State<'_, Store>, project_id: String, service_id: String) -> Result<Project> {
    let (base, service) = store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == project_id);
        let service = project.and_then(|p| p.services.iter().find(|s| s.id == service_id));
        (project.and_then(|p| p.path.clone()), service.cloned())
    });
    let base = PathBuf::from(base.ok_or("Choose the project's folder first.")?);
    let service = service.ok_or_else(crate::projects::not_found)?;
    if is_repo(&base) {
        return Err("The project's folder is a repository itself: use a parent folder first.".into());
    }
    let target = clone_target(&base, &service).ok_or("This service has no repository to clone.")?;
    let (repo, remote) = (service.repo, service.remote);
    let folder = crate::github::blocking(move || clone_into(target, repo.as_ref(), remote.as_deref())).await?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(crate::projects::not_found)?;
        service.place = place_of(&base, &folder).or(service.place.take());
        service.folder = Some(folder.to_string_lossy().into_owned());
        Ok(project.clone())
    })
}

/// Clones the repository at `target`, its parent folders made, or takes `target` when it is that repository already.
fn clone_into(target: PathBuf, repo: Option<&crate::repo::Repo>, remote: Option<&str>) -> Result<PathBuf> {
    if target.exists() {
        let same = crate::folders::remotes_of(&target).iter().any(|r| {
            repo.is_some_and(|repo| crate::folders::same_repo(r, repo))
                || remote.is_some_and(|remote| same_remote(r, remote))
        });
        return if same {
            Ok(target)
        } else {
            Err(format!("{} exists already and is another folder.", target.display()))
        };
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let gh = repo
        .filter(|r| r.provider == crate::repo::Provider::Github)
        .and_then(|_| crate::github::gh_path());
    // A GitLab repository through the GitLab CLI when it is signed in to the host: a private one clones with its
    // login, as GitHub's do with gh's.
    let glab = repo
        .filter(|r| r.provider == crate::repo::Provider::Gitlab && gh.is_none())
        .filter(|r| crate::gitlab::token(&r.host).is_some())
        .and_then(|_| crate::gitlab::glab_path());
    let mut command = match (gh, glab, repo) {
        (Some(gh), _, Some(repo)) => {
            let mut c = Command::new(gh);
            c.args(["repo", "clone", &repo.path]).arg(&target);
            c
        }
        (None, Some(glab), Some(repo)) => {
            let mut c = Command::new(glab);
            // By its path on the host, so that glab clones it with the protocol it was set up with (SSH, or HTTPS
            // through its credential helper); a full URL would go to git as is, without glab's login.
            c.args(["repo", "clone", &repo.path])
                .arg(&target)
                .env("GITLAB_HOST", &repo.host);
            c
        }
        _ => {
            let url = remote.map(str::to_owned).or_else(|| repo.map(|r| r.url.clone()));
            let url = url.ok_or("This service has no repository to clone.")?;
            let git = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
            let mut c = Command::new(git);
            // `--`: a URL is never taken for an option.
            c.args(["clone", "--quiet", "--", &url]).arg(&target);
            c
        }
    };
    let output = command
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("Could not run the clone: {e}"))?;
    if output.status.success() {
        Ok(target)
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

/// Where a missing clone goes: its place below the project's folder, else a folder named after its repository there.
/// `None` when it has no repository to clone.
fn clone_target(base: &Path, service: &crate::store::Service) -> Option<PathBuf> {
    let url = service
        .remote
        .as_deref()
        .or(service.repo.as_ref().map(|r| r.path.as_str()))?;
    if let Some(place) = service.place.as_deref().and_then(safe_place) {
        return Some(base.join(place));
    }
    let name = url.trim_end_matches('/').rsplit(['/', ':']).next().unwrap_or(url);
    let name = name.strip_suffix(".git").unwrap_or(name);
    (!name.is_empty() && name != "." && name != "..").then(|| base.join(name))
}

/// What using a parent folder would change: nothing moves on disk.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPlan {
    pub current: Option<String>,
    pub proposed: String,
    /// The proposed folder does not exist yet: it is made.
    pub create: bool,
    pub repos: Vec<PlannedRepo>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedRepo {
    pub service_id: String,
    pub name: String,
    /// Its clone, which stays where it is; `None` when it is not on this Mac yet.
    pub folder: Option<String>,
    /// The clone is inside the proposed folder: agents and the explorer see it.
    pub inside: bool,
}

/// The parent folder proposed for a project of several repositories, and what becomes of each clone.
#[tauri::command]
pub fn folder_plan(store: State<'_, Store>, project_id: String) -> Result<FolderPlan> {
    let project = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).cloned())
        .ok_or_else(crate::projects::not_found)?;
    let home = crate::agents::home();
    let roots = crate::folders::ROOTS.map(|r| home.join(r));
    // Named after the organization, else the owner of its repositories (`halden` of `halden/store-web`), else itself.
    let owner = top_level(&project.services)
        .find_map(|s| s.repo.as_ref())
        .and_then(|r| r.path.split('/').next().map(slug));
    let name = project
        .org
        .as_ref()
        .map(|o| slug(&o.login))
        .or(owner)
        .unwrap_or_else(|| slug(&project.name));
    let current = project.path.as_deref().map(PathBuf::from);
    let proposed = match &current {
        Some(current) if is_repo(current) => propose(current, &home, &roots, &name),
        Some(current) => current.clone(),
        None => free(&crate::folders::default_root(), &name),
    };
    let current_is_repo = current.as_deref().is_some_and(is_repo);
    let repos = top_level(&project.services)
        .filter(|s| s.repo.is_some())
        .map(|s| {
            let folder = s.folder.clone().or_else(|| {
                let repo = s.repo.as_ref()?;
                let current = current.as_ref().filter(|_| current_is_repo)?;
                let same = crate::folders::remotes_of(current)
                    .iter()
                    .any(|r| crate::folders::same_repo(r, repo));
                same.then(|| current.to_string_lossy().into_owned())
            });
            PlannedRepo {
                service_id: s.id.clone(),
                name: s.name.clone(),
                inside: folder.as_deref().is_some_and(|f| Path::new(f).starts_with(&proposed)),
                folder,
            }
        })
        .collect();
    Ok(FolderPlan {
        current: project.path.clone(),
        create: !proposed.exists(),
        proposed: proposed.to_string_lossy().into_owned(),
        repos,
    })
}

/// The repository's parent, unless it is a developer folder or home: then a new folder in it, named `name`.
fn propose(current: &Path, home: &Path, roots: &[PathBuf], name: &str) -> PathBuf {
    let parent = current.parent().unwrap_or(home);
    if parent == home || roots.iter().any(|r| r == parent) {
        free(parent, name)
    } else {
        parent.to_path_buf()
    }
}

/// `dir/name`, `-2`, `-3`… the first that does not exist.
fn free(dir: &Path, name: &str) -> PathBuf {
    let name = if name.is_empty() { "project" } else { name };
    (1..1000)
        .map(|i| {
            if i == 1 {
                dir.join(name)
            } else {
                dir.join(format!("{name}-{i}"))
            }
        })
        .find(|p| !p.exists())
        .unwrap_or_else(|| dir.join(name))
}

/// Makes `path` the project's folder, created when missing. The repository it was stays its service's clone; nothing
/// moves on disk. The explorer goes back to the project's folder.
#[tauri::command]
pub fn set_project_folder(store: State<'_, Store>, project_id: String, path: String) -> Result<Project> {
    let path = PathBuf::from(path.trim());
    if !path.is_absolute() {
        return Err("Choose a full path for the project's folder.".into());
    }
    std::fs::create_dir_all(&path).map_err(|e| format!("Could not create {}: {e}", path.display()))?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        if let Some(old) = project.path.clone().filter(|p| is_repo(Path::new(p))) {
            let remotes = crate::folders::remotes_of(Path::new(&old));
            let own = project.services.iter_mut().filter(|s| s.parent_id.is_none()).find(|s| {
                s.folder.is_none()
                    && s.repo
                        .as_ref()
                        .is_some_and(|r| remotes.iter().any(|u| crate::folders::same_repo(u, r)))
            });
            if let Some(service) = own {
                service.folder = Some(old);
            }
        }
        project.path = Some(path.to_string_lossy().into_owned());
        project.workspace = None;
        project.parent_folder = true;
        locate(project);
        Ok(project.clone())
    })
}

/// The system's folder picker, from `start`; `None` when cancelled.
#[tauri::command]
pub async fn pick_folder(start: Option<String>) -> Result<Option<String>> {
    let start = start
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(crate::folders::default_root);
    crate::github::blocking(move || Ok(crate::folders::choose_folder(&start))).await
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::repo::{Provider, Repo};

    pub(crate) fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?} failed in {}", dir.display());
    }

    #[test]
    fn follows_github_accounts_and_gitlab_groups() {
        assert!(valid_org("halden-labs", false));
        assert!(!valid_org("halden/store", false));
        assert!(valid_org("halden/store", true));
        assert!(valid_org("halden.dev/my_group", true));
        assert!(!valid_org("halden//store", true));
        assert!(!valid_org("a b", true));
        // A link saved before GitLab groups has no host, and saves none.
        let saved: OrgLink = serde_json::from_str(r#"{"provider":"github","login":"halden"}"#).unwrap();
        assert_eq!(saved.host, None);
        assert!(!serde_json::to_string(&saved).unwrap().contains("host"));
    }

    /// A repository with one empty commit, pushing to `github.com/<remote>`.
    pub(crate) fn repo_at(dir: &Path, remote: &str) {
        std::fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "--quiet", "-b", "main"]);
        git(
            dir,
            &["remote", "add", "origin", &format!("git@github.com:{remote}.git")],
        );
        git(
            dir,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "--allow-empty",
                "-qm",
                "first",
            ],
        );
    }

    pub(crate) fn service(id: &str, path: &str) -> Service {
        Service {
            properties: Default::default(),
            extra: Default::default(),
            id: id.into(),
            name: path.rsplit('/').next().unwrap().into(),
            repo: Some(Repo {
                provider: Provider::Github,
                url: format!("https://github.com/{path}"),
                host: "github.com".into(),
                path: path.into(),
            }),
            created_at: 0,
            parent_id: None,
            path: None,
            manifest: None,
            workspace: None,
            inspected_at: None,
            icon: None,
            folder: None,
            place: None,
            remote: None,
        }
    }

    pub(crate) fn project(path: &Path, services: Vec<Service>) -> Project {
        let mut p: Project = serde_json::from_str(r#"{"id":"p","name":"Tidewater","createdAt":1}"#).unwrap();
        p.path = Some(path.to_string_lossy().into_owned());
        p.services = services;
        p
    }

    #[test]
    fn finds_the_clones_under_a_parent_folder() {
        let dir = std::env::temp_dir().join(format!("ava-repos-{}", uuid::Uuid::new_v4()));
        repo_at(&dir.join("tidewater-app"), "halden/tidewater-app");
        // One level deeper, inside a folder that is not a repository.
        repo_at(&dir.join("backend").join("bookings"), "Halden/Bookings-API");
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        let mut p = project(
            &dir,
            vec![
                service("app", "halden/tidewater-app"),
                service("api", "halden/bookings-api"),
                service("push", "halden/tidewater-push"),
            ],
        );
        assert!(locate(&mut p));
        assert!(p.parent_folder);
        let folder = |i: usize| p.services[i].folder.clone();
        assert_eq!(
            folder(0),
            Some(dir.join("tidewater-app").to_string_lossy().into_owned())
        );
        assert_eq!(
            folder(1),
            Some(dir.join("backend/bookings").to_string_lossy().into_owned())
        );
        assert_eq!(folder(2), None);
        assert!(!locate(&mut p), "nothing new the second time");
        let roots = roots(p.path.as_deref(), &p.services);
        assert_eq!(
            roots.iter().map(|r| r.service_id.as_deref()).collect::<Vec<_>>(),
            [Some("app"), Some("api")]
        );
        assert_eq!(focused(&roots, Some("api")).unwrap().name, "bookings-api");
        assert_eq!(focused(&roots, Some("push")).unwrap().name, "tidewater-app");
        // A clone deleted from disk is forgotten.
        std::fs::remove_dir_all(dir.join("tidewater-app")).unwrap();
        assert!(locate(&mut p));
        assert_eq!(p.services[0].folder, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_one_repo_project_is_its_own_root() {
        let dir = std::env::temp_dir().join(format!("ava-repos-{}", uuid::Uuid::new_v4()));
        repo_at(&dir, "halden/store-web");
        let mut p = project(
            &dir,
            vec![
                service("web", "halden/store-web"),
                service("api", "halden/payments-api"),
            ],
        );
        locate(&mut p);
        assert!(!p.parent_folder);
        assert_eq!(p.services[0].folder.as_deref(), p.path.as_deref());
        assert_eq!(p.services[0].place, None, "a one-repo project has no places");
        let roots = roots(p.path.as_deref(), &p.services);
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].service_id.as_deref(), Some("web"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The folder `scripts/sample-workspace.mjs` makes: a dozen clones in groups, with remotes on this Mac.
    fn sample_workspace() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-sample-{}", uuid::Uuid::new_v4()));
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/sample-workspace.mjs");
        let output = Command::new("node")
            .arg(&script)
            .arg(&dir)
            .output()
            .expect("node runs scripts/sample-workspace.mjs");
        assert!(
            output.status.success(),
            "sample-workspace.mjs failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        dir
    }

    fn places(base: &Path, found: &[Found]) -> Vec<String> {
        found
            .iter()
            .map(|f| place_of(base, &f.path).unwrap_or_else(|| f.path.to_string_lossy().into_owned()))
            .collect()
    }

    #[test]
    fn finds_every_clone_of_a_folder_of_many_repositories() {
        let dir = sample_workspace();
        let base = dir.join("workspace");
        let found = find_clones(&base);
        // Not node_modules, a hidden folder, a clone 5 folders down, nor the web clone's worktree.
        assert_eq!(
            places(&base, &found),
            [
                "docs/handbook",
                "libs/auth-sdk",
                "libs/ui",
                "platform/infra/k8s/charts",
                "platform/infra/terraform",
                "products/billing/api",
                "products/billing/worker",
                "products/shop/api",
                "products/shop/mobile",
                "products/shop/web",
                "services/notifications",
                &dir.join("extras/design-tokens").to_string_lossy(),
            ]
        );
        // Named by the .code-workspace, which lists a clone outside the folder too.
        assert_eq!(found[9].name.as_deref(), Some("Shop web"));
        assert_eq!(found[11].name.as_deref(), Some("Design tokens"));
        // A clone is never looked into, so a repository is its own only clone.
        let web = base.join("products/shop/web");
        assert_eq!(find_clones(&web).iter().map(|f| &f.path).collect::<Vec<_>>(), [&web]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_of_many_repositories_makes_a_service_of_each_and_clones_them_back_in_place() {
        let dir = sample_workspace();
        let base = dir.join("workspace");
        let mut p = project(&base, vec![]);
        let added = adopt_clones(&mut p);
        assert_eq!(added.len(), 12);
        assert!(p.parent_folder);
        assert!(added.contains(&"shop/api".to_owned()) && added.contains(&"billing/api".to_owned()));
        assert!(added.contains(&"Shop web".to_owned()) && added.contains(&"charts".to_owned()));
        let by_name = |p: &Project, name: &str| p.services.iter().find(|s| s.name == name).cloned().unwrap();
        let worker = by_name(&p, "worker");
        assert_eq!(worker.place.as_deref(), Some("products/billing/worker"));
        // Its remote is a folder on this Mac: no host AVA reads, cloned from all the same.
        assert!(worker.repo.is_none());
        assert!(
            worker
                .remote
                .as_deref()
                .unwrap()
                .ends_with("remotes/products/billing/worker.git")
        );
        let handbook = by_name(&p, "handbook");
        assert_eq!((handbook.remote.as_deref(), handbook.repo.as_ref()), (None, None));
        assert_eq!(clone_target(&base, &handbook), None, "nothing to clone it from");
        assert_eq!(by_name(&p, "Design tokens").place, None, "outside the folder");
        assert!(adopt_clones(&mut p).is_empty(), "nothing new the second time");
        assert_eq!(roots(p.path.as_deref(), &p.services).len(), 12);

        // A clone deleted from disk is forgotten, its place kept, and it is cloned back there, not flat.
        std::fs::remove_dir_all(base.join("products/billing/worker")).unwrap();
        assert!(locate(&mut p));
        let worker = by_name(&p, "worker");
        assert_eq!(worker.folder, None);
        let target = clone_target(&base, &worker).unwrap();
        assert_eq!(target, base.join("products/billing/worker"));
        let cloned = clone_into(target.clone(), worker.repo.as_ref(), worker.remote.as_deref()).unwrap();
        assert!(is_clone(&cloned));
        assert!(locate(&mut p));
        assert_eq!(
            by_name(&p, "worker").folder,
            Some(target.to_string_lossy().into_owned())
        );
        // Taken as it is when it is there already; refused when another folder is in its place.
        assert_eq!(
            clone_into(target.clone(), None, worker.remote.as_deref()).unwrap(),
            target
        );
        let api = by_name(&p, "billing/api");
        assert!(clone_into(base.join("products/billing/api"), None, Some("/elsewhere/web.git")).is_err());
        assert_eq!(api.place.as_deref(), Some("products/billing/api"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn services_added_before_get_the_place_of_their_clone() {
        let dir = std::env::temp_dir().join(format!("ava-repos-{}", uuid::Uuid::new_v4()));
        repo_at(&dir.join("products/shop/web"), "halden/shop-web");
        let mut p = project(
            &dir,
            vec![service("web", "halden/shop-web"), service("api", "halden/shop-api")],
        );
        assert!(locate(&mut p));
        assert_eq!(p.services[0].place.as_deref(), Some("products/shop/web"));
        assert_eq!(
            clone_target(&dir, &p.services[1]),
            Some(dir.join("shop-api")),
            "no place: named after its repository"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn remotes_are_kept_without_credentials() {
        assert_eq!(
            without_credentials("https://oauth2:glpat-secret@gitlab.com/acme/api.git"),
            "https://gitlab.com/acme/api.git"
        );
        assert_eq!(
            without_credentials("https://ghp_secret@github.com"),
            "https://github.com"
        );
        assert_eq!(
            without_credentials("git@github.com:acme/web.git"),
            "git@github.com:acme/web.git"
        );
        assert_eq!(
            without_credentials("ssh://git@git.acme.lan:2222/a.git"),
            "ssh://git@git.acme.lan:2222/a.git"
        );
        assert_eq!(without_credentials("/srv/git/api.git"), "/srv/git/api.git");
        assert!(same_remote(
            "https://oauth2:glpat-secret@gitlab.com/acme/api.git",
            "https://gitlab.com/acme/api"
        ));
    }

    #[test]
    fn a_place_never_leaves_the_project_folder() {
        assert!(safe_place("products/shop/web").is_some());
        assert!(safe_place("../outside").is_none());
        assert!(safe_place("/etc").is_none());
        assert!(safe_place("").is_none());
    }

    #[test]
    fn proposes_the_parent_unless_it_is_a_developer_folder() {
        let home = Path::new("/Users/pm");
        let roots = [home.join("Development")];
        assert_eq!(
            propose(Path::new("/Users/pm/Development/n-thing/api"), home, &roots, "n-thing"),
            PathBuf::from("/Users/pm/Development/n-thing")
        );
        assert_eq!(
            propose(Path::new("/Users/pm/Development/store-web"), home, &roots, "halden"),
            PathBuf::from("/Users/pm/Development/halden")
        );
        assert_eq!(
            propose(Path::new("/Users/pm/store-web"), home, &roots, "halden"),
            PathBuf::from("/Users/pm/halden")
        );
    }
}
