//! Commands on projects and their services.

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::State;
use uuid::Uuid;

use serde::{Deserialize, Serialize};

use crate::repo;
use crate::store::{Data, Project, Service, Store};

type Result<T> = std::result::Result<T, String>;

#[tauri::command]
pub fn list_projects(store: State<'_, Store>) -> Vec<Project> {
    store.read(|d| d.projects.clone())
}

/// Creates a project with a new folder of its own, in the developer folder (`~/Development` when it exists), made a
/// git repository so agents can branch and commit from the start, and its folder in the agents' memory vault. A project
/// of `several` repositories gets a plain folder: their clones go in it.
#[tauri::command]
pub fn create_project(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
    name: String,
    description: Option<String>,
    several: Option<bool>,
) -> Result<Project> {
    let name = required(name, "project name")?;
    let dir = new_folder(&crate::folders::default_root(), &name, !several.unwrap_or(false))?;
    let mut project = new_project(&store, name, Some(dir.to_string_lossy().into_owned()))?;
    crate::memory::project_added(&settings.0, &project.name);
    let description = description.unwrap_or_default().trim().to_owned();
    if !description.is_empty() || several == Some(true) {
        project = store.write(|d| {
            let p = find(d, &project.id)?;
            p.description = description;
            p.parent_folder = several == Some(true);
            Ok(p.clone())
        })?;
    }
    Ok(project)
}

/// Adds a project to the store.
pub(crate) fn new_project(store: &Store, name: String, path: Option<String>) -> Result<Project> {
    store.write(|d| {
        let project = Project {
            properties: Default::default(),
            extra: Default::default(),
            id: Uuid::new_v4().to_string(),
            key: crate::tasks::key_from(&name),
            name,
            description: String::new(),
            created_at: now(),
            services: vec![],
            tasks: vec![],
            workflow: Vec::new(),
            sprints: Default::default(),
            website: None,
            icon: None,
            logo: None,
            path,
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
            task_seq: 0,
            org: None,
            repo_focus: None,
            parent_folder: false,
            cloudflare_zone_id: None,
            tab_layout: None,
            // A new project starts with its core views; the rest it adds from the gallery.
            addons: Some(Vec::new()),
            design_server: None,
            pages: Vec::new(),
            metrics: None,
            sources: Vec::new(),
        };
        let id = project.id.clone();
        d.projects.push(project);
        // The global bots are its team from the start.
        crate::bots::join_globals(d);
        Ok(find(d, &id)?.clone())
    })
}

/// `root/<name as a slug>`, `-2`, `-3`… if taken, created and `git init`-ed when `init`.
fn new_folder(root: &std::path::Path, name: &str, init: bool) -> Result<std::path::PathBuf> {
    let slug = slug(name);
    let slug = if slug.is_empty() { "project".to_owned() } else { slug };
    let dir = (1..1000)
        .map(|i| {
            if i == 1 {
                root.join(&slug)
            } else {
                root.join(format!("{slug}-{i}"))
            }
        })
        .find(|p| !p.exists())
        .ok_or("No free folder name for this project.")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    if !init {
        return Ok(dir);
    }
    let git = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let status = crate::wsl::Command::new(git)
        .args(["init", "--quiet"])
        .current_dir(&dir)
        .status()
        .map_err(|e| format!("Could not run git init: {e}"))?;
    if !status.success() {
        return Err(format!("git init failed in {}.", dir.display()));
    }
    Ok(dir)
}

/// `Les Ongles de Caro` → `les-ongles-de-caro`.
pub(crate) fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        let c = match c {
            'à' | 'â' | 'ä' | 'á' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'î' | 'ï' | 'í' => 'i',
            'ô' | 'ö' | 'ó' => 'o',
            'ù' | 'û' | 'ü' | 'ú' => 'u',
            'ç' => 'c',
            c => c.to_ascii_lowercase(),
        };
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_owned()
}

#[tauri::command]
pub fn update_project(store: State<'_, Store>, id: String, name: String, description: String) -> Result<Project> {
    let name = required(name, "project name")?;
    store.write(|d| {
        let project = find(d, &id)?;
        let description = description.trim().to_owned();
        if project.name != name {
            let from = Some(project.name.clone());
            record(project, "renamed", from, Some(name.clone()));
        }
        if project.description != description {
            record(project, "description", None, None);
        }
        project.name = name;
        project.description = description;
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn delete_project(app: tauri::AppHandle, store: State<'_, Store>, id: String) -> Result<()> {
    // Its design servers stop and its canvases are forgotten: its main folder and every session's.
    let folders = store.read(|d| {
        d.projects.iter().find(|p| p.id == id).map(|p| {
            let mut folders: Vec<std::path::PathBuf> = crate::repos::roots(p.path.as_deref(), &p.services)
                .into_iter()
                .map(|r| r.path)
                .collect();
            folders.extend(p.path.as_deref().map(std::path::PathBuf::from));
            folders.extend(p.sessions.iter().map(|s| std::path::PathBuf::from(&s.path)));
            folders
        })
    });
    for folder in folders.unwrap_or_default() {
        crate::design::forget_folder(&app, &folder);
    }
    let sources = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.sources.clone())
            .unwrap_or_default()
    });
    store.write(|d| {
        let before = d.projects.len();
        d.projects.retain(|p| p.id != id);
        if d.projects.len() == before {
            Err(not_found())
        } else {
            d.workforce.messages.retain(|m| m.project_id != id);
            Ok(())
        }
    })?;
    // Its data sources' tokens and passwords go with it.
    crate::datasources::forget_secrets(&id, &sources);
    Ok(())
}

#[tauri::command]
pub async fn add_service(
    store: State<'_, Store>,
    project_id: String,
    name: String,
    repo_url: Option<String>,
) -> Result<Project> {
    let name = required(name, "service name")?;
    let repo = resolve_repo(parse_repo(repo_url)?).await;
    store.write(|d| {
        let project = find(d, &project_id)?;
        record(project, "serviceAdded", None, Some(name.clone()));
        project.services.push(Service {
            properties: Default::default(),
            extra: Default::default(),
            id: Uuid::new_v4().to_string(),
            name,
            repo,
            created_at: now(),
            parent_id: None,
            path: None,
            manifest: None,
            workspace: None,
            inspected_at: None,
            icon: None,
            folder: None,
            place: None,
            remote: None,
        });
        crate::repos::locate(project);
        Ok(project.clone())
    })
}

/// One service to create, e.g. from a picked repository (its name defaults to the repository's).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewService {
    name: String,
    repo_url: Option<String>,
}

/// Adds several services at once, saved together: all of them or none.
#[tauri::command]
pub async fn add_services(store: State<'_, Store>, project_id: String, services: Vec<NewService>) -> Result<Project> {
    let mut services = services
        .into_iter()
        .map(|s| {
            Ok(Service {
                properties: Default::default(),
                extra: Default::default(),
                id: Uuid::new_v4().to_string(),
                name: required(s.name, "service name")?,
                repo: parse_repo(s.repo_url)?,
                created_at: now(),
                parent_id: None,
                path: None,
                manifest: None,
                workspace: None,
                inspected_at: None,
                place: None,
                remote: None,
                icon: None,
                folder: None,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    // One answer per host: a GitHub Enterprise's (or an unreachable host's) repositories are not asked about one by
    // one.
    let mut hosts: std::collections::HashMap<String, repo::Provider> = std::collections::HashMap::new();
    for service in &mut services {
        let Some(found) = service.repo.take() else {
            continue;
        };
        let resolved = match hosts.get(&found.host) {
            Some(&provider) => repo::parse_as(&found.url, Some(provider)).unwrap_or(found),
            None => {
                let resolved = repo::resolve(found).await;
                hosts.insert(resolved.host.clone(), resolved.provider);
                resolved
            }
        };
        service.repo = Some(resolved);
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        for service in &services {
            record(project, "serviceAdded", None, Some(service.name.clone()));
        }
        project.services.extend(services);
        crate::repos::locate(project);
        Ok(project.clone())
    })
}

/// Uploaded pictures are made 128 px square by the UI; this leaves room for a detailed PNG, not a photo.
const ICON_IMAGE_MAX: usize = 400_000;

/// Refuses an icon the UI could not draw: an unknown kind, a colour that is not `#rrggbb`, a picture that is not a
/// small `data:image/…` URL.
pub(crate) fn check_icon(icon: &crate::store::ServiceIcon) -> Result<()> {
    let color_ok = icon
        .color
        .as_deref()
        .is_none_or(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|h| h.is_ascii_hexdigit()));
    let value_ok = match icon.kind.as_str() {
        "tech" | "emoji" | "symbol" => !icon.value.is_empty() && icon.value.len() <= 64,
        "image" => {
            icon.value.starts_with("data:image/")
                && icon.value.contains(";base64,")
                && icon.value.len() <= ICON_IMAGE_MAX
        }
        _ => false,
    };
    if value_ok && color_ok {
        Ok(())
    } else if icon.kind == "image" && icon.value.len() > ICON_IMAGE_MAX {
        Err("This picture is too large for an icon.".into())
    } else {
        Err("This icon is not valid.".into())
    }
}

/// Sets the service's icon; `None` goes back to the one of its stack.
#[tauri::command]
pub fn set_service_icon(
    store: State<'_, Store>,
    project_id: String,
    service_id: String,
    icon: Option<crate::store::ServiceIcon>,
) -> Result<Project> {
    if let Some(icon) = &icon {
        check_icon(icon)?;
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?;
        service.icon = icon;
        Ok(project.clone())
    })
}

/// Sets the project's logo; `None` goes back to its website's favicon, or its first letter.
#[tauri::command]
pub fn set_project_logo(
    store: State<'_, Store>,
    project_id: String,
    logo: Option<crate::store::ServiceIcon>,
) -> Result<Project> {
    if let Some(logo) = &logo {
        check_icon(logo)?;
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.logo = logo;
        Ok(project.clone())
    })
}

/// Saves the project's add-ons: the views beyond its core ones that it shows, in no particular order (the layout
/// orders them). Removing one keeps its data.
#[tauri::command]
pub fn set_project_addons(store: State<'_, Store>, project_id: String, addons: Vec<String>) -> Result<Project> {
    save_addons(&store, &project_id, addons)
}

fn save_addons(store: &Store, project_id: &str, addons: Vec<String>) -> Result<Project> {
    store.write(|d| {
        let project = find(d, project_id)?;
        let mut unique = Vec::new();
        for id in addons {
            if !unique.contains(&id) {
                unique.push(id);
            }
        }
        project.addons = Some(unique);
        Ok(project.clone())
    })
}

/// Saves how the project's views are arranged; `None` goes back to the default.
#[tauri::command]
pub fn set_project_tabs(
    store: State<'_, Store>,
    project_id: String,
    layout: Option<crate::store::TabLayout>,
) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.tab_layout = layout;
        Ok(project.clone())
    })
}

#[tauri::command]
pub async fn update_service(
    store: State<'_, Store>,
    project_id: String,
    service_id: String,
    name: String,
    repo_url: Option<String>,
) -> Result<Project> {
    let name = required(name, "service name")?;
    let repo = resolve_repo(parse_repo(repo_url)?).await;
    store.write(|d| {
        let project = find(d, &project_id)?;
        let before = project
            .services
            .iter()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?;
        let renamed = (before.name != name).then(|| before.name.clone());
        let moved = before.repo.as_ref().map(|r| &r.url) != repo.as_ref().map(|r| &r.url);
        if let Some(from) = renamed {
            record(project, "serviceRenamed", Some(from), Some(name.clone()));
        }
        if moved {
            let url = repo.as_ref().map(|r| r.url.clone());
            record(project, "serviceRepo", Some(name.clone()), url);
        }
        let service = project
            .services
            .iter_mut()
            .find(|s| s.id == service_id)
            .ok_or_else(not_found)?;
        if service.repo.as_ref().map(|r| &r.url) != repo.as_ref().map(|r| &r.url) {
            // Another repository: what was read from the old one no longer holds.
            service.manifest = None;
            service.workspace = None;
            service.inspected_at = None;
        }
        service.name = name;
        service.repo = repo;
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn remove_service(store: State<'_, Store>, project_id: String, service_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        // It unlinks tasks: not on a shared board that is read-only.
        crate::sync::check_writable(project)?;
        // Its sub-services go with it.
        let removed: Vec<String> = project
            .services
            .iter()
            .filter(|s| s.id == service_id || s.parent_id.as_deref() == Some(&service_id))
            .map(|s| s.id.clone())
            .collect();
        let names: Vec<String> = project
            .services
            .iter()
            .filter(|s| removed.contains(&s.id))
            .map(|s| s.name.clone())
            .collect();
        for name in names {
            record(project, "serviceRemoved", Some(name), None);
        }
        project.services.retain(|s| !removed.contains(&s.id));
        // Their tasks stay, unlinked.
        for task in &mut project.tasks {
            task.service_ids.retain(|id| !removed.contains(id));
            task.service_id = task.service_ids.first().cloned();
        }
        Ok(project.clone())
    })
}

/// The project keeps its last changes, not all of them.
const HISTORY_KEPT: usize = 500;

/// A change to the project itself, by the user (the tasks log theirs).
fn record(project: &mut Project, action: &str, from: Option<String>, to: Option<String>) {
    project.history.push(crate::tasks::Activity {
        at: now(),
        actor: crate::tasks::YOU.to_owned(),
        action: action.to_owned(),
        from,
        to,
    });
    if project.history.len() > HISTORY_KEPT {
        let extra = project.history.len() - HISTORY_KEPT;
        project.history.drain(..extra);
    }
}

pub(crate) fn find<'a>(data: &'a mut Data, id: &str) -> Result<&'a mut Project> {
    data.projects.iter_mut().find(|p| p.id == id).ok_or_else(not_found)
}

/// An empty or blank URL unlinks the repository.
fn parse_repo(url: Option<String>) -> Result<Option<repo::Repo>> {
    match url.as_deref().map(str::trim) {
        None | Some("") => Ok(None),
        Some(url) => repo::parse(url).map(Some),
    }
}

/// A self-hosted host that answers as GitHub is a GitHub Enterprise, not a GitLab.
async fn resolve_repo(repo: Option<repo::Repo>) -> Option<repo::Repo> {
    match repo {
        Some(repo) => Some(repo::resolve(repo).await),
        None => None,
    }
}

pub(crate) fn required(value: String, what: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() {
        Err(format!("The {what} cannot be empty."))
    } else {
        Ok(value.to_owned())
    }
}

pub(crate) fn not_found() -> String {
    "Not found: it may have been deleted.".to_owned()
}

/// Sets one of the project's own settings, over the user's; `null` goes back to the user's.
#[tauri::command]
pub fn set_project_setting(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    key: String,
    value: Option<serde_json::Value>,
) -> Result<()> {
    let project = store.write(|d| {
        let project = find(d, &project_id)?;
        let shown = |v: &serde_json::Value| -> String {
            match v {
                serde_json::Value::String(s) => s.chars().take(120).collect(),
                other => other.to_string().chars().take(120).collect(),
            }
        };
        let from = project.settings.get(&key).map(shown);
        let to = value.as_ref().filter(|v| !v.is_null()).map(shown);
        if from != to {
            // The key, then what it went to: `agent.default: codex`.
            record(project, "setting", Some(key.clone()), to.map(|t| format!("{key}: {t}")));
        }
        match value.filter(|v| !v.is_null()) {
            Some(value) => project.settings.insert(key, value),
            None => project.settings.remove(&key),
        };
        Ok(project.clone())
    })?;
    use tauri::Emitter;
    let _ = app.emit("project-changed", &project);
    Ok(())
}

/// Where a day's time went, as editing shows it: seconds by language, by file (from the project's folder), by branch.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TimeDetail {
    #[serde(default)]
    pub languages: std::collections::BTreeMap<String, u64>,
    #[serde(default)]
    pub files: std::collections::BTreeMap<String, u64>,
    #[serde(default)]
    pub branches: std::collections::BTreeMap<String, u64>,
    /// Every tracked second of the day, by local hour (`"0"` to `"23"`), in the Code tab or not.
    #[serde(default)]
    pub hours: std::collections::BTreeMap<String, u64>,
}

/// Time spent on one file, as the editor saw it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeSpent {
    file: String,
    language: String,
    #[serde(default)]
    branch: Option<String>,
    seconds: u64,
}

/// The days of detail kept: the card shows a week, a quarter is plenty.
const DETAIL_DAYS: usize = 90;

fn add_detail(
    detail: &mut std::collections::BTreeMap<String, TimeDetail>,
    day: &str,
    spent: Vec<TimeSpent>,
    hours: std::collections::BTreeMap<String, u64>,
) {
    let hours: Vec<(String, u64)> = hours
        .into_iter()
        .filter(|(hour, _)| hour.parse::<u8>().is_ok_and(|h| h < 24))
        .collect();
    if spent.is_empty() && hours.is_empty() {
        return;
    }
    let today = detail.entry(day.to_owned()).or_default();
    for (hour, seconds) in hours {
        *today.hours.entry(hour).or_default() += seconds.min(3600);
    }
    for item in spent {
        let seconds = item.seconds.min(900);
        *today.languages.entry(item.language).or_default() += seconds;
        *today.files.entry(item.file).or_default() += seconds;
        if let Some(branch) = item.branch.filter(|b| !b.is_empty()) {
            *today.branches.entry(branch).or_default() += seconds;
        }
    }
    while detail.len() > DETAIL_DAYS {
        detail.pop_first();
    }
}

/// Adds time spent on a project, as AVA counts it (active and focused); at most 15 minutes a call. `detail` says which
/// files it went to, when the Code tab was in use.
#[tauri::command]
pub fn track_time(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    day: String,
    seconds: u64,
    detail: Option<Vec<TimeSpent>>,
    hours: Option<std::collections::BTreeMap<String, u64>>,
) -> Result<()> {
    let valid = day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        });
    if !valid {
        return Err("A day is YYYY-MM-DD.".into());
    }
    store
        .write(|d| {
            let project = find(d, &project_id)?;
            add_detail(
                &mut project.time_detail,
                &day,
                detail.unwrap_or_default(),
                hours.unwrap_or_default(),
            );
            *project.time.entry(day).or_default() += seconds.min(900);
            Ok(project.clone())
        })
        .map(|project| {
            use tauri::Emitter;
            let _ = app.emit("project-changed", &project);
        })
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_project_has_no_add_ons_and_saves_each_once() {
        let dir = std::env::temp_dir().join(format!("ava-addons-{}", uuid::Uuid::new_v4()));
        let store = Store::open(dir.join("ava.json")).unwrap();
        let project = new_project(&store, "P".into(), None).unwrap();
        assert_eq!(project.addons, Some(Vec::new()));
        let addons = vec!["railway".to_string(), "memory".to_string(), "railway".to_string()];
        let saved = save_addons(&store, &project.id, addons).unwrap();
        assert_eq!(saved.addons, Some(vec!["railway".to_string(), "memory".to_string()]));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn checks_icons() {
        let icon = |kind: &str, value: &str, color: Option<&str>| crate::store::ServiceIcon {
            kind: kind.into(),
            value: value.into(),
            color: color.map(Into::into),
        };
        assert!(check_icon(&icon("emoji", "🚀", None)).is_ok());
        assert!(check_icon(&icon("symbol", "Rocket", Some("#4cb782"))).is_ok());
        assert!(check_icon(&icon("image", "data:image/png;base64,iVBORw0KGgo=", None)).is_ok());
        assert!(check_icon(&icon("symbol", "Rocket", Some("green"))).is_err());
        assert!(check_icon(&icon("image", "https://example.com/logo.png", None)).is_err());
        assert!(
            check_icon(&icon(
                "image",
                &format!("data:image/png;base64,{}", "A".repeat(ICON_IMAGE_MAX)),
                None
            ))
            .is_err()
        );
        assert!(check_icon(&icon("gif", "x", None)).is_err());
        assert!(check_icon(&icon("emoji", "", None)).is_err());
    }

    #[test]
    fn the_history_keeps_the_last_changes() {
        // A project saved before it had a history loads with an empty one.
        let mut project: Project = serde_json::from_str(r#"{"id":"p","name":"P","createdAt":1}"#).unwrap();
        assert!(project.history.is_empty());
        for n in 0..HISTORY_KEPT + 20 {
            record(&mut project, "renamed", None, Some(format!("P{n}")));
        }
        assert_eq!(project.history.len(), HISTORY_KEPT);
        assert_eq!(project.history.last().unwrap().to.as_deref(), Some("P519"));
        assert_eq!(project.history[0].actor, crate::tasks::YOU);
    }

    #[test]
    fn breaks_time_down_and_keeps_a_quarter() {
        let mut detail = std::collections::BTreeMap::new();
        let spent = |file: &str, branch: Option<&str>| super::TimeSpent {
            file: file.into(),
            language: "Rust".into(),
            branch: branch.map(Into::into),
            seconds: 60,
        };
        super::add_detail(
            &mut detail,
            "2026-12-09",
            vec![spent("a.rs", Some("main")), spent("b.rs", None)],
            std::collections::BTreeMap::from([("14".to_owned(), 120), ("99".to_owned(), 5)]),
        );
        let day = &detail["2026-12-09"];
        assert_eq!(day.languages["Rust"], 120);
        assert_eq!(day.hours.len(), 1, "a bad hour is dropped");
        assert_eq!(day.files["a.rs"], 60);
        assert_eq!(day.branches.len(), 1);
        for n in 0..100 {
            super::add_detail(
                &mut detail,
                &format!("2026-01-{n:03}"),
                vec![spent("a.rs", None)],
                Default::default(),
            );
        }
        assert_eq!(detail.len(), super::DETAIL_DAYS);
        assert!(detail.contains_key("2026-12-09"), "the newest days stay");
    }

    #[test]
    fn makes_folder_names() {
        assert_eq!(slug("Les Ongles de Caro"), "les-ongles-de-caro");
        assert_eq!(slug("  AVA Code! "), "ava-code");
        assert_eq!(slug("Été 2026"), "ete-2026");
        let root = std::env::temp_dir().join(format!("ava-new-{}", std::process::id()));
        let a = new_folder(&root, "My App", true).unwrap();
        let b = new_folder(&root, "My App", true).unwrap();
        assert!(a.ends_with("my-app") && b.ends_with("my-app-2"));
        assert!(a.join(".git").is_dir());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
