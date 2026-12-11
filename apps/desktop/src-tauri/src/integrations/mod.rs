//! Integrations: connections to the services (Railway, Linear, Vercel…) that AVA, the agents and Hermes use, made once
//! for every project or for one (whose own keys win there). A connection is its keys and nothing else: they live in the
//! login keychain, never in `ava.json`, which keeps only which integrations there are and the names of their keys.
//! AVA's terminals get the keys a project resolves to (`env`). The MCP servers the integrations offer are a project's
//! choice, in its MCP tab (`servers.rs`), and Hermes's, in its own (`hermes.rs`).

pub(crate) mod catalog;
pub(crate) mod hermes;
pub(crate) mod servers;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The keychain item's service: one item per scope and key.
#[cfg(target_os = "macos")]
const SERVICE: &str = "AVA Code integrations";

/// The keychain account of the integrations connected for every project.
const GLOBAL: &str = "*";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Integration {
    /// Its id in the catalog (`railway`).
    pub id: String,
    /// The environment variables it sets, whose values are in the keychain.
    #[serde(default)]
    pub keys: Vec<String>,
}

/// Where an integration that applies to a project comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    /// Connected for every project; the project has none of its own.
    Inherited,
    /// The project's own, over a global one.
    Override,
    /// The project's own; there is no global one.
    Project,
}

/// An integration that applies to a project.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    pub id: String,
    pub keys: Vec<String>,
    pub source: Source,
}

impl Resolved {
    /// The keychain account its keys are under.
    fn owner<'a>(&self, project_id: &'a str) -> &'a str {
        if self.source == Source::Inherited {
            GLOBAL
        } else {
            project_id
        }
    }
}

fn account(owner: &str, key: &str) -> String {
    format!("{owner}:{key}")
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

/// The catalog's own check: a key is an environment variable's name.
#[cfg(test)]
fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !key.starts_with(|c: char| c.is_ascii_digit())
}

#[cfg(test)]
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The integrations that apply to a project: every global one, unless the project has its own, and the project's own.
pub(crate) fn resolve(data: &Data, project_id: &str) -> Vec<Resolved> {
    let own = data
        .projects
        .iter()
        .find(|p| p.id == project_id)
        .map(|p| p.integrations.as_slice())
        .unwrap_or_default();
    let mut out: Vec<Resolved> = data
        .integrations
        .iter()
        .filter(|g| !own.iter().any(|o| o.id == g.id))
        .map(|g| Resolved {
            id: g.id.clone(),
            keys: g.keys.clone(),
            source: Source::Inherited,
        })
        .collect();
    out.extend(own.iter().map(|o| Resolved {
        id: o.id.clone(),
        keys: o.keys.clone(),
        source: if data.integrations.iter().any(|g| g.id == o.id) {
            Source::Override
        } else {
            Source::Project
        },
    }));
    out
}

/// The keys a project resolves to, for its terminals: an agent started there, or a CLI, finds them.
pub(crate) fn env(store: &Store, project_id: &str) -> Vec<(String, Option<String>)> {
    let resolved = store.read(|d| resolve(d, project_id));
    let mut vars = BTreeMap::new();
    for integration in &resolved {
        for key in &integration.keys {
            if let Some(value) = keychain_get(&account(integration.owner(project_id), key)) {
                vars.insert(key.clone(), value);
            }
        }
    }
    vars.into_iter().map(|(key, value)| (key, Some(value))).collect()
}

/// A key of an integration: as the project `prefer` picks resolves it, else the global one, else any project's.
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
    preferred
        .into_iter()
        .map(|(_, id)| id)
        .chain(global.then(|| GLOBAL.to_owned()))
        .chain(others.into_iter().map(|(_, id)| id))
        .find_map(|owner| keychain_get(&account(&owner, key)))
}

/// A global key's value, for Hermes.
pub(crate) fn global_value(key: &str) -> Option<String> {
    keychain_get(&account(GLOBAL, key))
}

/// The scope's integrations as `change` leaves them, saved; the UI is told.
fn save(
    app: &AppHandle,
    store: &Store,
    project_id: Option<&str>,
    change: impl FnOnce(&mut Vec<Integration>),
) -> Result<Vec<Integration>> {
    match project_id {
        None => {
            let list = store.write(|d| {
                change(&mut d.integrations);
                Ok(d.integrations.clone())
            })?;
            let _ = app.emit("integrations-changed", &list);
            Ok(list)
        }
        Some(project_id) => {
            let project = store.write(|d| {
                let project = crate::projects::find(d, project_id)?;
                change(&mut project.integrations);
                Ok(project.clone())
            })?;
            let _ = app.emit("project-changed", &project);
            Ok(project.integrations)
        }
    }
}

fn scope_list(store: &Store, project_id: Option<&str>) -> Result<Vec<Integration>> {
    match project_id {
        None => Ok(store.read(|d| d.integrations.clone())),
        Some(id) => Ok(crate::skills::project(store, id)?.integrations),
    }
}

/// The integrations connected for every project.
#[tauri::command]
pub fn integrations_global(store: State<'_, Store>) -> Vec<Integration> {
    store.read(|d| d.integrations.clone())
}

/// The integrations that apply to a project, with where each comes from.
#[tauri::command]
pub fn integrations_resolved(store: State<'_, Store>, project_id: String) -> Vec<Resolved> {
    store.read(|d| resolve(d, &project_id))
}

/// Connects an integration for a project, or for every project without one; or updates its keys (an empty value keeps
/// the one saved). Gives back the scope's integrations. A global key that changes reaches Hermes too, where it has it.
#[tauri::command]
pub async fn integration_connect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: Option<String>,
    id: String,
    keys: BTreeMap<String, String>,
) -> Result<Vec<Integration>> {
    let entry = catalog::get(&id).ok_or_else(|| format!("{id} is not an integration."))?;
    for name in keys.keys() {
        if !entry.keys.iter().any(|k| &k.name == name) {
            return Err(format!("{name} is not a key of {}.", entry.name));
        }
    }
    let owner = project_id.clone().unwrap_or_else(|| GLOBAL.to_owned());
    let had = scope_list(&store, project_id.as_deref())?
        .into_iter()
        .find(|i| i.id == id);
    for (name, value) in &keys {
        let value = value.trim();
        if !value.is_empty() {
            keychain_set(&account(&owner, name), value)?;
        } else if keychain_get(&account(&owner, name)).is_none() {
            return Err(format!("Paste {name}."));
        }
    }
    let names: Vec<String> = keys.keys().cloned().collect();
    for old in had.iter().flat_map(|i| &i.keys).filter(|k| !names.contains(k)) {
        keychain_delete(&account(&owner, old));
    }
    let integration = Integration {
        id: id.clone(),
        keys: names,
    };
    let list = save(&app, &store, project_id.as_deref(), |list| {
        match list.iter_mut().find(|i| i.id == id) {
            Some(existing) => *existing = integration,
            None => list.push(integration),
        }
    })?;
    if project_id.is_none() {
        hermes::sync(&app, &id).await;
    }
    Ok(list)
}

/// Takes an integration away, from a project ("Revert to global" when a global one exists) or from every project: its
/// keys leave the keychain, and the servers AVA wrote for it leave the projects it no longer applies to, and Hermes.
#[tauri::command]
pub async fn integration_disconnect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: Option<String>,
    id: String,
) -> Result<Vec<Integration>> {
    let list = scope_list(&store, project_id.as_deref())?;
    let Some(had) = list.iter().find(|i| i.id == id).cloned() else {
        return Ok(list);
    };
    // The projects it stops applying to.
    let gone: Vec<String> = store.read(|d| match &project_id {
        Some(_) if d.integrations.iter().any(|g| g.id == id) => Vec::new(),
        Some(project) => vec![project.clone()],
        None => d
            .projects
            .iter()
            .filter(|p| !p.integrations.iter().any(|i| i.id == id))
            .map(|p| p.id.clone())
            .collect(),
    });
    servers::forget(&store, &gone, &id)?;
    let owner = project_id.clone().unwrap_or_else(|| GLOBAL.to_owned());
    for key in &had.keys {
        keychain_delete(&account(&owner, key));
    }
    let list = save(&app, &store, project_id.as_deref(), |list| list.retain(|i| i.id != id))?;
    if project_id.is_none() {
        hermes::sync(&app, &id).await;
    }
    Ok(list)
}

/// A key's value, once the Mac's owner has said so (Touch ID or the password). `None` when they cancel. In a project,
/// an inherited key is the global one.
#[tauri::command]
pub async fn integration_reveal(
    store: State<'_, Store>,
    project_id: Option<String>,
    id: String,
    key: String,
) -> Result<Option<String>> {
    let owner = match &project_id {
        None => {
            let known = store.read(|d| d.integrations.iter().any(|i| i.id == id && i.keys.contains(&key)));
            known.then(|| GLOBAL.to_owned())
        }
        Some(project) => store.read(|d| {
            resolve(d, project)
                .into_iter()
                .find(|r| r.id == id && r.keys.contains(&key))
                .map(|r| r.owner(project).to_owned())
        }),
    }
    .ok_or_else(|| format!("{key} is not saved."))?;
    let reason = format!("show {key}");
    if !crate::github::blocking(move || Ok(owner_present(&reason))).await? {
        return Ok(None);
    }
    Ok(keychain_get(&account(&owner, &key)))
}

/// Once: takes out of Claude Code's user-scope servers those that 0.4.0-exp.21 to exp.24 wrote for global integrations
/// (an integration's server is now added per project, from its MCP tab). Only entries as AVA wrote them go; a server
/// of the user's own under the same name stays. Blocks: run it off the main thread.
pub(crate) fn forget_claude_servers(store: &Store) {
    if store.read(|d| d.claude_servers_migrated) {
        return;
    }
    let ids: Vec<String> = store.read(|d| d.integrations.iter().map(|i| i.id.clone()).collect());
    let Ok((program, env)) = crate::agents::active_launch(store, crate::agents::AgentKind::Claude) else {
        return;
    };
    let config = env
        .iter()
        .find(|(k, _)| k == "CLAUDE_CONFIG_DIR")
        .and_then(|(_, v)| v.as_deref())
        .map_or_else(
            || crate::agents::home().join(".claude.json"),
            |dir| std::path::Path::new(dir).join(".claude.json"),
        );
    let servers: serde_json::Map<String, serde_json::Value> = std::fs::read(&config)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|v| v.get("mcpServers").and_then(|s| s.as_object()).cloned())
        .unwrap_or_default();
    for id in ids {
        let (Some(entry), Some(value)) = (catalog::get(&id), servers.get(&id)) else {
            continue;
        };
        if !servers::is_ours(entry, value) {
            continue;
        }
        let mut command = std::process::Command::new(&program);
        command.args(["mcp", "remove", "--scope", "user", &id]);
        for (key, value) in &env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        let _ = command.output();
    }
    let _ = store.write(|d| {
        d.claude_servers_migrated = true;
        Ok::<_, String>(())
    });
}

/// Asks macOS whether the Mac's owner is there: Touch ID, else the password. Blocks until they answer.
#[cfg(target_os = "macos")]
fn owner_present(reason: &str) -> bool {
    use std::sync::mpsc;

    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};

    let (tx, rx) = mpsc::channel();
    // SAFETY: LAContext is used on this thread only; the reply block runs on a queue of the system's and only sends
    // on a channel.
    unsafe {
        let context = LAContext::new();
        let reply = RcBlock::new(move |ok: Bool, _error: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        context.evaluatePolicy_localizedReason_reply(
            LAPolicy::DeviceOwnerAuthentication,
            &NSString::from_str(reason),
            &reply,
        );
        let answer = rx.recv().unwrap_or(false);
        drop(context);
        answer
    }
}

#[cfg(not(target_os = "macos"))]
fn owner_present(_: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data(global: &[&str], own: &[&str]) -> Data {
        let mut data = Data {
            integrations: global
                .iter()
                .map(|id| Integration {
                    id: (*id).into(),
                    keys: vec![format!("{}_KEY", id.to_uppercase())],
                })
                .collect(),
            ..Data::default()
        };
        let mut project: Project =
            serde_json::from_value(serde_json::json!({ "id": "p1", "name": "AVA Code", "createdAt": 0 })).unwrap();
        project.integrations = own
            .iter()
            .map(|id| Integration {
                id: (*id).into(),
                keys: vec!["OWN".into()],
            })
            .collect();
        data.projects.push(project);
        data
    }

    #[test]
    fn resolves_sources() {
        let resolved = resolve(&data(&["linear", "railway"], &["railway", "sentry"]), "p1");
        let source = |id: &str| resolved.iter().find(|r| r.id == id).map(|r| r.source);
        assert_eq!(source("linear"), Some(Source::Inherited));
        assert_eq!(source("railway"), Some(Source::Override));
        assert_eq!(source("sentry"), Some(Source::Project));
        assert_eq!(resolved.len(), 3);
        // An override has the project's keys only.
        let railway = resolved.iter().find(|r| r.id == "railway").unwrap();
        assert_eq!(railway.keys, vec!["OWN".to_owned()]);
        assert_eq!(railway.owner("p1"), "p1");
        assert_eq!(resolved.iter().find(|r| r.id == "linear").unwrap().owner("p1"), GLOBAL);
        // Another project gets the global ones only.
        assert_eq!(resolve(&data(&["linear"], &["sentry"]), "elsewhere").len(), 1);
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
