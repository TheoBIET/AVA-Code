//! The Home's Hermes tab: the Hermes Agent installs on this Mac (Docker containers of `nousresearch/hermes-agent`, or a
//! `~/.hermes` folder) and what one holds: its persona (SOUL.md), memory, configuration and the skills it proposed.
//! Read only: Hermes owns these files.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

type Result<T> = std::result::Result<T, String>;

const IMAGE: &str = "nousresearch/hermes-agent";
/// The version AVA installs, and suggests updating to: a pinned tag, never `latest`.
pub const DEFAULT_VERSION: &str = "v1.0.0";
/// The container AVA creates when asked to install Hermes, and its data volume.
const NAME: &str = "ava-hermes";
const VOLUME: &str = "ava-hermes-data";
/// Hermes's home inside its container.
const DATA: &str = "/opt/data";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    /// `docker:<container>` or `folder:<path>`.
    pub id: String,
    pub name: String,
    pub running: bool,
    /// `v1.0.0`, read from `hermes --version` while it runs.
    pub version: Option<String>,
    /// The web dashboard on this Mac, when its port is published.
    pub dashboard: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub soul: Option<String>,
    /// MEMORY.md's entries, about the work and the environment.
    pub memory: Vec<String>,
    /// USER.md's entries, about the person.
    pub user: Vec<String>,
    pub config: Option<String>,
    pub model: Option<String>,
    pub pending_skills: Vec<PendingSkill>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSkill {
    pub id: String,
    pub action: String,
    pub summary: String,
}

#[tauri::command]
pub async fn hermes_installs() -> Result<Vec<Install>> {
    crate::github::blocking(|| {
        let mut installs = Vec::new();
        let rows = crate::docker::docker(&["ps", "-a", "--format", "{{json .}}"]).unwrap_or_default();
        for row in rows.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
            if !text("Image").starts_with(IMAGE) {
                continue;
            }
            let name = text("Names");
            let running = text("State") == "running";
            installs.push(Install {
                id: format!("docker:{name}"),
                version: if running { version(&name) } else { tag(&text("Image")) },
                running,
                dashboard: dashboard_port(&text("Ports")).map(|p| format!("http://127.0.0.1:{p}")),
                name,
            });
        }
        let folder = crate::agents::home().join(".hermes");
        if folder.is_dir() {
            installs.push(Install {
                id: format!("folder:{}", folder.display()),
                name: "~/.hermes".into(),
                running: true,
                version: None,
                dashboard: None,
            });
        }
        Ok(installs)
    })
    .await
}

/// `Hermes Agent v0.23.6 (…)` → `v0.23.6`.
fn version(container: &str) -> Option<String> {
    let out = crate::docker::docker(&["exec", container, "hermes", "--version"]).ok()?;
    out.split_whitespace().find(|w| is_version(w)).map(str::to_owned)
}

fn tag(image: &str) -> Option<String> {
    image
        .rsplit_once(':')
        .map(|(_, t)| t.to_owned())
        .filter(|t| is_version(t))
}

fn is_version(word: &str) -> bool {
    word.strip_prefix('v').is_some_and(|rest| {
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() == 3
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    })
}

/// The released versions on Docker Hub, newest first; the pinned one when the Hub cannot be reached.
#[tauri::command]
pub async fn hermes_versions() -> Result<Vec<String>> {
    let url = format!("https://hub.docker.com/v2/repositories/{IMAGE}/tags?page_size=100&name=v");
    let fetched = async {
        let client = reqwest::Client::builder().user_agent("AVA-Code").build().ok()?;
        let body: Value = client.get(&url).send().await.ok()?.json().await.ok()?;
        let mut tags: Vec<String> = body
            .get("results")?
            .as_array()?
            .iter()
            .filter_map(|t| t.get("name")?.as_str().map(str::to_owned))
            .filter(|t| is_version(t))
            .collect();
        tags.sort_by_key(|t| std::cmp::Reverse(numbers(t)));
        Some(tags)
    }
    .await;
    Ok(fetched
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| vec![DEFAULT_VERSION.to_owned()]))
}

fn numbers(version: &str) -> Vec<u32> {
    version
        .trim_start_matches('v')
        .split('.')
        .filter_map(|p| p.parse().ok())
        .collect()
}

/// Installs Hermes as AVA's own container: the pinned image, its data in a Docker volume, the dashboard on
/// 127.0.0.1:9129.
#[tauri::command]
pub async fn hermes_install(version: String) -> Result<()> {
    if !is_version(&version) {
        return Err("Pick a released version.".into());
    }
    crate::github::blocking(move || {
        let image = format!("{IMAGE}:{version}");
        crate::docker::docker(&["pull", &image])?;
        crate::docker::docker(&[
            "run",
            "-d",
            "--name",
            NAME,
            "--restart",
            "unless-stopped",
            "-p",
            "127.0.0.1:9129:9119",
            "-v",
            &format!("{VOLUME}:/opt/data"),
            "-e",
            "HERMES_DASHBOARD=1",
            "--label",
            "ava.hermes=1",
            &image,
            "gateway",
            "run",
        ])?;
        Ok(())
    })
    .await
}

/// Moves a Hermes container to another version: pulls the image, then recreates the container with the same name,
/// data, ports and settings. The old one is kept until the new one starts, and put back if it does not.
#[tauri::command]
pub async fn hermes_set_version(install: String, version: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install can change version.")?
        .to_owned();
    if !is_version(&version) {
        return Err("Pick a released version.".into());
    }
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        let image = format!("{IMAGE}:{version}");
        docker(&["pull", &image])?;
        let inspect: Value = serde_json::from_str(&docker(&["inspect", &container])?).map_err(|e| e.to_string())?;
        let mut config = inspect.get(0).ok_or("The container is gone.")?.clone();
        without_image_defaults(&mut config);
        let args = run_args(&config, &image);
        let previous = format!("{container}-previous");
        docker(&["rename", &container, &previous])?;
        docker(&["stop", &previous])?;
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        if let Err(error) = docker(&refs) {
            let _ = docker(&["rm", "-f", &container]);
            let _ = docker(&["rename", &previous, &container]);
            let _ = docker(&["start", &container]);
            return Err(format!("The new version did not start, the old one is back: {error}"));
        }
        let _ = docker(&["rm", &previous]);
        Ok(())
    })
    .await
}

/// Drops the environment and labels the old image set itself: the new image brings its own.
fn without_image_defaults(config: &mut Value) {
    let old = config
        .pointer("/Config/Image")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let Ok(text) = crate::docker::docker(&["image", "inspect", &old]) else {
        return;
    };
    let Ok(image) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let defaults = image
        .pointer("/0/Config/Env")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if let Some(env) = config.pointer_mut("/Config/Env").and_then(Value::as_array_mut) {
        env.retain(|e| !defaults.contains(e));
    }
    let labels = image
        .pointer("/0/Config/Labels")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(own) = config.pointer_mut("/Config/Labels").and_then(Value::as_object_mut) {
        own.retain(|k, v| labels.get(k) != Some(v));
    }
}

/// `docker run` arguments that recreate the inspected container on another image.
fn run_args(config: &Value, image: &str) -> Vec<String> {
    let at = |path: &[&str]| path.iter().try_fold(config, |v, key| v.get(*key));
    let text = |path: &[&str]| at(path).and_then(Value::as_str).unwrap_or_default().to_owned();
    let name = text(&["Name"]).trim_start_matches('/').to_owned();
    let mut args: Vec<String> = vec!["run".into(), "-d".into(), "--name".into(), name];
    let restart = text(&["HostConfig", "RestartPolicy", "Name"]);
    if !restart.is_empty() && restart != "no" {
        args.extend(["--restart".into(), restart]);
    }
    let network = text(&["HostConfig", "NetworkMode"]);
    if !network.is_empty() && network != "default" && network != "bridge" {
        args.extend(["--network".into(), network]);
    }
    if let Some(ports) = at(&["HostConfig", "PortBindings"]).and_then(Value::as_object) {
        for (inside, bindings) in ports {
            for b in bindings.as_array().into_iter().flatten() {
                let ip = b.get("HostIp").and_then(Value::as_str).unwrap_or_default();
                let port = b.get("HostPort").and_then(Value::as_str).unwrap_or_default();
                let host = if ip.is_empty() {
                    port.to_owned()
                } else {
                    format!("{ip}:{port}")
                };
                args.extend(["-p".into(), format!("{host}:{inside}")]);
            }
        }
    }
    for m in at(&["Mounts"]).and_then(Value::as_array).into_iter().flatten() {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
        let source = if field("Type") == "volume" {
            field("Name")
        } else {
            field("Source")
        };
        let mut spec = format!("{source}:{}", field("Destination"));
        if m.get("RW").and_then(Value::as_bool) == Some(false) {
            spec.push_str(":ro");
        }
        args.extend(["-v".into(), spec]);
    }
    for env in at(&["Config", "Env"]).and_then(Value::as_array).into_iter().flatten() {
        if let Some(e) = env.as_str() {
            args.extend(["-e".into(), e.to_owned()]);
        }
    }
    if let Some(labels) = at(&["Config", "Labels"]).and_then(Value::as_object) {
        for (key, value) in labels {
            args.extend([
                "--label".into(),
                format!("{key}={}", value.as_str().unwrap_or_default()),
            ]);
        }
    }
    if let Some(memory) = at(&["HostConfig", "Memory"]).and_then(Value::as_u64).filter(|m| *m > 0) {
        args.extend(["--memory".into(), format!("{memory}b")]);
    }
    if let Some(cpus) = at(&["HostConfig", "NanoCpus"])
        .and_then(Value::as_u64)
        .filter(|c| *c > 0)
    {
        args.extend(["--cpus".into(), format!("{}", cpus as f64 / 1e9)]);
    }
    args.push(image.to_owned());
    for c in at(&["Config", "Cmd"]).and_then(Value::as_array).into_iter().flatten() {
        if let Some(c) = c.as_str() {
            args.push(c.to_owned());
        }
    }
    args
}

/// Hermes's own usage (its sessions and the API calls they made, billed to its provider, apart from the coding agents'
/// subscriptions), from `state.db` of every running Docker install, over the last `days` days.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesUsage {
    pub sessions: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    /// In USD: the provider's actual cost when Hermes knows it, else its estimate.
    pub cost: f64,
    /// `YYYY-MM-DD` → cost, local time.
    pub days: Vec<(String, f64)>,
    /// Model → (sessions, cost), most expensive first.
    pub by_model: Vec<(String, u64, f64)>,
    /// Where the sessions came from (cli, discord, api…) → sessions.
    pub by_source: Vec<(String, u64)>,
}

const USAGE_SCRIPT: &str = r#"
import json, sqlite3, sys, time
since = time.time() - int(sys.argv[1]) * 86400
db = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
rows = db.execute(
    "select started_at, coalesce(model, ''), coalesce(source, ''), coalesce(input_tokens, 0), "
    "coalesce(output_tokens, 0), coalesce(cache_read_tokens, 0), "
    "coalesce(actual_cost_usd, estimated_cost_usd, 0) from sessions where started_at >= ?",
    (since,),
).fetchall()
print(json.dumps(rows))
"#;

#[tauri::command]
pub async fn hermes_usage(days: u32) -> Result<HermesUsage> {
    crate::github::blocking(move || {
        let mut usage = HermesUsage::default();
        let mut by_day = std::collections::BTreeMap::<String, f64>::new();
        let mut by_model = std::collections::HashMap::<String, (u64, f64)>::new();
        let mut by_source = std::collections::HashMap::<String, u64>::new();
        let list = crate::docker::docker(&["ps", "--format", "{{.Names}}\t{{.Image}}"]).unwrap_or_default();
        for line in list.lines() {
            let Some((name, image)) = line.split_once('\t') else {
                continue;
            };
            if !image.starts_with(IMAGE) {
                continue;
            }
            let days = days.clamp(1, 3650).to_string();
            let Ok(out) = crate::docker::docker(&["exec", name, "python3", "-c", USAGE_SCRIPT, &days]) else {
                continue;
            };
            let Ok(rows) = serde_json::from_str::<Vec<(f64, String, String, u64, u64, u64, f64)>>(out.trim()) else {
                continue;
            };
            for (started, model, source, input, output, cache_read, cost) in rows {
                usage.sessions += 1;
                usage.input += input;
                usage.output += output;
                usage.cache_read += cache_read;
                usage.cost += cost;
                #[allow(clippy::cast_possible_truncation)]
                let date = chrono::DateTime::from_timestamp(started as i64, 0)
                    .map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
                    .unwrap_or_default();
                *by_day.entry(date).or_default() += cost;
                let m = by_model
                    .entry(if model.is_empty() { "unknown".into() } else { model })
                    .or_default();
                m.0 += 1;
                m.1 += cost;
                *by_source
                    .entry(if source.is_empty() { "unknown".into() } else { source })
                    .or_default() += 1;
            }
        }
        usage.days = by_day.into_iter().collect();
        usage.by_model = by_model.into_iter().map(|(k, (n, c))| (k, n, c)).collect();
        usage.by_model.sort_by(|a, b| b.2.total_cmp(&a.2).then(b.1.cmp(&a.1)));
        usage.by_source = by_source.into_iter().collect();
        usage.by_source.sort_by_key(|s| std::cmp::Reverse(s.1));
        Ok(usage)
    })
    .await
}

/// A model server running on this Mac that Hermes can use: Ollama, LM Studio, or a LiteLLM proxy.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    pub name: String,
    /// Hermes's provider for it.
    pub provider: String,
    /// The OpenAI-compatible endpoint, as a container reaches it.
    pub base_url: String,
    pub models: Vec<String>,
}

#[tauri::command]
pub async fn local_model_servers() -> Result<Vec<LocalServer>> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1200))
        .build()
        .map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for (name, provider, port, path, key) in [
        ("Ollama", "custom", 11434, "/api/tags", "models"),
        ("LM Studio", "lmstudio", 1234, "/v1/models", "data"),
        ("LiteLLM", "custom", 4000, "/v1/models", "data"),
    ] {
        let Ok(response) = client.get(format!("http://127.0.0.1:{port}{path}")).send().await else {
            continue;
        };
        let Ok(body) = response.json::<Value>().await else {
            continue;
        };
        let models = body
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| {
                m.get("name")
                    .or_else(|| m.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect();
        found.push(LocalServer {
            name: name.into(),
            provider: provider.into(),
            base_url: format!("http://host.docker.internal:{port}/v1"),
            models,
        });
    }
    Ok(found)
}

/// The model Hermes uses: provider, model and endpoint, from `hermes config get model`.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesModel {
    pub provider: String,
    pub model: String,
    pub base_url: String,
}

#[tauri::command]
pub async fn hermes_model(install: String) -> Result<HermesModel> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    crate::github::blocking(move || {
        let text = crate::docker::docker(&["exec", &container, "hermes", "config", "get", "model"])?;
        let mut model = HermesModel::default();
        for line in text.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim().trim_matches(['"', '\'']).to_owned();
            match key.trim() {
                "default" => model.model = value,
                "provider" => model.provider = value,
                "base_url" => model.base_url = value,
                _ => {}
            }
        }
        Ok(model)
    })
    .await
}

/// Points Hermes at another model: sets its provider, endpoint and model, then restarts it so the gateway uses them.
#[tauri::command]
pub async fn hermes_use_model(install: String, provider: String, base_url: String, model: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    if model.trim().is_empty() || !base_url.starts_with("http") {
        return Err("Pick a model.".into());
    }
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        for (key, value) in [
            ("model.provider", &provider),
            ("model.base_url", &base_url),
            ("model.default", &model),
        ] {
            docker(&["exec", &container, "hermes", "config", "set", key, value.trim()])?;
        }
        docker(&["restart", &container])?;
        Ok(())
    })
    .await
}

/// Whether Hermes has AVA's task boards among its MCP servers (`mcp_servers.ava-boards` in its config.yaml).
#[tauri::command]
pub async fn hermes_boards(install: String) -> Result<bool> {
    crate::github::blocking(move || {
        Ok(read(&install, "config.yaml").is_some_and(|config| {
            config.lines().any(|l| l.trim_start().starts_with("ava-boards:")) && config.contains("host.docker.internal")
        }))
    })
    .await
}

/// Gives Hermes AVA's task boards (or takes them away), then restarts it so its gateway connects: Hermes then sees
/// every project's board, as the orchestrator of all of them. It writes as agents started outside AVA may.
#[tauri::command]
pub async fn hermes_connect_boards(install: String, on: bool) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        if on {
            let url = format!("http://host.docker.internal:{}/mcp", crate::board::PORT);
            docker(&[
                "exec",
                &container,
                "hermes",
                "config",
                "set",
                "mcp_servers.ava-boards.url",
                &url,
            ])?;
        } else {
            docker(&[
                "exec",
                &container,
                "hermes",
                "config",
                "unset",
                "mcp_servers.ava-boards",
            ])?;
        }
        docker(&["restart", &container])?;
        Ok(())
    })
    .await
}

/// The host port published for the dashboard (9119 in the container).
fn dashboard_port(ports: &str) -> Option<String> {
    ports.split(", ").find(|p| p.ends_with("->9119/tcp")).and_then(|p| {
        let host = p.split("->").next()?;
        host.rsplit(':').next().map(str::to_owned)
    })
}

#[tauri::command]
pub async fn hermes_overview(install: String) -> Result<Overview> {
    crate::github::blocking(move || {
        let read = |path: &str| read(&install, path);
        let config = read("config.yaml");
        Ok(Overview {
            soul: read("SOUL.md"),
            memory: entries(read("memories/MEMORY.md")),
            user: entries(read("memories/USER.md")),
            model: config.as_deref().and_then(model),
            config,
            pending_skills: pending(&install),
        })
    })
    .await
}

/// A file of Hermes's home, as text.
/// A Hermes conversation, from its `state.db`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesSession {
    pub id: String,
    pub title: String,
    /// cli, discord, telegram, api…
    pub source: String,
    pub model: String,
    /// Seconds since the Unix epoch.
    pub last_activity: f64,
    pub messages: u64,
    pub cost: f64,
}

const SESSIONS_SCRIPT: &str = r#"
import json, sqlite3
db = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
rows = db.execute(
    "select id, coalesce(nullif(title, ''), nullif(display_name, ''), ''), coalesce(source, ''), coalesce(model, ''), "
    "coalesce(last_activity_at, started_at, 0), coalesce(message_count, 0), "
    "coalesce(actual_cost_usd, estimated_cost_usd, 0) from sessions "
    "where coalesce(hidden, 0) = 0 and coalesce(archived, 0) = 0 and parent_session_id is null "
    "order by coalesce(last_activity_at, started_at) desc limit 40"
).fetchall()
print(json.dumps([dict(id=r[0], title=r[1], source=r[2], model=r[3], lastActivity=r[4], messages=r[5], cost=r[6]) for r in rows]))
"#;

/// The latest conversations of a Hermes in Docker.
#[tauri::command]
pub async fn hermes_sessions(install: String) -> Result<Vec<HermesSession>> {
    crate::github::blocking(move || {
        let Some(container) = install.strip_prefix("docker:") else {
            return Ok(Vec::new());
        };
        let out = crate::docker::docker(&["exec", container, "python3", "-c", SESSIONS_SCRIPT])?;
        serde_json::from_str(out.trim()).map_err(|e| e.to_string())
    })
    .await
}

/// Replaces Hermes's persona, SOUL.md.
#[tauri::command]
pub async fn hermes_write_soul(install: String, text: String) -> Result<()> {
    crate::github::blocking(move || write(&install, "SOUL.md", &text)).await
}

fn write(install: &str, path: &str, text: &str) -> Result<()> {
    use std::io::Write;
    if let Some(container) = install.strip_prefix("docker:") {
        let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
        let mut child = std::process::Command::new(program)
            .args(["exec", "-i", container, "sh", "-c", &format!("cat > {DATA}/{path}")])
            .stdin(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child
            .stdin
            .take()
            .ok_or("No stdin.")?
            .write_all(text.as_bytes())
            .map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
        }
    } else {
        let root = PathBuf::from(install.strip_prefix("folder:").ok_or("Unknown Hermes install.")?);
        std::fs::write(root.join(path), text).map_err(|e| e.to_string())
    }
}

fn read(install: &str, path: &str) -> Option<String> {
    if let Some(container) = install.strip_prefix("docker:") {
        crate::docker::docker(&["exec", container, "cat", &format!("{DATA}/{path}")]).ok()
    } else {
        let root = PathBuf::from(install.strip_prefix("folder:")?);
        std::fs::read_to_string(root.join(path)).ok()
    }
}

/// Hermes's memory files hold short entries separated by `§`.
fn entries(text: Option<String>) -> Vec<String> {
    text.unwrap_or_default()
        .split('§')
        .map(|e| e.trim().to_owned())
        .filter(|e| !e.is_empty())
        .collect()
}

/// `model: { default: … }` or `model: …` in config.yaml, without a YAML parser.
fn model(config: &str) -> Option<String> {
    let mut lines = config.lines();
    while let Some(line) = lines.next() {
        if let Some(rest) = line.strip_prefix("model:") {
            let rest = rest.trim();
            if !rest.is_empty() {
                return Some(rest.trim_matches(['"', '\'']).to_owned());
            }
            for inner in lines.by_ref().take_while(|l| l.starts_with(' ')) {
                if let Some(value) = inner.trim().strip_prefix("default:") {
                    return Some(value.trim().trim_matches(['"', '\'']).to_owned());
                }
            }
            return None;
        }
    }
    None
}

/// The skills Hermes wrote and that wait for approval (`pending/skills/*.json`).
fn pending(install: &str) -> Vec<PendingSkill> {
    let text = if let Some(container) = install.strip_prefix("docker:") {
        let script = format!("cat {DATA}/pending/skills/*.json 2>/dev/null");
        crate::docker::docker(&["exec", container, "sh", "-c", &script]).unwrap_or_default()
    } else {
        let Some(root) = install.strip_prefix("folder:") else {
            return Vec::new();
        };
        std::fs::read_dir(PathBuf::from(root).join("pending/skills"))
            .map(|dir| {
                dir.flatten()
                    .filter_map(|e| std::fs::read_to_string(e.path()).ok())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default()
    };
    serde_json::Deserializer::from_str(&text)
        .into_iter::<Value>()
        .flatten()
        .map(|v| {
            let text = |key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
            PendingSkill {
                id: text("id"),
                action: text("action"),
                summary: text("summary"),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_hermes_files() {
        assert_eq!(dashboard_port("127.0.0.1:9129->9119/tcp").as_deref(), Some("9129"));
        assert_eq!(dashboard_port("").as_deref(), None);
        assert_eq!(entries(Some("a fact\n§\nanother".into())), ["a fact", "another"]);
        assert_eq!(
            model("agent:\n  x: 1\nmodel:\n  default: gpt-5\n  provider: codex\n").as_deref(),
            Some("gpt-5")
        );
        assert_eq!(model("model: claude-opus\n").as_deref(), Some("claude-opus"));
        assert!(is_version("v0.23.6") && !is_version("latest") && !is_version("v1.0"));
        assert_eq!(tag("nousresearch/hermes-agent:v1.0.0").as_deref(), Some("v1.0.0"));
    }

    #[test]
    fn recreates_a_container_on_another_image() {
        let config = serde_json::json!({
            "Name": "/ava-hermes",
            "HostConfig": {
                "RestartPolicy": { "Name": "unless-stopped" },
                "NetworkMode": "ava-agent_default",
                "PortBindings": { "9119/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "9129" }] },
                "Memory": 4_294_967_296_u64,
                "NanoCpus": 2_000_000_000_u64
            },
            "Mounts": [{ "Type": "volume", "Name": "ava-agent_ava-hermes-data", "Destination": "/opt/data", "RW": true }],
            "Config": { "Env": ["HERMES_DASHBOARD=1"], "Labels": { "a": "b" }, "Cmd": ["gateway", "run"] }
        });
        let args = run_args(&config, "nousresearch/hermes-agent:v1.0.0").join(" ");
        assert_eq!(
            args,
            "run -d --name ava-hermes --restart unless-stopped --network ava-agent_default \
             -p 127.0.0.1:9129:9119/tcp -v ava-agent_ava-hermes-data:/opt/data -e HERMES_DASHBOARD=1 --label a=b \
             --memory 4294967296b --cpus 2 nousresearch/hermes-agent:v1.0.0 gateway run"
        );
    }
}
