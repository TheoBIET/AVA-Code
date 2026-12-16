//! A project's folder on this Mac: found among the developer folders of the home folder, or picked by the person.

#[cfg(not(windows))]
use crate::wsl::Command;
use std::fs;
use std::path::{Path, PathBuf};

use tauri::State;

use crate::agents;
use crate::logging::LogErr;
use uuid::Uuid;

use crate::projects::{find, now};
use crate::repo::{self, Provider, Repo};
use crate::store::{Project, Service, Store};

type Result<T> = std::result::Result<T, String>;

/// Where people keep their code, below the home folder.
pub(crate) const ROOTS: [&str; 8] = [
    "Development",
    "Developer",
    "Projects",
    "projects",
    "code",
    "dev",
    "src",
    "repos",
];

/// Gives a folder to the projects that have none, when one clearly belongs to them, then finds their services' clones.
/// Runs at launch.
pub fn detect_paths(store: &Store) {
    let projects = store.read(|d| d.projects.clone());
    let folders = if projects.iter().all(|p| p.path.is_some()) {
        Vec::new()
    } else {
        candidate_folders()
    };
    let found: Vec<(String, String)> = projects
        .iter()
        .filter(|p| p.path.is_none())
        .filter_map(|p| best_folder(p, &folders).map(|f| (p.id.clone(), f.path.to_string_lossy().into_owned())))
        .collect();
    let mut changed = !found.is_empty();
    let mut located = projects;
    for project in &mut located {
        if let Some((_, path)) = found.iter().find(|(id, _)| id == &project.id) {
            project.path.get_or_insert_with(|| path.clone());
        }
        changed |= crate::repos::locate(project);
    }
    if !changed {
        return;
    }
    // Only the paths and the clones are taken: the rest may have changed meanwhile.
    let saved = store.write(|d| {
        for project in d.projects.iter_mut() {
            let Some(done) = located.iter().find(|p| p.id == project.id) else {
                continue;
            };
            if project.path.is_none() {
                project.path.clone_from(&done.path);
            }
            project.parent_folder |= done.parent_folder;
            for service in project.services.iter_mut() {
                if let Some(s) = done.services.iter().find(|s| s.id == service.id) {
                    service.folder.clone_from(&s.folder);
                    service.place.clone_from(&s.place);
                }
            }
        }
        Ok(())
    });
    saved.log_err("could not save the projects' folders");
}

/// Asks for the project's folder with the system's folder picker; keeps the current one when cancelled.
#[tauri::command]
pub async fn pick_project_path(store: State<'_, Store>, project_id: String) -> Result<Project> {
    let start = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.path.clone())
        })
        .map_or_else(default_root, PathBuf::from);
    let picked = crate::github::blocking(move || Ok(choose_folder(&start))).await?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        if let Some(path) = picked {
            project.path = Some(path);
        }
        Ok(())
    })?;
    link_repo(&store, &project_id).await
}

/// Makes a project of a folder already on this Mac, picked with the system's folder picker: named after the folder, its
/// repository and services read from it. A folder that is already a project opens that project. `None` when cancelled.
#[tauri::command]
pub async fn open_project_folder(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
) -> Result<Option<Project>> {
    let picked = crate::github::blocking(move || Ok(choose_folder(&default_root()))).await?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let existing = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.path.as_deref() == Some(path.as_str()))
            .cloned()
    });
    if let Some(project) = existing {
        return Ok(Some(project));
    }
    let name = Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Project".to_owned());
    // A folder of several repositories, in any layout: a project of all of them.
    let several = {
        let dir = PathBuf::from(&path);
        crate::github::blocking(move || Ok(!crate::repos::is_repo(&dir) && !crate::repos::find_clones(&dir).is_empty()))
            .await?
    };
    let project = crate::projects::new_project(&store, name, Some(path))?;
    crate::memory::project_added(&settings.0, &project.name);
    if several {
        return open_clones(&store, &project.id).await.map(Some);
    }
    link_repo(&store, &project.id).await.map(Some)
}

/// Gives the project a service for each clone below its folder (see [`crate::repos::adopt_clones`]), then reads what
/// each one is from its clone: name, version, stack.
async fn open_clones(store: &Store, project_id: &str) -> Result<Project> {
    let project = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned());
    let mut project = project.ok_or_else(crate::projects::not_found)?;
    let mut project = crate::github::blocking(move || {
        crate::repos::adopt_clones(&mut project);
        Ok(project)
    })
    .await?;
    for service in project.services.iter_mut() {
        let Some(folder) = service.folder.clone() else {
            continue;
        };
        if let Ok((manifest, _)) = crate::manifest::read_folder(Path::new(&folder), "").await {
            service.manifest = manifest;
            service.inspected_at = Some(now());
        }
    }
    store.write(|d| {
        let saved = find(d, project_id)?;
        saved.parent_folder |= project.parent_folder;
        for service in &project.services {
            if !saved.services.iter().any(|s| s.id == service.id) {
                saved.services.push(service.clone());
            }
        }
        Ok(saved.clone())
    })
}

/// Links the project to the repository its folder pushes to (see [`link_repo`]).
#[tauri::command]
pub async fn sync_project_repo(store: State<'_, Store>, project_id: String) -> Result<Project> {
    link_repo(&store, &project_id).await
}

/// The repository the folder pushes to: its `origin`, else its first remote.
pub fn folder_repo(dir: &Path) -> Option<Repo> {
    let config = fs::read_to_string(dir.join(".git/config")).ok()?;
    let url = origin_url(&config).or_else(|| remote_urls(&config).into_iter().next())?;
    repo::parse(&url).ok()
}

/// The `url` of the `[remote "origin"]` section.
pub(crate) fn origin_url(config: &str) -> Option<String> {
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_origin = line == "[remote \"origin\"]";
        } else if in_origin && let Some(url) = line.strip_prefix("url").and_then(|r| r.trim_start().strip_prefix('=')) {
            return Some(url.trim().to_owned());
        }
    }
    None
}

/// Gives the project the repository of its folder: a service for it when none has it yet, read on GitHub for its
/// manifest; a monorepo gets one service per package (the parent then stays hidden). Leaves the project as it is when
/// its folder has no remote or a service already has that repository.
pub async fn link_repo(store: &Store, project_id: &str) -> Result<Project> {
    let project = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned());
    let project = project.ok_or_else(crate::projects::not_found)?;
    let Some(repo) = project.path.as_deref().and_then(|p| folder_repo(Path::new(p))) else {
        return Ok(project);
    };
    let linked = project
        .services
        .iter()
        .filter_map(|s| s.repo.as_ref())
        .any(|r| r.host == repo.host && r.path.eq_ignore_ascii_case(&repo.path));
    if linked {
        return Ok(project);
    }
    let repo = crate::repo::resolve(repo).await;
    // Read before writing, so the project gets its services in one step; offline, the service still gets added.
    // GitHub through its API; another host from the folder itself.
    let read = if repo.provider == Provider::Github {
        crate::manifest::read_repo(&repo, "").await
    } else {
        crate::manifest::read_folder(Path::new(project.path.as_deref().unwrap_or_default()), "").await
    };
    let inspected = read.is_ok().then(now);
    let (manifest, workspace) = read.unwrap_or((None, None));
    let service_id = Uuid::new_v4().to_string();
    let name = repo.path.rsplit('/').next().unwrap_or(&repo.path).to_owned();
    store.write(|d| {
        let project = find(d, project_id)?;
        let paths: Vec<String> = workspace
            .as_ref()
            .map(|w| w.packages.iter().map(|m| m.path.clone()).collect())
            .unwrap_or_default();
        project.services.push(Service {
            properties: Default::default(),
            extra: Default::default(),
            id: service_id.clone(),
            name,
            repo: Some(repo),
            created_at: now(),
            parent_id: None,
            path: None,
            manifest,
            workspace,
            inspected_at: inspected,
            icon: None,
            folder: None,
            place: None,
            remote: None,
        });
        if !paths.is_empty() {
            crate::manifest::split(project, &service_id, &paths)?;
        }
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn clear_project_path(store: State<'_, Store>, project_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.path = None;
        Ok(project.clone())
    })
}

pub(crate) fn default_root() -> PathBuf {
    let home = agents::home();
    ROOTS.iter().map(|r| home.join(r)).find(|p| p.is_dir()).unwrap_or(home)
}

/// A path as an AppleScript string's content: backslashes and quotes escaped.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn applescript_text(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"")
}

/// The path a picker printed, without its trailing newline and slash; `None` when it was cancelled.
#[cfg(not(windows))]
fn picked(output: std::process::Output) -> Option<String> {
    if !output.status.success() {
        return None;
    }
    let path = String::from_utf8(output.stdout).ok()?;
    let path = path.trim().trim_end_matches('/');
    (!path.is_empty()).then(|| path.to_owned())
}

/// `choose folder` through AppleScript, which needs no plugin.
#[cfg(target_os = "macos")]
pub(crate) fn choose_folder(start: &Path) -> Option<String> {
    let script = format!(
        "POSIX path of (choose folder with prompt \"Choose the project's folder\" default location (POSIX file \"{}\"))",
        applescript_text(start)
    );
    picked(Command::new("/usr/bin/osascript").args(["-e", &script]).output().ok()?)
}

/// `choose file` of an image type through AppleScript, for an image of a design.
#[cfg(target_os = "macos")]
pub(crate) fn choose_image(start: &Path) -> Option<String> {
    let script = format!(
        "POSIX path of (choose file with prompt \"Choose an image\" of type {{\"public.image\"}} default location (POSIX file \"{}\"))",
        applescript_text(start)
    );
    picked(Command::new("/usr/bin/osascript").args(["-e", &script]).output().ok()?)
}

/// Windows' own folder dialog, which reaches the WSL distros' shares (`\\wsl.localhost\...`).
#[cfg(windows)]
pub(crate) fn choose_folder(start: &Path) -> Option<String> {
    let folder = rfd::FileDialog::new()
        .set_title("Choose the project's folder")
        .set_directory(start)
        .pick_folder()?;
    Some(folder.to_string_lossy().into_owned())
}

/// Windows' own file dialog, for an image of a design.
#[cfg(windows)]
pub(crate) fn choose_image(start: &Path) -> Option<String> {
    let file = rfd::FileDialog::new()
        .set_title("Choose an image")
        .set_directory(start)
        .add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp", "svg"])
        .pick_file()?;
    Some(file.to_string_lossy().into_owned())
}

/// An image file through `zenity` (or KDE's `kdialog`), as `choose_folder` does.
#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn choose_image(start: &Path) -> Option<String> {
    let start = format!("{}/", start.to_string_lossy());
    let output = match agents::find_program("zenity") {
        Some(zenity) => Command::new(zenity)
            .args([
                "--file-selection",
                "--title=Choose an image",
                "--file-filter=Images | *.png *.jpg *.jpeg *.gif *.webp *.svg",
            ])
            .arg(format!("--filename={start}"))
            .output()
            .ok()?,
        None => Command::new(agents::find_program("kdialog")?)
            .args([
                "--getopenfilename",
                &start,
                "image/png image/jpeg image/gif image/webp image/svg+xml",
                "--title",
                "Choose an image",
            ])
            .output()
            .ok()?,
    };
    picked(output)
}

/// GNOME's `zenity` on Linux (KDE's `kdialog` when it is missing), which needs no plugin either.
#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn choose_folder(start: &Path) -> Option<String> {
    let start = format!("{}/", start.to_string_lossy());
    let output = match agents::find_program("zenity") {
        Some(zenity) => Command::new(zenity)
            .args(["--file-selection", "--directory", "--title=Choose the project's folder"])
            .arg(format!("--filename={start}"))
            .output()
            .ok()?,
        None => Command::new(agents::find_program("kdialog")?)
            .args([
                "--getexistingdirectory",
                &start,
                "--title",
                "Choose the project's folder",
            ])
            .output()
            .ok()?,
    };
    picked(output)
}

struct Folder {
    path: PathBuf,
    name: String,
    remotes: Vec<String>,
}

/// The folders right below the developer folders, and one level deeper inside those that are not repositories.
fn candidate_folders() -> Vec<Folder> {
    let home = agents::home();
    let mut out = Vec::new();
    for root in ROOTS {
        let root = home.join(root);
        for dir in subfolders(&root) {
            let remotes = remotes_of(&dir);
            let is_repo = dir.join(".git").exists();
            if !is_repo {
                for inner in subfolders(&dir).into_iter().filter(|d| d.join(".git").exists()) {
                    out.push(folder(inner));
                }
            }
            out.push(Folder {
                name: name_of(&dir),
                path: dir,
                remotes,
            });
        }
    }
    out
}

fn folder(path: PathBuf) -> Folder {
    Folder {
        name: name_of(&path),
        remotes: remotes_of(&path),
        path,
    }
}

pub(crate) fn subfolders(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.path())
        .collect();
    dirs.sort();
    dirs
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(crate) fn remotes_of(dir: &Path) -> Vec<String> {
    fs::read_to_string(dir.join(".git/config"))
        .map(|config| remote_urls(&config))
        .unwrap_or_default()
}

/// The folder whose repository is one of the project's services', else the one named like its website or itself.
fn best_folder<'a>(project: &Project, folders: &'a [Folder]) -> Option<&'a Folder> {
    let repos: Vec<&Repo> = project.services.iter().filter_map(|s| s.repo.as_ref()).collect();
    if let Some(f) = folders.iter().find(|f| {
        f.remotes
            .iter()
            .any(|remote| repos.iter().any(|r| same_repo(remote, r)))
    }) {
        return Some(f);
    }
    if let Some(host) = project.website.as_deref().and_then(website_host)
        && let Some(f) = folders.iter().find(|f| f.name.eq_ignore_ascii_case(&host))
    {
        return Some(f);
    }
    let name = squash(&project.name);
    (!name.is_empty())
        .then(|| folders.iter().find(|f| squash(&f.name) == name))
        .flatten()
}

/// `https://www.acme.dev/shop` reads `acme.dev`.
fn website_host(url: &str) -> Option<String> {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next()?;
    let host = host.strip_prefix("www.").unwrap_or(host);
    (!host.is_empty()).then(|| host.to_owned())
}

/// Letters and digits only, lowercased: `Les Ongles de Caro` and `les-ongles-de-caro` read the same.
fn squash(text: &str) -> String {
    text.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub fn remote_urls(config: &str) -> Vec<String> {
    config
        .lines()
        .filter_map(|line| line.trim().strip_prefix("url"))
        .filter_map(|rest| rest.trim_start().strip_prefix('='))
        .map(|url| url.trim().to_owned())
        .collect()
}

/// `git@github.com:acme/web.git` and `https://github.com/acme/web` are the same repository.
pub fn same_repo(remote: &str, repo: &Repo) -> bool {
    // A port is not part of the repository: an SSH URL names the SSH one, an HTTPS URL the web one, or none.
    let name = |h: &str| h.split(':').next().unwrap_or(h).to_ascii_lowercase();
    if remote.starts_with("ssh://") {
        return repo::parse(remote)
            .is_ok_and(|r| name(&r.host) == name(&repo.host) && r.path.eq_ignore_ascii_case(&repo.path));
    }
    if repo::parse(remote).is_ok_and(|r| name(&r.host) == name(&repo.host) && r.path.eq_ignore_ascii_case(&repo.path)) {
        return true;
    }
    let rest = remote
        .strip_prefix("https://")
        .or_else(|| remote.strip_prefix("http://"))
        .or_else(|| remote.strip_prefix("ssh://"))
        .unwrap_or(remote);
    let rest = rest.rsplit_once('@').map_or(rest, |(_, r)| r);
    let rest = rest.replacen(':', "/", 1);
    let rest = rest.trim_end_matches('/').trim_end_matches(".git");
    rest.eq_ignore_ascii_case(&format!("{}/{}", repo.host, repo.path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn applescript_text_escapes_quotes_and_backslashes() {
        assert_eq!(
            applescript_text(Path::new("/Users/a/My \"Pics\"\\x")),
            "/Users/a/My \\\"Pics\\\"\\\\x"
        );
    }

    #[test]
    fn reads_the_origin_remote() {
        let config = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = https://github.com/up/x.git\n[remote \"origin\"]\n\turl = git@github.com:me/x.git\n";
        assert_eq!(origin_url(config).as_deref(), Some("git@github.com:me/x.git"));
        assert_eq!(origin_url("[core]\n"), None);
    }
    use crate::repo::Provider;

    fn repo(path: &str) -> Repo {
        Repo {
            provider: Provider::Github,
            url: format!("https://github.com/{path}"),
            host: "github.com".to_owned(),
            path: path.to_owned(),
        }
    }

    fn project(name: &str, website: Option<&str>) -> Project {
        Project {
            properties: Default::default(),
            extra: Default::default(),
            id: "p".into(),
            name: name.into(),
            description: String::new(),
            created_at: 0,
            services: vec![],
            tasks: vec![],
            workflow: Vec::new(),
            sprints: Default::default(),
            website: website.map(Into::into),
            icon: None,
            logo: None,
            path: None,
            banner: None,
            sessions: vec![],
            session_groups: Vec::new(),
            workspace: None,
            time: Default::default(),
            time_detail: Default::default(),
            shared: None,
            settings: Default::default(),
            views: vec![],
            history: vec![],
            team: Default::default(),
            railway_project_id: None,
            integrations: Vec::new(),
            dismissed_integrations: Vec::new(),
            key: String::new(),
            task_seq: 0,
            org: None,
            repo_focus: None,
            parent_folder: false,
            cloudflare_zone_id: None,
            tab_layout: None,
            addons: None,
            design_server: None,
            pages: Vec::new(),
            metrics: None,
            sources: Vec::new(),
        }
    }

    fn at(name: &str, remotes: &[&str]) -> Folder {
        Folder {
            path: PathBuf::from(format!("/dev/{name}")),
            name: name.into(),
            remotes: remotes.iter().map(|r| (*r).to_owned()).collect(),
        }
    }

    #[test]
    fn matches_remotes_in_every_form() {
        let r = repo("Acme/Web");
        assert!(same_repo("git@github.com:acme/web.git", &r));
        assert!(same_repo("https://github.com/acme/web", &r));
        assert!(same_repo("https://user@github.com/acme/web.git/", &r));
        assert!(same_repo("ssh://git@github.com/acme/web.git", &r));
        let corp = repo::parse("https://git.acme.lan/team/api").unwrap();
        assert!(same_repo("ssh://git@git.acme.lan:2222/team/api.git", &corp));
        // A self-hosted GitLab on another port, cloned over HTTPS or SSH.
        let port = repo::parse("https://git.acme.lan:8443/team/api").unwrap();
        assert!(same_repo("https://git.acme.lan:8443/team/api.git", &port));
        assert!(same_repo("git@git.acme.lan:team/api.git", &port));
        assert!(!same_repo("https://git.acme.lan:8443/team/web.git", &port));
        assert!(!same_repo("git@github.com:acme/web-admin.git", &r));
        assert!(!same_repo("git@gitlab.com:acme/web.git", &r));
    }

    #[test]
    fn reads_remote_urls_from_git_config() {
        let config = "[remote \"origin\"]\n\turl = git@github.com:acme/web.git\n\tfetch = +refs/heads/*\n";
        assert_eq!(remote_urls(config), vec!["git@github.com:acme/web.git"]);
    }

    #[test]
    fn finds_the_folder_by_repository_website_then_name() {
        let folders = [
            at("lesonglesdecaro.com", &[]),
            at("theobiet.dev", &[]),
            at("matepedia-old", &[]),
            at("Matepedia", &["git@github.com:TheoBIET/matepedia.git"]),
        ];
        let mut matepedia = project("Wiki", None);
        matepedia.services.push(crate::store::Service {
            properties: Default::default(),
            extra: Default::default(),
            id: "s".into(),
            name: "web".into(),
            repo: Some(repo("TheoBIET/matepedia")),
            created_at: 0,
            parent_id: None,
            path: None,
            manifest: None,
            workspace: None,
            inspected_at: None,
            place: None,
            remote: None,
            icon: None,
            folder: None,
        });
        assert_eq!(best_folder(&matepedia, &folders).unwrap().name, "Matepedia");
        let portfolio = project("Portfolio", Some("https://www.theobiet.dev/"));
        assert_eq!(best_folder(&portfolio, &folders).unwrap().name, "theobiet.dev");
        let caro = project("Les Ongles de Caro", None);
        assert!(best_folder(&caro, &folders).is_none());
        let caro = project("lesonglesdecaro.com", None);
        assert_eq!(best_folder(&caro, &folders).unwrap().name, "lesonglesdecaro.com");
        assert!(best_folder(&project("AVA Code", None), &folders).is_none());
    }
}
