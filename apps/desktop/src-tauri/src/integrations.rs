//! A project's integrations: the services (Railway, Supabase, Linear…) its agents, Hermes and AVA itself use, connected
//! once. Their keys live in the login keychain, never in `ava.json`: the project keeps only which integrations it has
//! and the names of their keys. AVA puts the keys in the environment of the project's terminals, writes the
//! integration's MCP server into the folder's `.mcp.json` with `${KEY}` in place of each key, and gives Hermes the same
//! keys (in its `.env`, named for the project) and the same server. The catalog, with what each one needs, is the UI's.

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

/// The variables of the project's integrations, for its terminals: an agent started there, or a CLI, finds its keys.
pub(crate) fn env(store: &Store, project_id: &str) -> Vec<(String, Option<String>)> {
    let integrations = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.integrations.clone())
            .unwrap_or_default()
    });
    integrations
        .iter()
        .flat_map(|i| &i.keys)
        .filter_map(|key| keychain_get(&account(project_id, key)).map(|value| (key.clone(), Some(value))))
        .collect()
}

/// A key of an integration, from the project `prefer` picks if it has one, else from any project that has it.
pub(crate) fn key(store: &Store, id: &str, key: &str, prefer: impl Fn(&Project) -> bool) -> Option<String> {
    let mut owners = store.read(|d| {
        d.projects
            .iter()
            .filter(|p| {
                p.integrations
                    .iter()
                    .any(|i| i.id == id && i.keys.iter().any(|k| k == key))
            })
            .map(|p| (prefer(p), p.id.clone()))
            .collect::<Vec<_>>()
    });
    owners.sort_by_key(|(preferred, _)| !preferred);
    owners
        .iter()
        .find_map(|(_, project_id)| keychain_get(&account(project_id, key)))
}

/// The keys a project's integration has in the keychain, as Hermes reads them: named for the project
/// (`RAILWAY_API_TOKEN__AVA_CODE`), so two projects' keys do not collide in its one `.env`.
fn hermes_name(key: &str, project: &Project) -> String {
    format!("{key}__{}", tag(project).to_uppercase())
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

/// The integration's server as Hermes runs it: each `${KEY}` reads the project's variable of its `.env`.
fn hermes_server(server: &Value, keys: &[String], project: &Project) -> Value {
    let mut text = server.to_string();
    for key in keys {
        text = text.replace(
            &format!("${{{key}}}"),
            &format!("${{env:{}}}", hermes_name(key, project)),
        );
    }
    serde_json::from_str(&text).unwrap_or_else(|_| server.clone())
}

fn hermes_server_name(id: &str, project: &Project) -> String {
    format!("{id}-{}", tag(project).replace('_', "-"))
}

/// Connects an integration to the project, or updates it: its keys go to the keychain (an empty value keeps the one
/// there), its server to `.mcp.json` when the project has a folder, and both to Hermes when `hermes` names an install.
#[tauri::command]
pub async fn integration_connect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    id: String,
    keys: BTreeMap<String, String>,
    server: Option<Value>,
    hermes: Option<String>,
) -> Result<Project> {
    if !valid_id(&id) {
        return Err(format!("{id} is not an integration."));
    }
    let project = crate::skills::project(&store, &project_id)?;
    for name in keys.keys() {
        if !valid_key(name) {
            return Err(format!("{name} is not a variable name."));
        }
    }
    for (name, value) in &keys {
        let value = value.trim();
        if !value.is_empty() {
            keychain_set(&account(&project_id, name), value)?;
        } else if keychain_get(&account(&project_id, name)).is_none() {
            return Err(format!("Paste {name}."));
        }
    }
    let names: Vec<String> = keys.keys().cloned().collect();

    let had = project.integrations.iter().find(|i| i.id == id).cloned();
    let mut wrote_server = false;
    if let Some(config) = &server {
        if let Ok(dir) = crate::skills::folder(&project) {
            crate::mcp::put(&dir, &id, config.clone())?;
            wrote_server = true;
        }
    } else if had.as_ref().is_some_and(|i| i.server)
        && let Ok(dir) = crate::skills::folder(&project)
    {
        crate::mcp::take(&dir, &id)?;
    }

    // Hermes: the install it had, if it is no longer given one, loses it.
    let old_hermes = had.as_ref().and_then(|i| i.hermes.clone());
    if let Some(install) = old_hermes.as_ref().filter(|old| hermes.as_ref() != Some(old)) {
        let old_keys = had.as_ref().map(|i| i.keys.clone()).unwrap_or_default();
        unshare(install, &id, &old_keys, &project).await?;
    }
    if let Some(install) = &hermes {
        let mut values = BTreeMap::new();
        for name in &names {
            if let Some(value) = keychain_get(&account(&project_id, name)) {
                values.insert(hermes_name(name, &project), value);
            }
        }
        let gone: Vec<String> = had
            .as_ref()
            .map(|i| {
                i.keys
                    .iter()
                    .filter(|k| !names.contains(k))
                    .map(|k| hermes_name(k, &project))
                    .collect()
            })
            .unwrap_or_default();
        let server = server.as_ref().map(|s| hermes_server(s, &names, &project));
        crate::hermes::share_integration(install, &hermes_server_name(&id, &project), values, gone, server).await?;
    }

    // Keys it no longer has leave the keychain.
    for old in had.iter().flat_map(|i| &i.keys).filter(|k| !names.contains(k)) {
        keychain_delete(&account(&project_id, old));
    }
    let integration = Integration {
        id: id.clone(),
        keys: names,
        server: wrote_server,
        hermes,
    };
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        match project.integrations.iter_mut().find(|i| i.id == id) {
            Some(existing) => *existing = integration,
            None => project.integrations.push(integration),
        }
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(project)
}

/// Takes an integration away from the project: its keys leave the keychain, its server `.mcp.json` and Hermes.
#[tauri::command]
pub async fn integration_disconnect(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    id: String,
) -> Result<Project> {
    let project = crate::skills::project(&store, &project_id)?;
    let Some(had) = project.integrations.iter().find(|i| i.id == id).cloned() else {
        return Ok(project);
    };
    if had.server
        && let Ok(dir) = crate::skills::folder(&project)
    {
        crate::mcp::take(&dir, &id)?;
    }
    if let Some(install) = &had.hermes {
        unshare(install, &id, &had.keys, &project).await?;
    }
    for key in &had.keys {
        keychain_delete(&account(&project_id, key));
    }
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        project.integrations.retain(|i| i.id != id);
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(project)
}

async fn unshare(install: &str, id: &str, keys: &[String], project: &Project) -> Result<()> {
    let gone = keys.iter().map(|k| hermes_name(k, project)).collect();
    crate::hermes::unshare_integration(install, &hermes_server_name(id, project), gone).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> Project {
        serde_json::from_value(serde_json::json!({ "id": "p1", "name": name, "createdAt": 0 })).unwrap()
    }

    #[test]
    fn names_keys_for_hermes_by_project() {
        let project = project("AVA Code");
        assert_eq!(
            hermes_name("RAILWAY_API_TOKEN", &project),
            "RAILWAY_API_TOKEN__AVA_CODE"
        );
        assert_eq!(hermes_server_name("railway", &project), "railway-ava-code");
        assert_eq!(hermes_name("KEY", &self::project("Café & co.")), "KEY__CAF_CO");
        let server = serde_json::json!({
            "url": "https://mcp.neon.tech/mcp",
            "headers": { "Authorization": "Bearer ${NEON_API_KEY}" },
        });
        assert_eq!(
            hermes_server(&server, &["NEON_API_KEY".into()], &project)["headers"]["Authorization"],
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
