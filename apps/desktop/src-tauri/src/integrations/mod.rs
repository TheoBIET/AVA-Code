//! Integrations: connections to the services (Railway, Linear, Vercel…) that AVA and the agents use, made once
//! for every project or for one (whose own keys win there). A connection is its keys and nothing else: they live in
//! `~/.ava/config.json` (readable by the user only), never in `ava.json`, which keeps only which integrations there are
//! and the names of their keys. Keys saved in the macOS keychain by older versions move to the file the first time
//! they are read, so the keychain no longer asks for the password in every terminal.
//! AVA's terminals get the keys a project resolves to (`env`). The MCP servers the integrations offer are a project's
//! choice, in its MCP tab (`servers.rs`).

pub(crate) mod catalog;
pub(crate) mod servers;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::logging::LogErr;
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The keychain item's service older versions kept the keys under: one item per scope and key.
#[cfg(target_os = "macos")]
const SERVICE: &str = "AVA Code integrations";

/// The scope of the integrations connected for every project.
const GLOBAL: &str = "*";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Integration {
    /// Its id in the catalog (`railway`).
    pub id: String,
    /// The environment variables it sets, whose values are in `~/.ava/config.json`.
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
    /// The scope its keys are under.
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

/// `~/.ava/config.json`: the integrations' keys, by `scope:key`.
fn config_path() -> std::path::PathBuf {
    let home = std::env::var_os("HOME").map_or_else(|| std::path::PathBuf::from("/"), std::path::PathBuf::from);
    home.join(".ava").join("config.json")
}

/// One writer at a time: reading, changing and writing the file is one step.
static CONFIG: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Default, Serialize, Deserialize)]
struct Config {
    /// `scope:key` → the key's value.
    #[serde(default)]
    integrations: BTreeMap<String, String>,
    /// Whatever else the file holds, kept as it is.
    #[serde(flatten)]
    other: BTreeMap<String, serde_json::Value>,
}

fn read_config(path: &std::path::Path) -> Config {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

/// Writes the file for the user's eyes only (a 0700 folder, a 0600 file), through a temporary file.
fn write_config(path: &std::path::Path, config: &Config) -> Result<()> {
    let fail = |e: std::io::Error| format!("Could not save the key in {}: {e}", path.display());
    let dir = path.parent().ok_or("No folder for the config file.")?;
    std::fs::create_dir_all(dir).map_err(fail)?;
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, text).map_err(fail)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(fail)?;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600)).map_err(fail)?;
    }
    std::fs::rename(&temp, path).map_err(fail)
}

fn file_set(path: &std::path::Path, account: &str, secret: &str) -> Result<()> {
    let _lock = CONFIG.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut config = read_config(path);
    config.integrations.insert(account.to_owned(), secret.to_owned());
    write_config(path, &config)
}

fn file_get(path: &std::path::Path, account: &str) -> Option<String> {
    let _lock = CONFIG.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    read_config(path).integrations.get(account).cloned()
}

fn file_delete(path: &std::path::Path, account: &str) {
    let _lock = CONFIG.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut config = read_config(path);
    if config.integrations.remove(account).is_some() {
        write_config(path, &config).log_err("could not remove an integration's key");
    }
}

fn keychain_set(account: &str, secret: &str) -> Result<()> {
    file_set(&config_path(), account, secret)
}

/// The key, from the file; one an older AVA left in the macOS keychain moves to the file on the way.
fn keychain_get(account: &str) -> Option<String> {
    let path = config_path();
    if let Some(value) = file_get(&path, account) {
        return Some(value);
    }
    let old = old_keychain_take(account)?;
    file_set(&path, account, &old).log_err("could not move an integration's key out of the keychain");
    Some(old)
}

fn keychain_delete(account: &str) {
    file_delete(&config_path(), account);
    old_keychain_delete(account);
}

/// A secret of AVA's own kept with the integrations' keys, under a name no integration uses (a project's metrics
/// sources' tokens and passwords: `metrics/<project>[/<source>]`). Never in `ava.json`, never given to terminals.
pub(crate) fn secret_set(name: &str, secret: &str) -> Result<()> {
    keychain_set(name, secret)
}

pub(crate) fn secret_get(name: &str) -> Option<String> {
    file_get(&config_path(), name)
}

pub(crate) fn secret_delete(name: &str) {
    file_delete(&config_path(), name);
}

/// Takes a key out of the keychain older versions used: its value, and the item deleted.
#[cfg(target_os = "macos")]
fn old_keychain_take(account: &str) -> Option<String> {
    let bytes = security_framework::passwords::get_generic_password(SERVICE, account).ok()?;
    let _ = security_framework::passwords::delete_generic_password(SERVICE, account);
    String::from_utf8(bytes).ok()
}

#[cfg(not(target_os = "macos"))]
fn old_keychain_take(_: &str) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
fn old_keychain_delete(account: &str) {
    let _ = security_framework::passwords::delete_generic_password(SERVICE, account);
}

#[cfg(not(target_os = "macos"))]
fn old_keychain_delete(_: &str) {}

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

/// A key of an integration as a project resolves it, like its terminals: its own, else the global one.
pub(crate) fn resolved_key(store: &Store, project_id: &str, id: &str, key: &str) -> Option<String> {
    let owner = store.read(|d| {
        resolve(d, project_id)
            .into_iter()
            .find(|r| r.id == id && r.keys.iter().any(|k| k == key))
            .map(|r| r.owner(project_id).to_owned())
    })?;
    keychain_get(&account(&owner, key))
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
/// the one saved). Gives back the scope's integrations.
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
    Ok(list)
}

/// Takes an integration away, from a project ("Revert to global" when a global one exists) or from every project: its
/// keys leave the config file, and the servers AVA wrote for it leave the projects it no longer applies to.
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
        let mut command = crate::wsl::Command::new(&program);
        command.args(["mcp", "remove", "--scope", "user", &id]);
        for (key, value) in &env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        // Best effort: the server may not be in Claude Code's list.
        let _ = command.output();
    }
    let saved = store.write(|d| {
        d.claude_servers_migrated = true;
        Ok::<_, String>(())
    });
    saved.log_err("could not save the MCP servers' migration");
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
    #[test]
    fn keys_live_in_a_private_file() {
        let dir = std::env::temp_dir().join(format!("ava-config-{}", std::process::id()));
        let path = dir.join(".ava").join("config.json");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("unrelated"), "x").unwrap();
        super::file_set(&path, "*:RAILWAY_TOKEN", "secret").unwrap();
        super::file_set(&path, "p1:LINEAR_API_KEY", "lin").unwrap();
        assert_eq!(super::file_get(&path, "*:RAILWAY_TOKEN").as_deref(), Some("secret"));
        super::file_delete(&path, "*:RAILWAY_TOKEN");
        assert_eq!(super::file_get(&path, "*:RAILWAY_TOKEN"), None);
        assert_eq!(super::file_get(&path, "p1:LINEAR_API_KEY").as_deref(), Some("lin"));
        // Other settings in the file stay.
        let mut text: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        text["theme"] = serde_json::json!("dark");
        std::fs::write(&path, text.to_string()).unwrap();
        super::file_set(&path, "*:X", "y").unwrap();
        let back: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(back["theme"], "dark");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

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
