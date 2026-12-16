//! OpenCode (`opencode`) and its fork Kilo (`kilo`): one command line, one config format and one JSON stream, so AVA
//! runs both the same way.
//!
//! - **Config, never in the user's folders.** What AVA gives an agent at launch goes in the variable the CLI merges over
//!   its own config (`OPENCODE_CONFIG_CONTENT`, `KILO_CONFIG_CONTENT`): AVA's MCP servers and the project's
//!   `.mcp.json` ones (`mcp`, headers read from AVA's terminal with `{env:…}`), the instructions it is given (a file in
//!   the app data dir, `instructions`), the folders it may write outside its own (`permission.external_directory`), and
//!   AVA's events plugin (`plugin`). The user's own `opencode.json` stays as it is, its providers (internal LLMs
//!   included) with it.
//! - **One way in.** The rest of AVA builds an OpenCode launch as it builds Claude Code's (`--append-system-prompt`,
//!   `--add-dir`, `--model`, the prompt last): [`prepare`] turns that into OpenCode's own, `--prompt` for the TUI.
//! - **Headless**: `run --format json`, the prompt on stdin; its events (`step_start`, `text`, `tool_use`,
//!   `step_finish`, `error`) are read here into the run's record and transcript.
//! - **Events**: the plugin (`events_plugin.js`) posts to `/events` what the agent does, read by [`event_of`].
//! - **Models**: `<cli> models`, one `provider/model` per line, custom providers of `opencode.json` included; cached.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use crate::agents::{AgentKind, EnvChange};
use crate::board::{
    AGENT_VARIABLE, ASK_WAIT_HEADER, BRANCH_VARIABLE, CLIENT_TIMEOUT_SECS, CLIENT_WAIT_SECS, MEMBER_HEADER,
    MEMBER_VARIABLE, PORT, PROJECT_VARIABLE, TERMINAL_HEADER, TERMINAL_VARIABLE, TOKEN_HEADER, TOKEN_VARIABLE,
};
use crate::runs::{Entry, Tally};

type Result<T> = std::result::Result<T, String>;

/// The plugin's source; `__AVA_EVENTS_URL__` becomes AVA's `/events`.
const EVENTS_PLUGIN: &str = include_str!("events_plugin.js");
/// How long a model list is kept before `models` runs again.
const MODELS_KEPT: Duration = Duration::from_secs(10 * 60);

/// The variable the CLI merges over its own config.
pub fn config_variable(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::Kilo => "KILO_CONFIG_CONTENT",
        _ => "OPENCODE_CONFIG_CONTENT",
    }
}

/// What a launch gets besides its arguments.
#[derive(Debug, Default)]
pub struct Extras<'a> {
    /// AVA's MCP servers for this launch (ava_mcp.rs).
    pub servers: &'a [crate::ava_mcp::Server],
    /// Servers shared between sessions, by URL (mcp_share.rs): they replace the `.mcp.json` ones of the same name.
    pub shared: &'a [(String, String)],
    /// The project's `.mcp.json`, read: OpenCode does not read it.
    pub mcp_json: Option<Value>,
    /// The name of the launch's instructions file ([`instructions_name`]): one per project, member and seat.
    pub instructions: String,
}

/// Turns a launch built the Claude Code way into OpenCode's (or Kilo's): its arguments, and the config to set.
/// `data_dir` is AVA's app data dir, where the instructions and the events plugin are written.
pub fn prepare(
    kind: AgentKind,
    data_dir: &Path,
    args: Vec<String>,
    extras: &Extras<'_>,
) -> (Vec<String>, Vec<EnvChange>) {
    let mut out: Vec<String> = Vec::new();
    let mut prompts: Vec<String> = Vec::new();
    let mut dirs: Vec<String> = Vec::new();
    let mut positional: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        let next = args.get(i + 1).cloned();
        match arg.as_str() {
            "--append-system-prompt" => {
                prompts.extend(next);
                i += 2;
                continue;
            }
            "--add-dir" => {
                // Claude Code's `--add-dir` takes several folders: every word up to the next flag.
                i += 1;
                while let Some(dir) = args
                    .get(i)
                    .filter(|a| !a.starts_with('-') && Path::new(a).is_absolute())
                {
                    dirs.push(dir.clone());
                    i += 1;
                }
                continue;
            }
            "--model" | "-m" => {
                // A member's model and a run's may both be given: one, the last.
                if let Some(at) = out.iter().position(|a| a == "--model") {
                    out.drain(at..(at + 2).min(out.len()));
                }
                out.push("--model".into());
                out.extend(next);
                i += 2;
                continue;
            }
            "--agent" | "--variant" | "--session" | "-s" | "--prompt" | "--format" | "--title" | "--dir" | "-f"
            | "--file" => {
                out.push(arg.clone());
                out.extend(next);
                i += 2;
                continue;
            }
            _ => {}
        }
        if arg.starts_with('-') {
            out.push(arg.clone());
        } else {
            positional.push(arg.clone());
        }
        i += 1;
    }
    // A headless run (`run`, wherever AVA's own flags put it) comes first, its prompt on stdin; the TUI takes a folder
    // as its argument, so its first prompt goes with `--prompt`. A chat's ACP server (`acp`) takes none of the flags:
    // its model and agent are the session's settings (chat/acp.rs), the rest is in the config.
    let headless = positional.first().is_some_and(|p| p == "run");
    if positional.first().is_some_and(|p| p == "acp") {
        let config = config_of(data_dir, &prompts, &dirs, false, extras);
        return (
            vec!["acp".into()],
            vec![(config_variable(kind).to_owned(), Some(config.to_string()))],
        );
    }
    // A read-only run ([`headless_args`]' `plan` agent): OpenCode's `plan` still runs any shell command, so the shell
    // and edits are denied outright (a denied tool fails at once, `run` never waits on it).
    let read_only = headless && out.windows(2).any(|w| w[0] == "--agent" && w[1] == READ_ONLY_AGENT);
    if headless {
        let mut words = vec!["run".to_owned()];
        words.extend(positional.drain(1..));
        words.append(&mut out);
        out = words;
    } else if !positional.is_empty() {
        out.push("--prompt".into());
        out.push(positional.join("\n\n"));
    }
    let config = config_of(data_dir, &prompts, &dirs, read_only, extras);
    (out, vec![(config_variable(kind).to_owned(), Some(config.to_string()))])
}

/// The config merged over the user's for one launch.
fn config_of(data_dir: &Path, prompts: &[String], dirs: &[String], read_only: bool, extras: &Extras<'_>) -> Value {
    let mut config = Map::new();
    let mut mcp = Map::new();
    if let Some(Value::Object(servers)) = extras.mcp_json.as_ref().and_then(|j| j.get("mcpServers")) {
        for (name, entry) in servers {
            if let Some(entry) = from_mcp_json(entry) {
                mcp.insert(name.clone(), entry);
            }
        }
    }
    for (name, url) in extras.shared {
        mcp.insert(name.clone(), json!({ "type": "remote", "url": url }));
    }
    let host = crate::board::wsl_host::host();
    mcp.insert(
        "ava-ide".into(),
        json!({
            "type": "remote",
            "url": format!("http://{host}:{PORT}/ide"),
            "headers": { TOKEN_HEADER: format!("{{env:{TOKEN_VARIABLE}}}") },
        }),
    );
    for server in extras.servers {
        let mut entry = json!({ "type": "remote", "url": server.url(), "headers": ava_headers() });
        if *server == crate::ava_mcp::Server::Ask {
            entry["timeout"] = json!(CLIENT_TIMEOUT_SECS * 1000);
        }
        mcp.insert(server.name(), entry);
    }
    config.insert("mcp".into(), Value::Object(mcp));
    let text = prompts
        .iter()
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    if !text.is_empty()
        && let Some(file) = instructions_file(data_dir, &extras.instructions, &text)
    {
        config.insert("instructions".into(), json!([agent_path(&file)]));
    }
    let mut permission = Map::new();
    if !dirs.is_empty() {
        let allowed: Map<String, Value> = dirs
            .iter()
            .map(|d| (format!("{}/**", d.trim_end_matches('/')), json!("allow")))
            .collect();
        permission.insert("external_directory".into(), Value::Object(allowed));
    }
    if read_only {
        // Merged after the agent's own rules: they win over `plan`'s "allow everything else".
        permission.insert("edit".into(), json!("deny"));
        permission.insert("bash".into(), json!("deny"));
    }
    if !permission.is_empty() {
        config.insert("permission".into(), Value::Object(permission));
    }
    if let Some(plugin) = events_plugin(data_dir) {
        config.insert("plugin".into(), json!([format!("file://{}", agent_path(&plugin))]));
    }
    Value::Object(config)
}

/// The headers of AVA's servers, from AVA's terminal when the agent starts (`{env:…}`): no token in any file.
fn ava_headers() -> Value {
    json!({
        "Authorization": format!("Bearer {{env:{PROJECT_VARIABLE}}}"),
        "X-Ava-Agent": format!("{{env:{AGENT_VARIABLE}}}"),
        MEMBER_HEADER: format!("{{env:{MEMBER_VARIABLE}}}"),
        "X-Ava-Branch": format!("{{env:{BRANCH_VARIABLE}}}"),
        TERMINAL_HEADER: format!("{{env:{TERMINAL_VARIABLE}}}"),
        ASK_WAIT_HEADER: CLIENT_WAIT_SECS.to_string(),
        TOKEN_HEADER: format!("{{env:{TOKEN_VARIABLE}}}"),
    })
}

/// A `.mcp.json` server as OpenCode's `mcp` entry: a command (`local`) or a URL (`remote`), `${VAR}` as `{env:VAR}`.
fn from_mcp_json(entry: &Value) -> Option<Value> {
    let text = |v: &Value| v.as_str().map(env_refs);
    if let Some(url) = entry.get("url").and_then(text) {
        let mut out = json!({ "type": "remote", "url": url });
        if let Some(Value::Object(headers)) = entry.get("headers") {
            let headers: Map<String, Value> = headers
                .iter()
                .filter_map(|(k, v)| Some((k.clone(), Value::String(text(v)?))))
                .collect();
            out["headers"] = Value::Object(headers);
        }
        return Some(out);
    }
    let command = entry.get("command").and_then(text)?;
    let mut words = vec![Value::String(command)];
    words.extend(
        entry
            .get("args")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|a| text(a).map(Value::String)),
    );
    let mut out = json!({ "type": "local", "command": words });
    if let Some(Value::Object(env)) = entry.get("env") {
        let env: Map<String, Value> = env
            .iter()
            .filter_map(|(k, v)| Some((k.clone(), Value::String(text(v)?))))
            .collect();
        out["environment"] = Value::Object(env);
    }
    Some(out)
}

/// `${VAR}` and `${VAR:-default}` (Claude Code's `.mcp.json`) as OpenCode's `{env:VAR}`.
fn env_refs(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("${") {
        out.push_str(&rest[..at]);
        let after = &rest[at + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[at..]);
            return out;
        };
        let name = after[..end].split(":-").next().unwrap_or_default();
        out.push_str(&format!("{{env:{name}}}"));
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// The path as the agent sees it: its Linux form when it runs in WSL.
fn agent_path(path: &Path) -> String {
    crate::wsl::linux_path(path).to_string_lossy().into_owned()
}

/// OpenCode's and Kilo's config files in a project's folder: what they read there besides the user's own.
const PROJECT_CONFIGS: [&str; 8] = [
    "opencode.json",
    "opencode.jsonc",
    "kilo.json",
    "kilo.jsonc",
    ".opencode/opencode.json",
    ".opencode/opencode.jsonc",
    ".kilo/kilo.json",
    ".kilo/kilo.jsonc",
];

/// A new session's worktree gets the project's OpenCode and Kilo config files git does not carry (untracked or
/// ignored): without them the session's agent would not know the project's providers.
pub fn copy_project_config(root: &Path, worktree: &Path) {
    for name in PROJECT_CONFIGS {
        let (from, to) = (root.join(name), worktree.join(name));
        if !from.is_file() || to.exists() {
            continue;
        }
        if let Some(dir) = to.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Err(e) = std::fs::copy(&from, &to) {
            eprintln!("ava: could not copy {name} to the session: {e}");
        }
    }
}

/// The folder of the launches' instructions, in the app data dir.
fn instructions_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("opencode").join("instructions")
}

/// The name of a launch's instructions file: its project (`home` for Home's), who runs (a member, the orchestrator, the
/// lead, else `agent`) and where (`terminal`, `chat`, `run`). One file each, written again when its text changes, so
/// the folder holds one per project and member rather than one per text ever given.
pub fn instructions_name(project_id: &str, member: Option<&str>, seat: crate::asks::Seat) -> String {
    let clean = |text: &str| -> String {
        text.chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect()
    };
    let project = if project_id.is_empty() {
        "home".to_owned()
    } else {
        clean(project_id)
    };
    let member = member
        .filter(|m| !m.is_empty())
        .map_or_else(|| "agent".to_owned(), clean);
    let seat = match seat {
        crate::asks::Seat::Terminal => "terminal",
        crate::asks::Seat::Chat => "chat",
        crate::asks::Seat::Run => "run",
    };
    format!("{project}.{member}.{seat}")
}

/// The instructions of a launch as a file of the app data dir, under its stable name (`agent` when none is given).
fn instructions_file(data_dir: &Path, name: &str, text: &str) -> Option<PathBuf> {
    let name = if name.is_empty() { "agent" } else { name };
    let file = instructions_dir(data_dir).join(format!("{name}.md"));
    write_if_changed(&file, text)?;
    Some(file)
}

/// How long an instructions file named by its text (AVA before stable names) is kept: a session started then may still
/// read it.
const OLD_INSTRUCTIONS_KEPT: Duration = Duration::from_secs(7 * 24 * 3600);

/// Takes out the instructions files no launch uses anymore: those of projects AVA no longer has (`known`), and the
/// ones older AVAs named by their text, once a week old. Run once per launch of AVA.
pub fn clean_instructions(data_dir: &Path, known: &[String]) {
    static DONE: std::sync::Once = std::sync::Once::new();
    DONE.call_once(|| clean_instructions_in(&instructions_dir(data_dir), known, std::time::SystemTime::now()));
}

fn clean_instructions_in(dir: &Path, known: &[String], now: std::time::SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(stem) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".md"))
        else {
            continue;
        };
        let stale = match stem.split_once('.') {
            Some((project, _)) => project != "home" && !known.iter().any(|k| k == project),
            // Named by its text: sixteen hex digits.
            None if stem.len() == 16 && stem.chars().all(|c| c.is_ascii_hexdigit()) => entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age > OLD_INSTRUCTIONS_KEPT),
            None => false,
        };
        if stale {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// AVA's events plugin, written into the app data dir (again when AVA's address changed).
fn events_plugin(data_dir: &Path) -> Option<PathBuf> {
    let file = data_dir.join("opencode").join("ava-events.js");
    let url = format!("http://{}:{PORT}/events", crate::board::wsl_host::host());
    write_if_changed(&file, &EVENTS_PLUGIN.replace("__AVA_EVENTS_URL__", &url))?;
    Some(file)
}

fn write_if_changed(file: &Path, text: &str) -> Option<()> {
    if std::fs::read_to_string(file).is_ok_and(|old| old == text) {
        return Some(());
    }
    std::fs::create_dir_all(file.parent()?).ok()?;
    std::fs::write(file, text)
        .map_err(|e| eprintln!("ava: could not write {}: {e}", file.display()))
        .ok()
}

// ---------------------------------------------------------------------------------------------------------------
// Headless runs

/// The agent a read-only run is given (OpenCode's and Kilo's own, which edits nothing but its plans).
const READ_ONLY_AGENT: &str = "plan";

/// `run --format json`, the prompt on stdin: read-only as the `plan` agent (no shell either: [`prepare`]), everything
/// allowed with `--auto`.
pub fn headless_args(model: Option<&str>, effort: Option<&str>, access: crate::runs::Access) -> Vec<String> {
    let mut out: Vec<String> = ["run", "--format", "json"].map(String::from).to_vec();
    match access {
        crate::runs::Access::ReadOnly => out.extend(["--agent".into(), READ_ONLY_AGENT.into()]),
        crate::runs::Access::Edit => {}
        crate::runs::Access::Full => out.push("--auto".into()),
    }
    if let Some(model) = model {
        out.extend(["--model".into(), model.to_owned()]);
    }
    if let Some(effort) = effort {
        out.extend(["--variant".into(), effort.to_owned()]);
    }
    out
}

/// One line of `run --format json`.
pub fn read_line(line: &str, tally: &mut Tally) {
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return;
    };
    if let Some(id) = event.get("sessionID").and_then(Value::as_str) {
        tally.conversation = Some(id.to_owned());
    }
    match event.get("type").and_then(Value::as_str).unwrap_or_default() {
        "text" => {
            if let Some(text) = event
                .pointer("/part/text")
                .and_then(Value::as_str)
                .filter(|t| !t.trim().is_empty())
            {
                tally.result = Some(text.to_owned());
            }
        }
        "step_finish" => {
            let part = event.get("part").unwrap_or(&Value::Null);
            let number = |pointer: &str| part.pointer(pointer).and_then(Value::as_u64).unwrap_or(0);
            tally.input_tokens +=
                number("/tokens/input") + number("/tokens/cache/read") + number("/tokens/cache/write");
            tally.output_tokens += number("/tokens/output") + number("/tokens/reasoning");
            if let Some(cost) = part.get("cost").and_then(Value::as_f64).filter(|c| *c > 0.0) {
                tally.cost_usd = Some(tally.cost_usd.unwrap_or(0.0) + cost);
            }
            tally.turns += 1;
        }
        "error" => tally.error = Some(error_message(&event)),
        _ => {}
    }
}

/// What an `error` event says: its message, the last one of several (the first is often a generic one).
fn error_message(event: &Value) -> String {
    event
        .pointer("/error/data/message")
        .or_else(|| event.pointer("/error/message"))
        .and_then(Value::as_str)
        .filter(|m| !m.trim().is_empty())
        .map_or_else(|| "The agent reported an error.".to_owned(), str::to_owned)
}

/// The transcript entries of one line.
pub fn entries_of(line: &str) -> Vec<Entry> {
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return Vec::new();
    };
    match event.get("type").and_then(Value::as_str).unwrap_or_default() {
        "text" => event
            .pointer("/part/text")
            .and_then(Value::as_str)
            .filter(|t| !t.trim().is_empty())
            .map(|t| vec![crate::runs::entry("text", None, t)])
            .unwrap_or_default(),
        "tool_use" => {
            let part = event.get("part").unwrap_or(&Value::Null);
            let tool = part.get("tool").and_then(Value::as_str).unwrap_or("tool");
            let input = part.pointer("/state/input").unwrap_or(&Value::Null);
            vec![crate::runs::entry("tool", Some(tool.to_owned()), tool_summary(input))]
        }
        "error" => vec![crate::runs::entry("error", None, error_message(&event))],
        _ => Vec::new(),
    }
}

/// A tool call in a line: its file, command or pattern.
fn tool_summary(input: &Value) -> String {
    ["filePath", "command", "pattern", "url", "query", "description"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
        .map(|s| s.lines().next().unwrap_or_default().chars().take(200).collect())
        .unwrap_or_else(|| crate::chat::tool_summary(input))
}

// ---------------------------------------------------------------------------------------------------------------
// Events

/// What the events plugin posted, as an event kind and its detail; `None` for what is not the plugin's.
pub fn event_of(body: &Value) -> Option<(AgentKind, String, Option<String>)> {
    let runtime = match body.get("ava_runtime")?.as_str()? {
        "kilo" => AgentKind::Kilo,
        _ => AgentKind::Opencode,
    };
    let text = |key: &str| body.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    let short = |s: &str, n: usize| {
        let s = s.trim().trim_matches('"');
        let line = s.lines().next().unwrap_or_default();
        let mut out: String = line.chars().take(n).collect();
        if out.len() < s.len() {
            out.push('…');
        }
        out
    };
    let (kind, detail) = match body.get("event")?.as_str()? {
        "started" => ("started".to_owned(), None),
        "ended" => ("ended".to_owned(), None),
        "idle" => ("idle".to_owned(), None),
        "prompt" => ("prompt".to_owned(), text("prompt").map(|p| short(p, 120))),
        "waiting" => ("waiting".to_owned(), text("message").map(|m| short(m, 120))),
        "tool" => {
            let tool = text("tool")?;
            let args = body.get("args").unwrap_or(&Value::Null);
            let arg = |key: &str| args.get(key).and_then(Value::as_str);
            let file = || arg("filePath").or(arg("path")).map(crate::events::file_label);
            match tool {
                "read" => ("reading".into(), file()),
                "edit" | "write" | "patch" | "multiedit" | "apply_patch" => ("editing".into(), file()),
                "grep" | "glob" | "list" | "codesearch" => ("searching".into(), arg("pattern").map(|p| short(p, 80))),
                "webfetch" | "websearch" => ("researching".into(), arg("url").or(arg("query")).map(|q| short(q, 80))),
                "task" => ("delegating".into(), arg("description").map(|d| short(d, 80))),
                "bash" => {
                    let command = arg("command").unwrap_or_default();
                    (crate::events::shell_kind(command).into(), Some(short(command, 100)))
                }
                // AVA's own servers' tools record their events themselves.
                t if is_own_tool(t) => return None,
                t => ("tool".into(), Some(t.to_owned())),
            }
        }
        _ => return None,
    };
    Some((runtime, kind, detail))
}

/// An MCP tool as OpenCode names it, `<server>_<tool>`: one of AVA's servers'?
fn is_own_tool(tool: &str) -> bool {
    std::iter::once("ava-boards".to_owned())
        .chain(crate::ava_mcp::SERVERS.iter().map(|s| s.name()))
        .any(|server| tool.starts_with(&format!("{server}_")))
}

// ---------------------------------------------------------------------------------------------------------------
// Models

/// A model list and when it was read.
type Listed = (Instant, Vec<String>);
/// Whose list: the CLI, and the project's folder it was listed in (none for the user's config alone).
type ListedFor = (AgentKind, Option<PathBuf>);

static MODELS: LazyLock<Mutex<HashMap<ListedFor, Listed>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// `provider/model` per line, as `models` prints them.
pub fn parse_models(text: &str) -> Vec<String> {
    let mut out: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.contains(char::is_whitespace))
        .filter(|l| l.split_once('/').is_some_and(|(p, m)| !p.is_empty() && !m.is_empty()))
        .map(str::to_owned)
        .collect();
    out.dedup();
    out
}

/// The models OpenCode or Kilo can run (`provider/model`), the custom providers of the user's config included:
/// kept ten minutes, `refresh` to ask again.
#[tauri::command]
pub async fn agent_models(
    store: tauri::State<'_, crate::store::Store>,
    kind: AgentKind,
    refresh: Option<bool>,
    project_id: Option<String>,
) -> Result<Vec<String>> {
    if !kind.opencode_family() {
        return Ok(Vec::new());
    }
    // In the project's folder, its own config's providers are listed too (`opencode.json`, `kilo.json`).
    let folder = project_id
        .filter(|id| !id.is_empty())
        .and_then(|id| crate::files::root(&store, &id).ok())
        .filter(|dir| dir.is_dir());
    let key = (kind, folder.clone());
    if refresh != Some(true)
        && let Some((at, list)) = MODELS.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
        && at.elapsed() < MODELS_KEPT
    {
        return Ok(list.clone());
    }
    let program = crate::agents::find_command(kind).ok_or_else(|| format!("{} is not installed.", kind.name()))?;
    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut command = crate::wsl::Command::new(program);
        command.arg("models").env("PATH", crate::agents::program_path());
        if let Some(folder) = &folder {
            command.current_dir(folder);
        }
        crate::agents::run(&mut command, Duration::from_secs(60))
    })
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("{} did not list its models.", kind.name()))?;
    let list = parse_models(&String::from_utf8_lossy(&output.stdout));
    MODELS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (Instant::now(), list.clone()));
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = include_str!("fixtures/opencode-run-text.jsonl");
    const TOOL: &str = include_str!("fixtures/opencode-run-tool.jsonl");
    const ERROR: &str = include_str!("fixtures/opencode-run-error.jsonl");
    const INTERNAL: &str = include_str!("fixtures/opencode-run-internal.jsonl");
    const KILO: &str = include_str!("fixtures/kilo-run-text.jsonl");

    fn tally(text: &str) -> Tally {
        let mut tally = Tally::default();
        for line in text.lines() {
            read_line(line, &mut tally);
        }
        tally
    }

    #[test]
    fn reads_a_run_of_opencode() {
        let t = tally(TEXT);
        assert_eq!(t.result.as_deref(), Some("pong"));
        assert_eq!(t.conversation.as_deref(), Some("ses_d81b78d9affeRw3qsmFGD5EcC7"));
        assert_eq!((t.input_tokens, t.output_tokens, t.turns), (14959, 24, 1));
        assert_eq!(t.cost_usd, None, "a free model costs nothing worth showing");
        assert_eq!(t.error, None);
        // A tool call, then the answer: two steps, the last text is the result.
        let t = tally(TOOL);
        assert_eq!(t.result.as_deref(), Some("hello world"));
        assert_eq!(t.turns, 2);
        assert_eq!(t.input_tokens, 14979 + 229 + 14848);
        // An internal provider declared in the config (an OpenAI-compatible endpoint): the same stream.
        assert_eq!(tally(INTERNAL).result.as_deref(), Some("internal pong"));
        // Kilo writes the same events.
        let t = tally(KILO);
        assert_eq!(t.result.as_deref(), Some("pong"));
        assert_eq!(t.output_tokens, 4 + 28);
    }

    #[test]
    fn a_failed_run_says_why() {
        let t = tally(ERROR);
        assert_eq!(
            t.error.as_deref(),
            Some("Model not found: nope/nothing. Did you mean: standardcompute?")
        );
        let (status, error) = crate::runs::settle(false, false, Some(1), &t, &[], Duration::from_secs(60));
        assert_eq!(status, crate::runs::RunStatus::Failed);
        assert!(error.unwrap().starts_with("Model not found"));
    }

    #[test]
    fn shows_a_transcript() {
        let entries: Vec<Entry> = TOOL.lines().flat_map(entries_of).collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].kind, "tool");
        assert_eq!(entries[0].title.as_deref(), Some("read"));
        assert_eq!(entries[0].text, "/Users/you/halden/checkout/a.txt");
        assert_eq!((entries[1].kind, entries[1].text.as_str()), ("text", "hello world"));
        let errors: Vec<Entry> = ERROR.lines().flat_map(entries_of).collect();
        assert_eq!(errors.last().map(|e| e.kind), Some("error"));
    }

    #[test]
    fn lists_models_custom_providers_included() {
        let list = parse_models(include_str!("fixtures/opencode-models.txt"));
        assert!(list.contains(&"opencode/big-pickle".to_owned()));
        assert!(
            list.contains(&"internal/llm-1".to_owned()),
            "a provider of opencode.json"
        );
        assert_eq!(
            parse_models(include_str!("fixtures/opencode-models-internal.txt")),
            ["internal/llm-1"]
        );
        let kilo = parse_models(include_str!("fixtures/kilo-models.txt"));
        assert!(kilo.iter().all(|m| m.starts_with("kilo/")), "{kilo:?}");
        assert!(kilo.contains(&"kilo/~anthropic/claude-sonnet-latest".to_owned()));
        assert!(parse_models("Error: not signed in\n\n").is_empty());
    }

    #[test]
    fn headless_lines() {
        use crate::runs::Access;
        assert_eq!(
            headless_args(Some("internal/llm-1"), None, Access::Edit),
            ["run", "--format", "json", "--model", "internal/llm-1"]
        );
        assert!(headless_args(None, Some("high"), Access::Full).ends_with(&[
            "--auto".into(),
            "--variant".into(),
            "high".into()
        ]));
        assert!(
            headless_args(None, None, Access::ReadOnly)
                .windows(2)
                .any(|w| w == ["--agent", "plan"])
        );
    }

    fn config(env: &[EnvChange], kind: AgentKind) -> Value {
        let (name, value) = &env[0];
        assert_eq!(name, config_variable(kind));
        serde_json::from_str(value.as_deref().unwrap()).unwrap()
    }

    #[test]
    fn instructions_have_one_file_per_project_and_member() {
        use crate::asks::Seat;
        assert_eq!(
            instructions_name("p-1", Some("dev/../x"), Seat::Terminal),
            "p-1.dev____x.terminal"
        );
        assert_eq!(instructions_name("", Some("lead"), Seat::Chat), "home.lead.chat");
        assert_eq!(instructions_name("p-1", None, Seat::Run), "p-1.agent.run");
        let dir = std::env::temp_dir().join(format!("ava-instructions-{}", uuid::Uuid::new_v4()));
        let first = instructions_file(&dir, "p-1.agent.terminal", "one").unwrap();
        let again = instructions_file(&dir, "p-1.agent.terminal", "two").unwrap();
        assert_eq!(first, again, "one file, its text replaced");
        assert_eq!(std::fs::read_to_string(&again).unwrap(), "two");
        let folder = instructions_dir(&dir);
        for name in [
            "gone.agent.run.md",
            "home.lead.chat.md",
            "0123456789abcdef.md",
            "notes.md",
        ] {
            std::fs::write(folder.join(name), "x").unwrap();
        }
        // A week and a day later: the text-named file goes, and the project AVA no longer has.
        let later = std::time::SystemTime::now() + Duration::from_secs(8 * 24 * 3600);
        clean_instructions_in(&folder, &["p-1".to_owned()], later);
        let mut left: Vec<String> = std::fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["home.lead.chat.md", "notes.md", "p-1.agent.terminal.md"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_launch_becomes_opencodes_own() {
        let dir = std::env::temp_dir().join(format!("ava-opencode-{}", uuid::Uuid::new_v4()));
        let args: Vec<String> = [
            "--add-dir",
            "/vault/members/dev",
            "/vault/projects/halden",
            "--model",
            "internal/llm-1",
            "--append-system-prompt",
            "You are \"Developer\".",
            "--append-system-prompt",
            "Worktrees go in ~/ava/sessions.",
            "Fix the login",
        ]
        .map(String::from)
        .to_vec();
        let servers = [crate::ava_mcp::Server::Board, crate::ava_mcp::Server::Ask];
        let mcp_json = json!({ "mcpServers": {
            "linear": { "type": "http", "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer ${LINEAR_KEY}" } },
            "db": { "command": "npx", "args": ["-y", "pg-mcp", "${DATABASE_URL:-postgres://localhost}"], "env": { "PGUSER": "app" } },
            "shared-one": { "command": "slow-server" }
        }});
        let shared = [("shared-one".to_owned(), "http://127.0.0.1:9131/mcp/x".to_owned())];
        let extras = Extras {
            servers: &servers,
            shared: &shared,
            mcp_json: Some(mcp_json),
            instructions: "p-1.dev.terminal".into(),
        };
        let (args, env) = prepare(AgentKind::Opencode, &dir, args, &extras);
        assert_eq!(args, ["--model", "internal/llm-1", "--prompt", "Fix the login"]);
        let given = config(&env, AgentKind::Opencode);
        let file = given["instructions"][0].as_str().unwrap();
        let text = std::fs::read_to_string(file).unwrap();
        assert_eq!(text, "You are \"Developer\".\n\nWorktrees go in ~/ava/sessions.");
        assert_eq!(
            given["permission"]["external_directory"],
            json!({ "/vault/members/dev/**": "allow", "/vault/projects/halden/**": "allow" })
        );
        let mcp = &given["mcp"];
        assert_eq!(mcp["ava-board"]["type"], "remote");
        assert_eq!(mcp["ava-board"]["headers"]["X-Ava-Token"], "{env:AVA_LOCAL_TOKEN}");
        assert_eq!(
            mcp["ava-board"]["headers"]["Authorization"],
            "Bearer {env:AVA_PROJECT_ID}"
        );
        assert!(
            mcp["ava-ask"]["timeout"].as_u64().unwrap() > 60_000,
            "long enough for ask_user"
        );
        assert_eq!(mcp["linear"]["headers"]["Authorization"], "Bearer {env:LINEAR_KEY}");
        assert_eq!(
            mcp["db"],
            json!({ "type": "local", "command": ["npx", "-y", "pg-mcp", "{env:DATABASE_URL}"], "environment": { "PGUSER": "app" } })
        );
        assert_eq!(
            mcp["shared-one"],
            json!({ "type": "remote", "url": "http://127.0.0.1:9131/mcp/x" })
        );
        let plugin = given["plugin"][0].as_str().unwrap();
        let source = std::fs::read_to_string(plugin.trim_start_matches("file://")).unwrap();
        assert!(source.contains(&format!(":{PORT}/events")) && !source.contains("__AVA_EVENTS_URL__"));
        // Kilo: its own variable; a headless run keeps its words and its prompt on stdin.
        let (args, env) = prepare(
            AgentKind::Kilo,
            &dir,
            headless_args(Some("kilo/kilo-auto/free"), None, crate::runs::Access::Edit),
            &Extras::default(),
        );
        assert_eq!(args, ["run", "--format", "json", "--model", "kilo/kilo-auto/free"]);
        // A member's headless run: its flags come before the run's words, its model and the run's are one.
        let mut member: Vec<String> = ["--model", "internal/llm-1", "--append-system-prompt", "You are QA."]
            .map(String::from)
            .to_vec();
        member.extend(headless_args(Some("internal/llm-2"), None, crate::runs::Access::Full));
        let (args, _) = prepare(AgentKind::Opencode, &dir, member, &Extras::default());
        assert_eq!(args, ["run", "--format", "json", "--auto", "--model", "internal/llm-2"]);
        assert!(config(&env, AgentKind::Kilo).get("instructions").is_none());
        assert!(
            config(&env, AgentKind::Kilo).get("permission").is_none(),
            "an edit run may run its shell"
        );
        // A chat's ACP server: `acp` alone, the lead's role and folders in the config, no flag it would not take.
        let lead: Vec<String> = [
            "--add-dir",
            "/vault",
            "--append-system-prompt",
            "You are the lead.",
            "acp",
        ]
        .map(String::from)
        .to_vec();
        let (args, env) = prepare(AgentKind::Kilo, &dir, lead, &Extras::default());
        assert_eq!(args, ["acp"]);
        let given = config(&env, AgentKind::Kilo);
        assert!(given["instructions"][0].is_string());
        assert_eq!(
            given["permission"]["external_directory"],
            json!({ "/vault/**": "allow" })
        );
        // A read-only run (a side question, a review): `plan`, and neither shell nor edits.
        let (args, env) = prepare(
            AgentKind::Opencode,
            &dir,
            headless_args(None, None, crate::runs::Access::ReadOnly),
            &Extras::default(),
        );
        assert_eq!(args, ["run", "--format", "json", "--agent", "plan"]);
        assert_eq!(
            config(&env, AgentKind::Opencode)["permission"],
            json!({ "edit": "deny", "bash": "deny" })
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_what_the_plugin_posts() {
        let event = |body: Value| event_of(&body);
        assert_eq!(
            event(
                json!({ "ava_runtime": "opencode", "event": "tool", "tool": "edit", "args": { "filePath": "/Users/x/app/src/lib/api.ts" } })
            ),
            Some((AgentKind::Opencode, "editing".into(), Some("src/lib/api.ts".into())))
        );
        assert_eq!(
            event(
                json!({ "ava_runtime": "kilo", "event": "tool", "tool": "bash", "args": { "command": "pnpm test" } })
            ),
            Some((AgentKind::Kilo, "testing".into(), Some("pnpm test".into())))
        );
        assert_eq!(
            event(json!({ "ava_runtime": "opencode", "event": "tool", "tool": "ava-board_claim_task", "args": {} })),
            None,
            "AVA's own tools record themselves"
        );
        assert_eq!(
            event(json!({ "ava_runtime": "opencode", "event": "prompt", "prompt": "\"Read a.txt\"" })),
            Some((AgentKind::Opencode, "prompt".into(), Some("Read a.txt".into())))
        );
        assert_eq!(
            event(json!({ "ava_runtime": "opencode", "event": "idle" })).map(|e| e.1),
            Some("idle".into())
        );
        assert_eq!(
            event(json!({ "ava_runtime": "opencode", "event": "waiting", "message": "Allow bash?" })).map(|e| e.1),
            Some("waiting".into())
        );
        assert!(event(json!({ "event": "idle" })).is_none(), "not the plugin's");
    }

    /// The real CLIs take AVA's config: `cargo test real_clis_take_the_config -- --ignored`.
    #[test]
    #[ignore = "needs OpenCode and Kilo installed"]
    fn real_clis_take_the_config() {
        let dir = std::env::temp_dir().join(format!("ava-opencode-real-{}", uuid::Uuid::new_v4()));
        let args: Vec<String> = [
            "--add-dir",
            "/tmp/ava-vault",
            "--append-system-prompt",
            "You are \"Developer\".",
        ]
        .map(String::from)
        .to_vec();
        let servers = [crate::ava_mcp::Server::Board];
        let extras = Extras {
            servers: &servers,
            ..Extras::default()
        };
        for kind in [AgentKind::Opencode, AgentKind::Kilo] {
            let program = crate::agents::find_command(kind).expect("installed");
            let (_, env) = prepare(kind, &dir, args.clone(), &extras);
            let mut command = crate::wsl::Command::new(program);
            command
                .args(["debug", "config"])
                .env("PATH", crate::agents::program_path());
            crate::terminal::apply_env(&mut command, &env);
            let output = crate::agents::run(&mut command, Duration::from_secs(60)).expect("answers");
            let config: Value = serde_json::from_slice(&output.stdout).expect("JSON");
            assert_eq!(config["mcp"]["ava-board"]["type"], "remote", "{kind:?}");
            assert!(
                config["instructions"][0].as_str().is_some_and(|f| f.ends_with(".md")),
                "{kind:?}"
            );
            assert_eq!(
                config["permission"]["external_directory"]["/tmp/ava-vault/**"], "allow",
                "{kind:?}"
            );
            assert!(config["plugin"].as_array().is_some_and(|p| !p.is_empty()), "{kind:?}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn env_references_become_opencodes() {
        assert_eq!(env_refs("Bearer ${KEY}"), "Bearer {env:KEY}");
        assert_eq!(env_refs("${A:-x}/${B}"), "{env:A}/{env:B}");
        assert_eq!(env_refs("plain"), "plain");
        assert_eq!(env_refs("broken ${X"), "broken ${X");
    }
}
