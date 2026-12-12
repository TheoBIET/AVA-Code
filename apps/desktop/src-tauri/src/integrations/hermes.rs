//! Hermes takes the global integrations it is given, in its own tab: an integration's MCP server (its config's
//! `mcp_servers`, each key as `${env:KEY}`) and its keys for the CLIs of its terminal (`terminal.env_passthrough`).
//! The keys AVA gives go in a block of its `.env` that AVA alone writes; a variable outside it is the user's and is
//! never touched. A change for a Hermes that is stopped waits in `ava.json` until AVA sees it running.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager, State};

use super::catalog::{self, Entry};
use super::{Result, global_value};
use crate::logging::LogErr;
use crate::store::Store;

/// Reads and writes Hermes's `.env` and `config.yaml` (ruamel, so the rest of the file keeps its form). `read` prints
/// what is there; `write` sets one integration; `migrate` takes out what AVA wrote before this block existed.
const SCRIPT: &str = r##"
import json, os, sys
from ruamel.yaml import YAML
req = json.load(sys.stdin)
BEGIN, END = "# >>> AVA Code integrations", "# <<< AVA Code integrations"
env_path, path = "/opt/data/.env", "/opt/data/config.yaml"
lines = open(env_path).read().splitlines() if os.path.exists(env_path) else []
outside, block, inside = [], {}, False
for line in lines:
    if line.strip() == BEGIN:
        inside = True
    elif line.strip() == END:
        inside = False
    elif inside:
        name, _, value = line.partition("=")
        if name.strip():
            block[name.strip()] = value
    else:
        outside.append(line)
def name_of(line):
    return line.split("=", 1)[0].strip() if "=" in line and not line.lstrip().startswith("#") else None
yaml = YAML()
yaml.preserve_quotes = True
yaml.indent(mapping=2, sequence=4, offset=2)
config = (yaml.load(open(path)) if os.path.exists(path) else None) or {}
terminal = config.get("terminal") or {}
passthrough = [str(p) for p in (terminal.get("env_passthrough") or [])]
servers = config.get("mcp_servers") or {}
if req["op"] == "read":
    print(json.dumps({
        "block": sorted(block),
        "outside": sorted(n for n in map(name_of, outside) if n),
        "passthrough": passthrough,
        "servers": json.loads(json.dumps(servers)),
    }))
    sys.exit(0)
if req["op"] == "write":
    names = req["names"]
    for n in names:
        block.pop(n, None)
    for n, v in req["values"].items():
        block[n] = v
    passthrough = [p for p in passthrough if p not in names]
    if req["terminal"]:
        passthrough += [n for n in names if n in block]
    if req.get("drop_server"):
        servers.pop(req["id"], None)
    if req.get("server"):
        servers[req["id"]] = req["server"]
if req["op"] == "migrate":
    gone = set(req["remove_names"])
    adopt = set(req["adopt"])
    kept = []
    for line in outside:
        n = name_of(line)
        if n in adopt:
            block[n] = line.split("=", 1)[1]
        elif n not in gone:
            kept.append(line)
    outside = kept
    passthrough = [p for p in passthrough if p not in gone]
    for name in req["remove_servers"]:
        servers.pop(name, None)
while outside and not outside[-1].strip():
    outside.pop()
out = outside + ([BEGIN] + ["%s=%s" % kv for kv in block.items()] + [END] if block else [])
with open(env_path, "w") as f:
    f.write("\n".join(out) + "\n")
os.chmod(env_path, 0o600)
if passthrough or "env_passthrough" in terminal:
    terminal["env_passthrough"] = passthrough
    config["terminal"] = terminal
if servers or "mcp_servers" in config:
    config["mcp_servers"] = servers
with open(path, "w") as f:
    yaml.dump(config, f)
"##;

#[derive(Debug, Default, Deserialize)]
struct Files {
    block: Vec<String>,
    outside: Vec<String>,
    passthrough: Vec<String>,
    servers: Map<String, Value>,
}

/// A change for a Hermes that was stopped: applied when AVA sees it running.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub install: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesIntegration {
    pub id: String,
    /// Hermes has its MCP server.
    pub server: bool,
    /// Its terminal has the keys, for the service's CLI.
    pub terminal: bool,
    /// Hermes has a variable of the same name of its own: AVA leaves it alone.
    pub own: bool,
}

fn read(container: &str) -> Result<Files> {
    let out = crate::hermes::run_python(container, SCRIPT, &json!({ "op": "read" }).to_string())?;
    serde_json::from_str(out.trim()).map_err(|e| format!("Hermes's files: {e}"))
}

/// The server as AVA gives it to Hermes.
fn entry_for(entry: &Entry) -> Option<Value> {
    entry.mcp_entry().map(|e| crate::hermes::hermes_entry(&e))
}

fn is_ours(entry: &Entry, value: &Value) -> bool {
    let Some(ours) = entry_for(entry) else {
        return false;
    };
    let same = |field: &str| ours.get(field).is_some() && ours.get(field) == value.get(field);
    same("url") || (same("command") && same("args"))
}

fn state_of(files: &Files, entry: &Entry) -> HermesIntegration {
    let names: Vec<&str> = entry.keys.iter().map(|k| k.name.as_str()).collect();
    HermesIntegration {
        id: entry.id.clone(),
        server: files.servers.get(&entry.id).is_some_and(|v| is_ours(entry, v)),
        terminal: names
            .iter()
            .all(|n| files.block.iter().any(|b| b == n) && files.passthrough.iter().any(|p| p == n)),
        own: names.iter().any(|n| files.outside.iter().any(|o| o == n)),
    }
}

/// Gives Hermes an integration as `server` and `terminal` say (both off takes it out), with the global keys' values
/// now; restarts Hermes when something changed.
fn write(container: &str, entry: &Entry, files: &Files, server: bool, terminal: bool, global: bool) -> Result<()> {
    let before = state_of(files, entry);
    if before.own && (server || terminal) {
        return Err(format!(
            "Hermes has its own {}: remove it from its .env first.",
            entry
                .keys
                .iter()
                .map(|k| k.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    let (server, terminal) = if global { (server, terminal) } else { (false, false) };
    let names: Vec<String> = entry.keys.iter().map(|k| k.name.clone()).collect();
    let values: Map<String, Value> = if server || terminal {
        names
            .iter()
            .filter_map(|n| global_value(n).map(|v| (n.clone(), Value::String(v))))
            .collect()
    } else {
        Map::new()
    };
    let request = json!({
        "op": "write",
        "id": entry.id,
        "names": names,
        "values": values,
        "terminal": terminal,
        "server": if server { entry_for(entry) } else { None },
        "drop_server": before.server,
    });
    crate::hermes::run_python(container, SCRIPT, &request.to_string())?;
    crate::docker::docker(&["restart", container]).map(drop)
}

fn is_global(store: &Store, id: &str) -> bool {
    store.read(|d| d.integrations.iter().any(|i| i.id == id))
}

fn running(container: &str) -> bool {
    crate::docker::docker(&["inspect", "-f", "{{.State.Running}}", container]).is_ok_and(|s| s.trim() == "true")
}

/// The global integrations, as a Docker install of Hermes has them.
#[tauri::command]
pub async fn hermes_integrations(app: AppHandle, install: String) -> Result<Vec<HermesIntegration>> {
    let container = crate::hermes::docker_container(&install)?;
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        migrate(&store, &install, &container)?;
        let ids: Vec<String> = store.read(|d| d.integrations.iter().map(|i| i.id.clone()).collect());
        let files = read(&container)?;
        Ok(ids
            .iter()
            .filter_map(|id| catalog::get(id))
            .map(|entry| state_of(&files, entry))
            .collect())
    })
    .await
}

/// Gives a global integration to Hermes, or takes it back: its MCP server, its keys for its terminal's CLIs.
#[tauri::command]
pub async fn hermes_integration_set(
    app: AppHandle,
    store: State<'_, Store>,
    install: String,
    id: String,
    server: bool,
    terminal: bool,
) -> Result<Vec<HermesIntegration>> {
    let container = crate::hermes::docker_container(&install)?;
    let entry = catalog::get(&id).ok_or_else(|| format!("{id} is not an integration."))?;
    if !is_global(&store, &id) {
        return Err(format!("Connect {} for all projects first.", entry.name));
    }
    if server && entry.server.is_none() {
        return Err(format!("{} has no MCP server.", entry.name));
    }
    {
        let container = container.clone();
        crate::github::blocking(move || {
            let files = read(&container)?;
            write(&container, entry, &files, server, terminal, true)
        })
        .await?;
    }
    hermes_integrations(app, install).await
}

/// After a global integration changed or went away: every Docker install of Hermes that has it gets its new keys, or
/// loses it. A stopped one gets it when AVA sees it running. Failures are kept as pending, never in the way of the
/// change itself.
pub(crate) async fn sync(app: &AppHandle, id: &str) {
    let Ok(installs) = crate::hermes::hermes_installs().await else {
        return;
    };
    for install in installs.into_iter().filter(|i| i.id.starts_with("docker:")) {
        let pending = Pending {
            install: install.id.clone(),
            id: id.to_owned(),
        };
        let done = install.running && {
            let (app, id) = (app.clone(), id.to_owned());
            let install = install.id.clone();
            crate::github::blocking(move || apply(&app.state::<Store>(), &install, &id))
                .await
                .is_ok()
        };
        if !done {
            let saved = app.state::<Store>().write(|d| {
                if !d.hermes_pending.contains(&pending) {
                    d.hermes_pending.push(pending);
                }
                Ok(())
            });
            saved.log_err("could not save a pending Hermes change");
        }
    }
}

/// Brings one install up to date for one integration: same switches, current keys; off when it is no longer global.
fn apply(store: &Store, install: &str, id: &str) -> Result<()> {
    let container = crate::hermes::docker_container(install)?;
    let Some(entry) = catalog::get(id) else {
        return Ok(());
    };
    let files = read(&container)?;
    let now = state_of(&files, entry);
    if now.server || now.terminal {
        write(
            &container,
            entry,
            &files,
            now.server,
            now.terminal,
            is_global(store, id),
        )?;
    }
    Ok(())
}

/// What waits for an install, now that it runs: the one-time migrations, then the pending changes.
pub(crate) fn catch_up(store: &Store, install: &str) {
    refresh_vault(store, install);
    let waiting = store.read(|d| {
        !d.hermes_migrated.iter().any(|i| i == install) || d.hermes_pending.iter().any(|p| p.install == install)
    });
    if !waiting {
        return;
    }
    let Ok(container) = crate::hermes::docker_container(install) else {
        return;
    };
    if !running(&container) || migrate(store, install, &container).is_err() {
        return;
    }
    let pending: Vec<Pending> = store.read(|d| {
        d.hermes_pending
            .iter()
            .filter(|p| p.install == install)
            .cloned()
            .collect()
    });
    for item in pending {
        if apply(store, install, &item.id).is_ok() {
            let saved = store.write(|d| {
                d.hermes_pending.retain(|p| p != &item);
                Ok(())
            });
            saved.log_err("could not save an applied Hermes change");
        }
    }
}

/// Once per install: its vault made writable, with the current consolidation rules. Tried again after a failure.
fn refresh_vault(store: &Store, install: &str) {
    if store.read(|d| d.hermes_vaults_refreshed.iter().any(|i| i == install)) {
        return;
    }
    let done = crate::hermes::docker_container(install).and_then(|c| crate::hermes::refresh_vault(&c));
    if done.is_ok() {
        let saved = store.write(|d| {
            d.hermes_vaults_refreshed.push(install.to_owned());
            Ok(())
        });
        saved.log_err("could not save a refreshed Hermes vault");
    }
}

/// Once per install: takes out what exp.21 to exp.24 wrote for project integrations (`<id>-<project>` servers,
/// `KEY__PROJECT` keys) and moves the keys it wrote for global ones into AVA's block.
fn migrate(store: &Store, install: &str, container: &str) -> Result<()> {
    if store.read(|d| d.hermes_migrated.iter().any(|i| i == install)) {
        return Ok(());
    }
    let files = read(container)?;
    let request = migration(&files);
    if request["remove_names"].as_array().is_some_and(|a| !a.is_empty())
        || request["remove_servers"].as_array().is_some_and(|a| !a.is_empty())
        || request["adopt"].as_array().is_some_and(|a| !a.is_empty())
    {
        crate::hermes::run_python(container, SCRIPT, &request.to_string())?;
        crate::docker::docker(&["restart", container])?;
    }
    store.write(|d| {
        d.hermes_migrated.push(install.to_owned());
        Ok(())
    })
}

fn migration(files: &Files) -> Value {
    let key_names: Vec<&str> = catalog::all()
        .iter()
        .flat_map(|e| e.keys.iter().map(|k| k.name.as_str()))
        .collect();
    let remove_names: Vec<&String> = files
        .outside
        .iter()
        .filter(|n| n.split_once("__").is_some_and(|(key, _)| key_names.contains(&key)))
        .collect();
    let remove_servers: Vec<&String> = files
        .servers
        .iter()
        .filter(|(name, value)| {
            catalog::all().iter().any(|e| name.starts_with(&format!("{}-", e.id)))
                && value.to_string().contains("__")
                && value.to_string().contains("${env:")
        })
        .map(|(name, _)| name)
        .collect();
    // Plain catalog keys AVA put in `.env` and in the terminal's passthrough.
    let adopt: Vec<&String> = files
        .outside
        .iter()
        .filter(|n| key_names.contains(&n.as_str()) && files.passthrough.contains(n))
        .collect();
    json!({ "op": "migrate", "remove_names": remove_names, "remove_servers": remove_servers, "adopt": adopt })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(value: Value) -> Files {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn reads_switches_and_own_keys() {
        let linear = catalog::get("linear").unwrap();
        let ours = entry_for(linear).unwrap();
        assert_eq!(ours["headers"]["Authorization"], "Bearer ${env:LINEAR_API_KEY}");
        let f = files(json!({
            "block": ["LINEAR_API_KEY"], "outside": ["HF_TOKEN"], "passthrough": ["LINEAR_API_KEY"],
            "servers": { "linear": ours },
        }));
        let state = state_of(&f, linear);
        assert!(state.server && state.terminal && !state.own);
        let hf = state_of(&f, catalog::get("huggingface").unwrap());
        assert!(hf.own && !hf.server && !hf.terminal);
    }

    #[test]
    fn migrates_project_entries() {
        let f = files(json!({
            "block": [],
            "outside": ["RAILWAY_API_TOKEN__AVA_CODE", "LINEAR_API_KEY", "OPENROUTER_API_KEY", "HF_TOKEN"],
            "passthrough": ["RAILWAY_API_TOKEN__AVA_CODE", "LINEAR_API_KEY"],
            "servers": {
                "railway-ava-code": { "command": "npx", "env": { "RAILWAY_API_TOKEN": "${env:RAILWAY_API_TOKEN__AVA_CODE}" } },
                "linear": { "url": "https://mcp.linear.app/mcp" },
                "my-own": { "url": "https://example.com" },
            },
        }));
        let request = migration(&f);
        assert_eq!(request["remove_names"], json!(["RAILWAY_API_TOKEN__AVA_CODE"]));
        assert_eq!(request["remove_servers"], json!(["railway-ava-code"]));
        // HF_TOKEN is not in the passthrough: the user's own, left alone.
        assert_eq!(request["adopt"], json!(["LINEAR_API_KEY"]));
    }
}
