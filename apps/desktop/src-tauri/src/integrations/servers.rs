//! The MCP servers a project's integrations offer, in its MCP tab: added to the folder's `.mcp.json` under the
//! integration's id, each key as `${KEY}` (AVA's terminals carry the keys). When `.mcp.json` is not tracked by git, the
//! project's session worktrees get the same change, and a new session a copy of the file; when it is tracked, a commit
//! carries it to the sessions.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use super::catalog::{self, Entry};
use super::{Result, Source, resolve};
use crate::logging::LogErr;
use crate::store::{Project, Store};

const FILE: &str = ".mcp.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ServerState {
    /// Not in `.mcp.json`: Add puts it there.
    Available,
    /// In `.mcp.json` as AVA writes it.
    Added,
    /// Another entry of `.mcp.json` (`name`) runs the same server.
    Foreign { name: String },
    /// `.mcp.json` runs this service's server (`name`) but the integration is not connected for this project.
    Unconnected { name: String },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationServer {
    pub id: String,
    /// Where the integration comes from; `None` for one that is not connected.
    pub source: Option<Source>,
    pub state: ServerState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationServers {
    pub servers: Vec<IntegrationServer>,
    /// `.mcp.json` is tracked by git: sessions get a change once it is committed.
    pub tracked: bool,
}

/// Whether `entry` is the one AVA writes for `catalog` (the same URL, or the same command line).
pub(crate) fn is_ours(catalog: &Entry, entry: &Value) -> bool {
    let Some(ours) = catalog.mcp_entry() else {
        return false;
    };
    let same = |field: &str| ours.get(field).is_some() && ours.get(field) == entry.get(field);
    same("url") || (same("command") && same("args"))
}

/// The states of the servers, from `.mcp.json`'s entries and the integrations that apply.
fn states(
    entries: &serde_json::Map<String, Value>,
    resolved: &[super::Resolved],
    dismissed: &[String],
) -> Vec<IntegrationServer> {
    let mut out = Vec::new();
    for entry in catalog::all().iter().filter(|e| e.server.is_some()) {
        let applied = resolved.iter().find(|r| r.id == entry.id);
        let own = entries.get(&entry.id).filter(|v| is_ours(entry, v)).is_some();
        let other = entries
            .iter()
            .find(|(name, value)| !(*name == &entry.id && is_ours(entry, value)) && entry.matches(value))
            .map(|(name, _)| name.clone());
        let state = match (applied, own, other) {
            (Some(_), true, _) => ServerState::Added,
            (Some(_), false, Some(name)) => ServerState::Foreign { name },
            (Some(_), false, None) => ServerState::Available,
            (None, _, Some(name)) if !dismissed.contains(&entry.id) => ServerState::Unconnected { name },
            _ => continue,
        };
        out.push(IntegrationServer {
            id: entry.id.clone(),
            source: applied.map(|r| r.source),
            state,
        });
    }
    out
}

fn tracked(dir: &Path) -> bool {
    crate::wsl::Command::new("git")
        .args(["ls-files", "--error-unmatch", FILE])
        .current_dir(dir)
        .output()
        .is_ok_and(|o| o.status.success())
}

/// The project's session worktrees that exist on disk, and its multi-repo sessions' folders (where their agents start).
fn worktrees(project: &Project) -> Vec<PathBuf> {
    project
        .sessions
        .iter()
        .map(|s| PathBuf::from(&s.path))
        .chain(project.session_groups.iter().map(|g| PathBuf::from(&g.path)))
        .filter(|p| p.is_dir())
        .collect()
}

/// The folders a change goes to: the project's, and its worktrees' when `.mcp.json` is not tracked there.
fn targets(project: &Project) -> Result<Vec<PathBuf>> {
    let dir = crate::skills::folder(project)?;
    let mut out = vec![dir.clone()];
    if !tracked(&dir) {
        out.extend(worktrees(project).into_iter().filter(|w| !tracked(w)));
    }
    Ok(out)
}

/// The integration servers of a project, for its MCP tab.
#[tauri::command]
pub fn integration_servers(store: State<'_, Store>, project_id: String) -> Result<IntegrationServers> {
    let project = crate::skills::project(&store, &project_id)?;
    let resolved = store.read(|d| resolve(d, &project_id));
    let Ok(dir) = crate::skills::folder(&project) else {
        return Ok(IntegrationServers {
            servers: states(&serde_json::Map::new(), &resolved, &project.dismissed_integrations),
            tracked: false,
        });
    };
    let entries = crate::mcp::entries(&dir)?;
    Ok(IntegrationServers {
        servers: states(&entries, &resolved, &project.dismissed_integrations),
        tracked: tracked(&dir),
    })
}

/// Adds an integration's server to the project; `replace` names an entry running the same server, taken out.
#[tauri::command]
pub fn integration_server_add(
    store: State<'_, Store>,
    project_id: String,
    id: String,
    replace: Option<String>,
) -> Result<()> {
    let entry = catalog::get(&id).ok_or_else(|| format!("{id} is not an integration."))?;
    let config = entry
        .mcp_entry()
        .ok_or_else(|| format!("{} has no MCP server.", entry.name))?;
    let applies = store.read(|d| resolve(d, &project_id).iter().any(|r| r.id == id));
    if !applies {
        return Err(format!("Connect {} first.", entry.name));
    }
    let project = crate::skills::project(&store, &project_id)?;
    for dir in targets(&project)? {
        // A broken file stops here, before anything is written.
        crate::mcp::entries(&dir)?;
        if let Some(name) = &replace {
            crate::mcp::take(&dir, name)?;
        }
        crate::mcp::put(&dir, &id, config.clone())?;
    }
    Ok(())
}

/// Takes an integration's server out of the project.
#[tauri::command]
pub fn integration_server_remove(store: State<'_, Store>, project_id: String, id: String) -> Result<()> {
    let project = crate::skills::project(&store, &project_id)?;
    for dir in targets(&project)? {
        crate::mcp::take(&dir, &id)?;
    }
    Ok(())
}

/// Stops telling the project that its `.mcp.json` runs a service it has not connected.
#[tauri::command]
pub fn integration_dismiss(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    id: String,
) -> Result<()> {
    use tauri::Emitter;
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        if !project.dismissed_integrations.contains(&id) {
            project.dismissed_integrations.push(id.clone());
        }
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(())
}

/// Takes the servers AVA wrote for an integration out of projects it no longer applies to.
pub(crate) fn forget(store: &Store, project_ids: &[String], id: &str) -> Result<()> {
    let Some(entry) = catalog::get(id) else {
        return Ok(());
    };
    let projects: Vec<Project> = store.read(|d| {
        d.projects
            .iter()
            .filter(|p| project_ids.contains(&p.id))
            .cloned()
            .collect()
    });
    for project in projects {
        let Ok(dirs) = targets(&project) else {
            continue;
        };
        for dir in dirs {
            let ours = crate::mcp::entries(&dir)
                .ok()
                .and_then(|e| e.get(id).cloned())
                .is_some_and(|v| is_ours(entry, &v));
            if ours {
                crate::mcp::take(&dir, id)?;
            }
        }
    }
    Ok(())
}

/// A new session's worktree gets the project's `.mcp.json` when git does not carry it, and OpenCode's and Kilo's
/// project config (their providers, an internal LLM's included) likewise.
pub(crate) fn copy_untracked(root: &Path, worktree: &Path) {
    let file = root.join(FILE);
    if file.is_file() && !tracked(root) && !worktree.join(FILE).exists() {
        std::fs::copy(&file, worktree.join(FILE)).log_err(format!("could not copy {FILE} to the session"));
    }
    crate::opencode::copy_project_config(root, worktree);
}

/// What Codex is told when AVA launches it in the project: the integration servers added to its `.mcp.json`
/// (Codex does not read that file), each key read from the terminal's environment.
pub(crate) fn codex_args(project: &Project) -> Vec<String> {
    let Ok(dir) = crate::skills::folder(project) else {
        return Vec::new();
    };
    let Ok(entries) = crate::mcp::entries(&dir) else {
        return Vec::new();
    };
    let mut args = Vec::new();
    for (id, value) in &entries {
        let Some(entry) = catalog::get(id).filter(|e| is_ours(e, value)) else {
            continue;
        };
        let mut set = |field: &str, toml: String| {
            args.push("-c".to_owned());
            args.push(format!("mcp_servers.{id}.{field}={toml}"));
        };
        match &entry.server {
            Some(catalog::Server::Remote { url, format, .. }) => {
                set("url", toml_string(url));
                if let (Some(format), Some(key)) = (format, entry.keys.first())
                    && format == "Bearer {KEY}"
                {
                    set("bearer_token_env_var", toml_string(&key.name));
                }
            }
            Some(catalog::Server::Local {
                command,
                args: list,
                env,
            }) => {
                set("command", toml_string(command));
                set("args", toml_list(list));
                if !env.is_empty() {
                    set("env_vars", toml_list(env));
                }
            }
            None => {}
        }
    }
    args
}

fn toml_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_default()
}

fn toml_list(items: &[String]) -> String {
    format!(
        "[{}]",
        items.iter().map(|i| toml_string(i)).collect::<Vec<_>>().join(", ")
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn resolved(ids: &[&str]) -> Vec<super::super::Resolved> {
        ids.iter()
            .map(|id| super::super::Resolved {
                id: (*id).into(),
                keys: vec![],
                source: Source::Inherited,
            })
            .collect()
    }

    fn state<'a>(list: &'a [IntegrationServer], id: &str) -> Option<&'a ServerState> {
        list.iter().find(|s| s.id == id).map(|s| &s.state)
    }

    #[test]
    fn tells_added_foreign_and_unconnected() {
        let linear = catalog::get("linear").unwrap().mcp_entry().unwrap();
        let entries = json!({
            "linear": linear,
            "railway-mcp-server": { "command": "npx", "args": ["-y", "@railway/mcp-server"] },
            "sentry": { "command": "npx", "args": ["-y", "@sentry/mcp-server"] },
            "shadcn": { "command": "npx", "args": ["shadcn@latest", "mcp"] },
        });
        let entries = entries.as_object().unwrap();
        let list = states(entries, &resolved(&["linear", "railway", "neon"]), &[]);
        assert_eq!(state(&list, "linear"), Some(&ServerState::Added));
        assert_eq!(
            state(&list, "railway"),
            Some(&ServerState::Foreign {
                name: "railway-mcp-server".into()
            })
        );
        assert_eq!(state(&list, "neon"), Some(&ServerState::Available));
        assert_eq!(
            state(&list, "sentry"),
            Some(&ServerState::Unconnected { name: "sentry".into() })
        );
        assert_eq!(state(&list, "notion"), None);
        // Dismissed: no more word about it.
        let list = states(entries, &resolved(&["linear"]), &["sentry".into()]);
        assert_eq!(state(&list, "sentry"), None);
    }

    #[test]
    fn writes_and_takes_back_in_a_folder() {
        let dir = std::env::temp_dir().join(format!("ava-integrations-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let linear = catalog::get("linear").unwrap();
        crate::mcp::put(&dir, "linear", linear.mcp_entry().unwrap()).unwrap();
        let entries = crate::mcp::entries(&dir).unwrap();
        assert!(is_ours(linear, &entries["linear"]));
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(text.contains("${LINEAR_API_KEY}"));
        crate::mcp::take(&dir, "linear").unwrap();
        assert!(crate::mcp::entries(&dir).unwrap().is_empty());
        // A broken file is reported, never overwritten.
        std::fs::write(dir.join(FILE), "{ nope").unwrap();
        assert!(crate::mcp::entries(&dir).is_err());
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), "{ nope");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tells_codex() {
        let dir = std::env::temp_dir().join(format!("ava-integrations-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::mcp::put(&dir, "linear", catalog::get("linear").unwrap().mcp_entry().unwrap()).unwrap();
        crate::mcp::put(&dir, "sentry", catalog::get("sentry").unwrap().mcp_entry().unwrap()).unwrap();
        let mut project: Project = serde_json::from_value(json!({ "id": "p", "name": "P", "createdAt": 0 })).unwrap();
        project.path = Some(dir.to_string_lossy().into_owned());
        let args = codex_args(&project).join(" ");
        assert!(args.contains(r#"mcp_servers.linear.url="https://mcp.linear.app/mcp""#));
        assert!(args.contains(r#"mcp_servers.linear.bearer_token_env_var="LINEAR_API_KEY""#));
        assert!(args.contains(r#"mcp_servers.sentry.env_vars=["SENTRY_AUTH_TOKEN"]"#));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
