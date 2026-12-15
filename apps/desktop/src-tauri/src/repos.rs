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

/// Finds the clones of the project's services: the project's folder itself, the folders right below it, and one level
/// deeper inside those that are not repositories. A clone gone from disk is forgotten. `true` when anything changed.
pub fn locate(project: &mut Project) -> bool {
    let Some(base) = project.path.as_deref().map(PathBuf::from).filter(|p| p.is_dir()) else {
        return false;
    };
    let mut candidates: Vec<(PathBuf, Vec<String>)> = Vec::new();
    let mut add = |dir: PathBuf| {
        if is_repo(&dir) {
            let remotes = crate::folders::remotes_of(&dir);
            candidates.push((dir, remotes));
        }
    };
    add(base.clone());
    if !is_repo(&base) {
        for dir in crate::folders::subfolders(&base) {
            if is_repo(&dir) {
                add(dir);
            } else {
                crate::folders::subfolders(&dir).into_iter().for_each(&mut add);
            }
        }
    }
    let mut changed = false;
    // Clones below a folder that is not a repository: it is the parent of the project's repositories.
    if !is_repo(&base) && candidates.iter().any(|(dir, _)| dir != &base) && !project.parent_folder {
        project.parent_folder = true;
        changed = true;
    }
    for service in project.services.iter_mut().filter(|s| s.parent_id.is_none()) {
        if service.folder.as_deref().is_some_and(|f| !Path::new(f).is_dir()) {
            service.folder = None;
            changed = true;
        }
        let (None, Some(repo)) = (&service.folder, &service.repo) else {
            continue;
        };
        let found = candidates
            .iter()
            .find(|(_, remotes)| remotes.iter().any(|r| crate::folders::same_repo(r, repo)));
        if let Some((dir, _)) = found {
            service.folder = Some(dir.to_string_lossy().into_owned());
            changed = true;
        }
    }
    changed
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
        project.repo_focus = service_id;
        Ok(project.clone())
    })
}

/// Clones the service's repository into the project's folder (`gh repo clone` for GitHub, `git clone` otherwise), or
/// takes the folder already there when it is that repository.
#[tauri::command]
pub async fn clone_service(store: State<'_, Store>, project_id: String, service_id: String) -> Result<Project> {
    let (base, repo) = store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == project_id);
        let service = project.and_then(|p| p.services.iter().find(|s| s.id == service_id));
        (
            project.and_then(|p| p.path.clone()),
            service.and_then(|s| s.repo.clone()),
        )
    });
    let base = PathBuf::from(base.ok_or("Choose the project's folder first.")?);
    let repo = repo.ok_or("This service has no repository to clone.")?;
    if is_repo(&base) {
        return Err("The project's folder is a repository itself: use a parent folder first.".into());
    }
    let name = repo.path.rsplit('/').next().unwrap_or(&repo.path).to_owned();
    let target = base.join(&name);
    let folder = crate::github::blocking(move || {
        if target.exists() {
            let same = crate::folders::remotes_of(&target)
                .iter()
                .any(|r| crate::folders::same_repo(r, &repo));
            return if same {
                Ok(target)
            } else {
                Err(format!("{} exists already and is another folder.", target.display()))
            };
        }
        std::fs::create_dir_all(&base).map_err(|e| format!("Could not create {}: {e}", base.display()))?;
        let gh = (repo.provider == crate::repo::Provider::Github)
            .then(crate::github::gh_path)
            .flatten();
        // A GitLab repository through the GitLab CLI when it is signed in to the host: a private one clones with its
        // login, as GitHub's do with gh's.
        let glab = (repo.provider == crate::repo::Provider::Gitlab && gh.is_none())
            .then(crate::gitlab::glab_path)
            .flatten()
            .filter(|_| crate::gitlab::token(&repo.host).is_some());
        let mut command = match (gh, glab) {
            (Some(gh), _) => {
                let mut c = Command::new(gh);
                c.args(["repo", "clone", &repo.path]).arg(&target);
                c
            }
            (None, Some(glab)) => {
                let mut c = Command::new(glab);
                // By its path on the host, so that glab clones it with the protocol it was set up with (SSH, or
                // HTTPS through its credential helper); a full URL would go to git as is, without glab's login.
                c.args(["repo", "clone", &repo.path])
                    .arg(&target)
                    .env("GITLAB_HOST", &repo.host);
                c
            }
            (None, None) => {
                let git = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
                let mut c = Command::new(git);
                c.args(["clone", "--quiet", &repo.url]).arg(&target);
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
    })
    .await?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(crate::projects::not_found)?;
        service.folder = Some(folder.to_string_lossy().into_owned());
        Ok(project.clone())
    })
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
        let roots = roots(p.path.as_deref(), &p.services);
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].service_id.as_deref(), Some("web"));
        std::fs::remove_dir_all(dir).unwrap();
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
