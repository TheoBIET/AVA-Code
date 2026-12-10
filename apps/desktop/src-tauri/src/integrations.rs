//! Integrations: the services (Railway, Supabase, Linear…) the agents, Hermes and AVA itself use, connected once, for
//! every project or for one (whose own keys win). Their keys live in the login keychain, never in `ava.json`, which
//! keeps only which integrations there are and the names of their keys. AVA puts the keys in the environment of the
//! terminals, writes the integration's MCP server with `${KEY}` in place of each key (into the folder's `.mcp.json` for
//! a project, into Claude Code's own servers for every project), and gives Hermes the same keys (in its `.env`, named
//! for the project when it is one's) and the same server. The catalog, with what each one needs, is the UI's.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The keychain item's service: one item per project and key.
const SERVICE: &str = "AVA Code integrations";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Integration {
    /// Its id in the catalog (`railway`).
    pub id: String,
    /// The environment variables it sets, whose values are in the keychain.
    #[serde(default)]
    pub keys: Vec<String>,
    /// Its MCP server is in the folder's `.mcp.json`, under its id.
    #[serde(default)]
    pub server: bool,
    /// The Hermes install it was given to (`docker:ava-hermes`).
    #[serde(default)]
    pub hermes: Option<String>,
}

fn account(project_id: &str, key: &str) -> String {
    format!("{project_id}:{key}")
}

#[cfg(target_os = "macos")]
fn keychain_set(account: &str, secret: &str) -> Result<()> {
    security_framework::passwords::set_generic_password(SERVICE, account, secret.as_bytes())
        .map_err(|e| format!("Could not save the key in the keychain: {e}"))
}

#[cfg(target_os = "macos")]
fn keychain_get(account: &str) -> Option<String> {
    let bytes = security_framework::passwords::get_generic_password(SERVICE, account).ok()?;
    String::from_utf8(bytes).ok()
}

#[cfg(target_os = "macos")]
fn keychain_delete(account: &str) {
    let _ = security_framework::passwords::delete_generic_password(SERVICE, account);
}

#[cfg(not(target_os = "macos"))]
fn keychain_set(_: &str, _: &str) -> Result<()> {
    Err("Integrations keep their keys in the macOS keychain.".into())
}

#[cfg(not(target_os = "macos"))]
fn keychain_get(_: &str) -> Option<String> {
    None
}

#[cfg(not(target_os = "macos"))]
fn keychain_delete(_: &str) {}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !key.starts_with(|c: char| c.is_ascii_digit())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Where an integration is connected: for every project, or for one, whose own key wins over the global one.
enum Scope {
    All,
    Project(Box<Project>),
}

impl Scope {
    fn load(store: &Store, project_id: Option<&str>) -> Result<Self> {
        match project_id {
            Some(id) => Ok(Self::Project(Box::new(crate::skills::project(store, id)?))),
            None => Ok(Self::All),
        }
    }

    /// The keychain item's account: `*` for every project, else the project's id.
    fn account(&self, key: &str) -> String {
        match self {
            Self::All => account(GLOBAL, key),
            Self::Project(p) => account(&p.id, key),
        }
    }

    /// The key as Hermes reads it: as is for every project, else named for the project (`RAILWAY_API_TOKEN__AVA_CODE`),
    /// so two projects' keys do not collide in its one `.env`.
    fn hermes_name(&self, key: &str) -> String {
        match self {
            Self::All => key.to_owned(),
            Self::Project(p) => format!("{key}__{}", tag(p).to_uppercase()),
        }
    }

    fn hermes_server_name(&self, id: &str) -> String {
        match self {
            Self::All => id.to_owned(),
            Self::Project(p) => format!("{id}-{}", tag(p).replace('_', "-")),
        }
    }

    fn integrations(&self, store: &Store) -> Vec<Integration> {
        match self {
            Self::All => store.read(|d| d.integrations.clone()),
            Self::Project(p) => p.integrations.clone(),
        }
    }

    /// Writes the integration's MCP server: into the folder's `.mcp.json` for a project, into Claude Code's own servers
    /// (user scope) for every project. False when there is nowhere to write it.
    async fn put_server(&self, store: &Store, id: &str, config: &Value) -> Result<bool> {
        match self {
            Self::Project(p) => match crate::skills::folder(p) {
                Ok(dir) => crate::mcp::put(&dir, id, config.clone()).map(|()| true),
                Err(_) => Ok(false),
            },
            Self::All => {
                let Ok(launch) = crate::agents::active_launch(store, crate::agents::AgentKind::Claude) else {
                    return Ok(false);
                };
                let _ = claude(
                    launch.clone(),
                    vec![
                        "mcp".into(),
                        "remove".into(),
                        "--scope".into(),
                        "user".into(),
                        id.into(),
                    ],
                )
                .await;
                claude(
                    launch,
                    vec![
                        "mcp".into(),
                        "add-json".into(),
                        "--scope".into(),
                        "user".into(),
                        id.into(),
                        config.to_string(),
                    ],
                )
                .await
                .map(|()| true)
            }
        }
    }

    async fn take_server(&self, store: &Store, id: &str) -> Result<()> {
        match self {
            Self::Project(p) => match crate::skills::folder(p) {
                Ok(dir) => crate::mcp::take(&dir, id),
                Err(_) => Ok(()),
            },
            Self::All => {
                if let Ok(launch) = crate::agents::active_launch(store, crate::agents::AgentKind::Claude) {
                    let _ = claude(
                        launch,
                        vec![
                            "mcp".into(),
                            "remove".into(),
                            "--scope".into(),
                            "user".into(),
                            id.into(),
                        ],
                    )
                    .await;
                }
                Ok(())
            }
        }
    }

    /// Saves the scope's integrations as `change` leaves them, and tells the UI.
    fn save(
        &self,
        app: &AppHandle,
        store: &Store,
        change: impl FnOnce(&mut Vec<Integration>),
    ) -> Result<Vec<Integration>> {
        match self {
            Self::All => {
                let list = store.write(|d| {
                    change(&mut d.integrations);
                    Ok::<_, String>(d.integrations.clone())
                })?;
                let _ = app.emit("integrations-changed", &list);
                Ok(list)
            }
            Self::Project(p) => {
                let project = store.write(|d| {
                    let project = crate::projects::find(d, &p.id)?;
                    change(&mut project.integrations);
                    Ok::<_, String>(project.clone())
                })?;
                let _ = app.emit("project-changed", &project);
                Ok(project.integrations)
            }
        }
    }
}

/// The keychain account of the integrations connected for every project.
const GLOBAL: &str = "*";

/// Runs Claude Code's CLI with the active account, off the async runtime.
async fn claude(launch: (std::path::PathBuf, Vec<(String, Option<String>)>), args: Vec<String>) -> Result<()> {
    let (program, env) = launch;
    let out = tauri::async_runtime::spawn_blocking(move || {
        let mut command = std::process::Command::new(&program);
        command.args(&args);
        for (key, value) in &env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        command.output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr).to_string() + &String::from_utf8_lossy(&out.stdout);
    Err(said
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("Claude Code refused the server.")
        .trim()
        .to_owned())
}

/// The variables of the integrations, for a project's terminals: those connected for every project, then the
/// project's own, which win. An agent started there, or a CLI, finds its keys.
pub(crate) fn env(store: &Store, project_id: &str) -> Vec<(String, Option<String>)> {
    let (global, own) = store.read(|d| {
        (
            d.integrations.clone(),
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| p.integrations.clone())
                .unwrap_or_default(),
        )
    });
    let mut vars = BTreeMap::new();
    for (owner, list) in [(GLOBAL, &global), (project_id, &own)] {
        for key in list.iter().flat_map(|i| &i.keys) {
            if let Some(value) = keychain_get(&account(owner, key)) {
                vars.insert(key.clone(), value);
            }
        }
    }
    vars.into_iter().map(|(key, value)| (key, Some(value))).collect()
}

/// A key of an integration: from the project `prefer` picks if it has its own, else the one for every project, else any
/// project's.
pub(crate) fn key(store: &Store, id: &str, key: &str, prefer: impl Fn(&Project) -> bool) -> Option<String> {
    let has = |list: &[Integration]| list.iter().any(|i| i.id == id && i.keys.iter().any(|k| k == key));
    let (global, mut owners) = store.read(|d| {
        (
            has(&d.integrations),
            d.projects
                .iter()
                .filter(|p| has(&p.integrations))
                .map(|p| (prefer(p), p.id.clone()))
                .collect::<Vec<_>>(),
        )
    });
    owners.sort_by_key(|(preferred, _)| !preferred);
    let (preferred, others): (Vec<_>, Vec<_>) = owners.into_iter().partition(|(preferred, _)| *preferred);
    let global = global.then(|| GLOBAL.to_owned());
    preferred
        .into_iter()
        .map(|(_, id)| id)
        .chain(global)
        .chain(others.into_iter().map(|(_, id)| id))
        .find_map(|owner| keychain_get(&account(&owner, key)))
}

/// The project's name in ASCII words joined by `_`, for names Hermes accepts.
fn tag(project: &Project) -> String {
    let mut tag = String::new();
    for c in project.name.chars() {
        if c.is_ascii_alphanumeric() {
            tag.push(c.to_ascii_lowercase());
        } else if !tag.is_empty() && !tag.ends_with('_') {
            tag.push('_');
        }
    }
    let tag = tag.trim_end_matches('_');
    if tag.is_empty() {
        "project".to_owned()
    } else {
        tag.to_owned()
    }
}

/// The integration's server as Hermes runs it: each `${KEY}` reads the scope's variable of its `.env`.
fn hermes_server(server: &Value, keys: &[String], scope: &Scope) -> Value {
    let mut text = server.to_string();
    for key in keys {
        text = text.replace(&format!("${{{key}}}"), &format!("${{env:{}}}", scope.hermes_name(key)));
    }
    serde_json::from_str(&text).unwrap_or_else(|_| server.clone())
}

/// The integrations connected for every project.
#[tauri::command]
pub fn integrations_global(store: State<'_, Store>) -> Vec<Integration> {
    store.read(|d| d.integrations.clone())
}

/// Connects an integration, for a project or, without one, for every project; or updates it. Its keys go to the
/// keychain (an empty value keeps the one there), its server to `.mcp.json` (to Claude Code's own servers for every
/// project), and both to Hermes when `hermes` names an install. Gives back the scope's integrations.
#[tauri::command]
pub async fn integration_connect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: Option<String>,
    id: String,
    keys: BTreeMap<String, String>,
    server: Option<Value>,
    hermes: Option<String>,
) -> Result<Vec<Integration>> {
    if !valid_id(&id) {
        return Err(format!("{id} is not an integration."));
    }
    let scope = Scope::load(&store, project_id.as_deref())?;
    for name in keys.keys() {
        if !valid_key(name) {
            return Err(format!("{name} is not a variable name."));
        }
    }
    for (name, value) in &keys {
        let value = value.trim();
        if !value.is_empty() {
            keychain_set(&scope.account(name), value)?;
        } else if keychain_get(&scope.account(name)).is_none() {
            return Err(format!("Paste {name}."));
        }
    }
    let names: Vec<String> = keys.keys().cloned().collect();

    let had = scope.integrations(&store).into_iter().find(|i| i.id == id);
    let wrote_server = match &server {
        Some(config) => scope.put_server(&store, &id, config).await?,
        None => {
            if had.as_ref().is_some_and(|i| i.server) {
                scope.take_server(&store, &id).await?;
            }
            false
        }
    };

    // Hermes: the install it had, if it is no longer given one, loses it.
    let old_hermes = had.as_ref().and_then(|i| i.hermes.clone());
    if let Some(install) = old_hermes.as_ref().filter(|old| hermes.as_ref() != Some(old)) {
        let old_keys = had.as_ref().map(|i| i.keys.clone()).unwrap_or_default();
        unshare(install, &id, &old_keys, &scope).await?;
    }
    if let Some(install) = &hermes {
        let mut values = BTreeMap::new();
        for name in &names {
            if let Some(value) = keychain_get(&scope.account(name)) {
                values.insert(scope.hermes_name(name), value);
            }
        }
        let gone: Vec<String> = had
            .as_ref()
            .map(|i| {
                i.keys
                    .iter()
                    .filter(|k| !names.contains(k))
                    .map(|k| scope.hermes_name(k))
                    .collect()
            })
            .unwrap_or_default();
        let server = server.as_ref().map(|s| hermes_server(s, &names, &scope));
        crate::hermes::share_integration(install, &scope.hermes_server_name(&id), values, gone, server).await?;
    }

    // Keys it no longer has leave the keychain.
    for old in had.iter().flat_map(|i| &i.keys).filter(|k| !names.contains(k)) {
        keychain_delete(&scope.account(old));
    }
    let integration = Integration {
        id: id.clone(),
        keys: names,
        server: wrote_server,
        hermes,
    };
    scope.save(&app, &store, |list| match list.iter_mut().find(|i| i.id == id) {
        Some(existing) => *existing = integration,
        None => list.push(integration),
    })
}

/// Takes an integration away, from a project or from every project: its keys leave the keychain, its server
/// `.mcp.json` (or Claude Code's servers) and Hermes. Gives back the scope's integrations.
#[tauri::command]
pub async fn integration_disconnect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: Option<String>,
    id: String,
) -> Result<Vec<Integration>> {
    let scope = Scope::load(&store, project_id.as_deref())?;
    let list = scope.integrations(&store);
    let Some(had) = list.iter().find(|i| i.id == id).cloned() else {
        return Ok(list);
    };
    if had.server {
        scope.take_server(&store, &id).await?;
    }
    if let Some(install) = &had.hermes {
        unshare(install, &id, &had.keys, &scope).await?;
    }
    for key in &had.keys {
        keychain_delete(&scope.account(key));
    }
    scope.save(&app, &store, |list| list.retain(|i| i.id != id))
}

async fn unshare(install: &str, id: &str, keys: &[String], scope: &Scope) -> Result<()> {
    let gone = keys.iter().map(|k| scope.hermes_name(k)).collect();
    crate::hermes::unshare_integration(install, &scope.hermes_server_name(id), gone).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> Project {
        serde_json::from_value(serde_json::json!({ "id": "p1", "name": name, "createdAt": 0 })).unwrap()
    }

    #[test]
    fn names_keys_for_hermes_by_project() {
        let scope = Scope::Project(Box::new(project("AVA Code")));
        assert_eq!(scope.hermes_name("RAILWAY_API_TOKEN"), "RAILWAY_API_TOKEN__AVA_CODE");
        assert_eq!(scope.hermes_server_name("railway"), "railway-ava-code");
        assert_eq!(
            Scope::Project(Box::new(project("Café & co."))).hermes_name("KEY"),
            "KEY__CAF_CO"
        );
        assert_eq!(Scope::All.hermes_name("KEY"), "KEY");
        assert_eq!(Scope::All.hermes_server_name("railway"), "railway");
        assert_eq!(scope.account("KEY"), "p1:KEY");
        assert_eq!(Scope::All.account("KEY"), "*:KEY");
        let server = serde_json::json!({
            "url": "https://mcp.neon.tech/mcp",
            "headers": { "Authorization": "Bearer ${NEON_API_KEY}" },
        });
        assert_eq!(
            hermes_server(&server, &["NEON_API_KEY".into()], &scope)["headers"]["Authorization"],
            "Bearer ${env:NEON_API_KEY__AVA_CODE}"
        );
    }

    #[test]
    fn checks_names() {
        assert!(valid_key("SUPABASE_ACCESS_TOKEN"));
        assert!(!valid_key("supabase"));
        assert!(!valid_key("1KEY"));
        assert!(valid_id("chrome-devtools"));
        assert!(!valid_id("../x"));
    }
}
