//! The task boards as an MCP server, for Claude Code, Codex or any MCP client: `http://127.0.0.1:9130/mcp`
//! (streamable HTTP, plain JSON answers). It reads and writes through the store, as the UI does, and tells the UI so the
//! board follows. Only this Mac reaches it: it listens on 127.0.0.1, and refuses a request whose Host is not that
//! address (DNS rebinding) or that comes from a web page (an Origin header). On Windows, with WSL in NAT mode, it
//! listens on the Windows side of WSL's network too, where agents in WSL reach it, with the same checks (`wsl_host`).
//!
//! Every request, on every path (`/mcp`, `/ide`, `/events`), carries AVA's local token in the `X-Ava-Token` header, or
//! is refused (401). The token is made once and kept in `local-token` in the app data dir (the user's alone, 0600); it
//! is the authority. The bearer token is something else: the project an agent works in (`AVA_PROJECT_ID`), which only
//! says which board is its own. Clients get the token two ways:
//! - Configs that outlive AVA's terminals hold it as it is, so an agent started from another app works too: Claude
//!   Code's user-scope `ava-boards` (`claude mcp add --header`), Codex's `[mcp_servers.ava-boards] http_headers` in
//!   `config.toml`. AVA rewrites them at launch when the token is missing or
//!   another (`migrate`), so nobody has to add the boards again.
//! - What AVA passes on a command line reads it from `AVA_LOCAL_TOKEN`, set in AVA's terminals, so it never shows in
//!   `ps`: Codex's `-c` overrides (`codex_args`) and the hooks that post to `/events` (events.rs).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::store::{Data, Project, Store};
use crate::tasks::{self, NewTask, Priority, Size, Status, TaskFields, TaskType};
use crate::workflow;

pub mod wsl_host;

pub const PORT: u16 = 9130;

/// The header that carries AVA's local token, on every request.
pub const TOKEN_HEADER: &str = "X-Ava-Token";
/// The environment variable that carries the token in AVA's terminals.
pub const TOKEN_VARIABLE: &str = "AVA_LOCAL_TOKEN";
/// The file in the app data dir that keeps the token across launches.
const TOKEN_FILE: &str = "local-token";
/// What a client without the token, or with another, is told.
const UNAUTHORIZED: &str = "AVA Code refused the request: it lacks AVA's local token (the X-Ava-Token header), or has \
    an old one. Add AVA's MCP server again from AVA's Settings, Agents.";

static TOKEN: OnceLock<String> = OnceLock::new();

/// Reads AVA's local token from the app data dir, or makes it the first time. Called once, before the server starts.
pub fn open_token(data_dir: &Path) -> &'static str {
    TOKEN.get_or_init(|| load_token(&data_dir.join(TOKEN_FILE)))
}

/// AVA's local token; empty before `open_token`, and then every request is refused.
pub fn token() -> &'static str {
    TOKEN.get().map_or("", String::as_str)
}

/// The token kept in `file`, or a new one written there, readable by the user alone.
fn load_token(file: &Path) -> String {
    if let Ok(text) = std::fs::read_to_string(file) {
        let text = text.trim();
        if text.len() >= 32 && text.chars().all(|c| c.is_ascii_hexdigit()) {
            restrict(file);
            return text.to_owned();
        }
    }
    let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    if let Ok(mut out) = options.open(file) {
        let _ = out.write_all(token.as_bytes());
    }
    restrict(file);
    token
}

/// The token is the key to the server: its file is the user's alone.
fn restrict(file: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = file;
}

/// Compares in a time that does not depend on where the token differs.
fn same(given: &str, token: &str) -> bool {
    given.len() == token.len() && given.bytes().zip(token.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// Starts the server; nothing when the port is taken (another AVA runs).
pub fn start(app: AppHandle) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", PORT)) else {
        return;
    };
    let wsl_app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || serve(stream, &app));
        }
    });
    wsl_host::listen(PORT, move |stream| {
        let app = wsl_app.clone();
        std::thread::spawn(move || serve(stream, &app));
    });
}

/// The address an MCP client is given: on Windows, the one agents in WSL reach (`wsl_host`).
#[tauri::command]
pub fn board_mcp_url() -> String {
    format!("http://{}:{PORT}/mcp", wsl_host::host())
}

/// The boards' URL an agent's config must hold, checked on Windows only, where it follows WSL's network.
fn expected_url() -> Option<String> {
    crate::wsl::ACTIVE.then(board_mcp_url)
}

/// The header any other MCP client sends, with the token.
#[tauri::command]
pub fn board_mcp_header() -> String {
    format!("{TOKEN_HEADER}: {}", token())
}

/// The environment variable that carries the project an agent works in, sent to the server as a bearer token.
pub const PROJECT_VARIABLE: &str = "AVA_PROJECT_ID";
/// The agent AVA started in a terminal (`claude`, `codex`), sent as the `X-Ava-Agent` header.
pub const AGENT_VARIABLE: &str = "AVA_AGENT";
/// The git branch it started on, sent as the `X-Ava-Branch` header: claims on a shared board are by branch.
pub const BRANCH_VARIABLE: &str = "AVA_BRANCH";
/// The environment variable that carries the team member an agent runs as, sent in the `X-AVA-Member` header.
pub const MEMBER_VARIABLE: &str = "AVA_MEMBER_ID";
/// The header that says which team member calls (`bots::Member::id`), or `lead` or `orchestrator`.
pub const MEMBER_HEADER: &str = "X-AVA-Member";
/// The header that names the AVA terminal an agent runs in: where a late answer to its ask is typed.
pub const TERMINAL_HEADER: &str = "X-Ava-Terminal";
/// The header that says how long the client waits for a tool call, in seconds: `ask_user` answers before that.
pub const ASK_WAIT_HEADER: &str = "X-Ava-Ask-Wait";
/// The environment variable that carries the terminal's tag (`<run nonce>-<pty id>`) in AVA's agent terminals.
pub const TERMINAL_VARIABLE: &str = "AVA_TERMINAL_ID";
/// What the clients AVA sets up say they wait (`X-Ava-Ask-Wait`), in seconds.
pub const CLIENT_WAIT_SECS: u64 = 3600;
/// Their own timeout for a tool call, in seconds: a minute more, so the server always answers first.
pub const CLIENT_TIMEOUT_SECS: u64 = 3660;

/// Whether `value` has the shape of a terminal's tag: 8 lowercase hex digits (the run's nonce), a dash, the PTY's id.
pub(crate) fn terminal_tag_shape(value: &str) -> bool {
    value.split_once('-').is_some_and(|(nonce, id)| {
        nonce.len() == 8
            && nonce.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            && (1..=9).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_digit())
    })
}

/// Who calls the server: the project an agent was launched in (bearer token) and the team member it runs as, or
/// the lead (Home's chat). Both are empty for an agent started outside AVA.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Caller {
    pub project: Option<String>,
    pub member: Option<String>,
    /// The agent AVA started (`AVA_AGENT`): the author of its changes when it is no team member.
    pub agent: Option<String>,
    /// The git branch it started on (`AVA_BRANCH`): its claims on a shared board.
    pub branch: Option<String>,
    /// The AVA terminal it runs in (`AVA_TERMINAL_ID`, `<run nonce>-<pty id>`): where a late answer to its ask is typed.
    pub terminal: Option<String>,
    /// How long its client waits for a tool call, in seconds (`X-Ava-Ask-Wait`): absent for a client AVA did not set up.
    pub ask_wait: Option<u64>,
    /// Whether AVA gave it its own servers at launch (`X-Ava-Servers`, ava_mcp.rs): the old `/mcp` then lists nothing.
    pub split: bool,
}

impl Caller {
    /// The lead: the user's agent in Home's chat, across every project (`X-AVA-Member: lead`, no project).
    pub fn lead(&self) -> bool {
        self.member.as_deref() == Some(crate::bots::LEAD)
    }

    /// The project's orchestrator session (`X-AVA-Member: orchestrator`): it leads its project's board and team.
    pub fn orchestrator(&self) -> bool {
        self.project.is_some() && self.member.as_deref() == Some(crate::bots::ORCHESTRATOR)
    }

    /// The team member's id, the lead and the orchestrator aside.
    pub fn member_id(&self) -> Option<&str> {
        self.member
            .as_deref()
            .filter(|m| *m != crate::bots::LEAD && *m != crate::bots::ORCHESTRATOR)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum McpState {
    Missing,
    Added,
    /// Added before agents said which project they work in: added again, it does.
    Outdated,
}

/// Whether an agent already has the boards among its MCP servers: its own CLI says (`mcp get ava-boards`).
#[tauri::command]
pub async fn board_mcp_status(
    store: tauri::State<'_, Store>,
    agent: crate::agents::AgentKind,
) -> Result<McpState, String> {
    use crate::agents::AgentKind;
    if !matches!(agent, AgentKind::Claude | AgentKind::Codex) {
        return Ok(McpState::Missing);
    }
    let (program, env) = crate::agents::active_launch(&store, agent)?;
    crate::github::blocking(move || {
        let mut command = command_for(&program, &env);
        command.args(["mcp", "get", "ava-boards"]);
        let Some(out) = crate::agents::run(&mut command, std::time::Duration::from_secs(20)) else {
            return Ok(McpState::Missing);
        };
        if !out.status.success() {
            return Ok(McpState::Missing);
        }
        // Codex gets the project when AVA launches it (`codex_args`), and the token, the wait and its timeout from its
        // config.toml; Claude Code gets them from the headers added here, and its timeout in `.claude.json`. Installs
        // from before the agent header, the token or the asks' wait are outdated too.
        let current = if agent == AgentKind::Claude {
            let said = String::from_utf8_lossy(&out.stdout);
            let headers = [
                PROJECT_VARIABLE,
                "X-Ava-Agent",
                MEMBER_VARIABLE,
                "X-Ava-Branch",
                TERMINAL_VARIABLE,
                ASK_WAIT_HEADER,
                crate::ava_mcp::SERVERS_VARIABLE,
                &format!("{TOKEN_HEADER}: {}", token()),
            ]
            .iter()
            .all(|part| said.contains(part));
            let config = crate::agents::read_json(&claude_config(&env));
            headers && !config.is_some_and(|config| claude_needs_update(&config, token(), expected_url().as_deref()))
        } else {
            std::fs::read_to_string(codex_config(&env))
                .is_ok_and(|config| codex_with_token(&config, token(), expected_url().as_deref()).is_none())
        };
        Ok(if current { McpState::Added } else { McpState::Outdated })
    })
    .await
}

/// Adds the boards to an agent's MCP servers, for every project (user scope), through its own CLI.
#[tauri::command]
pub fn board_mcp_install(store: tauri::State<'_, Store>, agent: crate::agents::AgentKind) -> Result<(), String> {
    let (program, env) = crate::agents::active_launch(&store, agent)?;
    install(agent, &program, &env)
}

/// Brings the boards the agents already have up to AVA's token, the asks' headers and their timeout, in every account:
/// run at launch, so an install from before them, or with another token, keeps working without a click. Nothing for an
/// agent without the boards.
pub fn migrate(store: &Store) {
    use crate::agents::AgentKind;
    if token().is_empty() {
        return;
    }
    for (program, env) in crate::agents::every_launch(store, AgentKind::Claude) {
        let config = std::fs::read_to_string(claude_config(&env))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        if config.is_some_and(|config| claude_needs_update(&config, token(), expected_url().as_deref())) {
            let _ = install(AgentKind::Claude, &program, &env);
        }
    }
    for (_, env) in crate::agents::every_launch(store, AgentKind::Codex) {
        let _ = write_codex_boards(&codex_config(&env), token(), expected_url().as_deref());
    }
}

/// The agent's CLI, with the environment of its account.
fn command_for(program: &Path, env: &[crate::agents::EnvChange]) -> crate::wsl::Command {
    let mut command = crate::wsl::Command::new(program);
    for (key, value) in env {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    command
}

/// Adds the boards to the agent of one account, with the token, through its own CLI.
fn install(agent: crate::agents::AgentKind, program: &Path, env: &[crate::agents::EnvChange]) -> Result<(), String> {
    use crate::agents::AgentKind;
    let url = board_mcp_url();
    let args = match agent {
        AgentKind::Claude => claude_add_args(&url, token()),
        AgentKind::Codex => ["mcp", "add", "ava-boards", "--url", &url].map(str::to_owned).to_vec(),
        _ => return Err("Only Claude Code and Codex are set up from AVA; give the address to the others.".into()),
    };
    let cli = |args: &[String]| command_for(program, env).args(args).output().map_err(|e| e.to_string());
    // An older entry, without the project header or the token, goes first.
    if agent == AgentKind::Claude {
        let _ = cli(&["mcp", "remove", "--scope", "user", "ava-boards"].map(str::to_owned));
    }
    let out = cli(&args)?;
    let said = String::from_utf8_lossy(&out.stderr).to_string() + &String::from_utf8_lossy(&out.stdout);
    // Already added: nothing to do, but the token.
    if !(out.status.success() || said.contains("already exists")) {
        return Err(said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("The agent refused.")
            .trim()
            .to_owned());
    }
    // `claude mcp add` takes no timeout: it goes into the account's `.claude.json`. `codex mcp add` takes no header
    // either: the token, the wait and the timeout go into config.toml.
    match agent {
        AgentKind::Claude => write_claude_timeout(&claude_config(env)),
        _ => write_codex_boards(&codex_config(env), token(), expected_url().as_deref()),
    }
}

/// `claude mcp add` for the boards: the project, agent, member, branch and terminal come from AVA's terminals (empty
/// elsewhere), the token as it is, so a Claude Code started from another app reaches the boards too, and how long it
/// waits for `ask_user` (its `timeout`, written after, lets it).
fn claude_add_args(url: &str, token: &str) -> Vec<String> {
    let headers = [
        format!("Authorization: Bearer ${{{PROJECT_VARIABLE}:-}}"),
        format!("X-Ava-Agent: ${{{AGENT_VARIABLE}:-}}"),
        format!("{MEMBER_HEADER}: ${{{MEMBER_VARIABLE}:-}}"),
        format!("X-Ava-Branch: ${{{BRANCH_VARIABLE}:-}}"),
        format!("{TERMINAL_HEADER}: ${{{TERMINAL_VARIABLE}:-}}"),
        format!("{ASK_WAIT_HEADER}: {CLIENT_WAIT_SECS}"),
        format!(
            "{}: ${{{}:-}}",
            crate::ava_mcp::SERVERS_HEADER,
            crate::ava_mcp::SERVERS_VARIABLE
        ),
        format!("{TOKEN_HEADER}: {token}"),
    ];
    let mut args = [
        "mcp",
        "add",
        "--scope",
        "user",
        "--transport",
        "http",
        "ava-boards",
        url,
    ]
    .map(str::to_owned)
    .to_vec();
    for header in headers {
        args.push("--header".into());
        args.push(header);
    }
    args
}

/// Claude Code's `.claude.json` for an account: in `CLAUDE_CONFIG_DIR`, or the home folder's.
fn claude_config(env: &[crate::agents::EnvChange]) -> PathBuf {
    account_dir(env, "CLAUDE_CONFIG_DIR").map_or_else(
        || crate::agents::home().join(".claude.json"),
        |dir| dir.join(".claude.json"),
    )
}

/// Codex's `config.toml` for an account: in `CODEX_HOME`, or `~/.codex`.
fn codex_config(env: &[crate::agents::EnvChange]) -> PathBuf {
    account_dir(env, "CODEX_HOME")
        .unwrap_or_else(|| crate::agents::home().join(".codex"))
        .join("config.toml")
}

fn account_dir(env: &[crate::agents::EnvChange], variable: &str) -> Option<PathBuf> {
    env.iter()
        .find(|(key, _)| key == variable)
        .and_then(|(_, value)| value.as_deref())
        .map(PathBuf::from)
}

/// Whether Claude Code's user-scope boards lack the token, or have another one.
/// Claude Code's config with the boards' `timeout` (ms) long enough for `ask_user`, the rest kept: `None` when it has
/// no boards, or a timeout at least that long already.
pub(crate) fn claude_with_timeout(config: &Value) -> Option<Value> {
    let wanted = CLIENT_TIMEOUT_SECS * 1000;
    let boards = config.pointer("/mcpServers/ava-boards")?.as_object()?;
    if boards
        .get("timeout")
        .and_then(Value::as_u64)
        .is_some_and(|t| t >= wanted)
    {
        return None;
    }
    let mut config = config.clone();
    config
        .pointer_mut("/mcpServers/ava-boards")?
        .as_object_mut()?
        .insert("timeout".into(), json!(wanted));
    Some(config)
}

/// Puts the boards' timeout into an account's `.claude.json`, as `memory::trust_folder` trusts a folder there.
fn write_claude_timeout(path: &Path) -> Result<(), String> {
    crate::agents::rewrite_config(path, |text| {
        let config = claude_with_timeout(&serde_json::from_str(text).ok()?)?;
        serde_json::to_string_pretty(&config).ok()
    })
    .map(|_| ())
    .map_err(|e| format!("Could not update {}: {e}", path.display()))
}

/// Whether Claude Code's user-scope boards need adding again: the token missing or another one, a header of the asks
/// missing, a timeout too short for `ask_user`, or another URL than `url` when one is given (Windows).
fn claude_needs_update(config: &Value, token: &str, url: Option<&str>) -> bool {
    config.pointer("/mcpServers/ava-boards").is_some_and(|boards| {
        let header = |name: &str| boards.get("headers").and_then(|h| h.get(name)).and_then(Value::as_str);
        header(TOKEN_HEADER) != Some(token)
            || [TERMINAL_HEADER, ASK_WAIT_HEADER, crate::ava_mcp::SERVERS_HEADER]
                .iter()
                .any(|h| header(h).is_none())
            || claude_with_timeout(config).is_some()
            || url.is_some_and(|url| boards.get("url").and_then(Value::as_str) != Some(url))
    })
}

/// Puts the token, the wait and the timeout into an account's Codex config, when it has the boards without them, and
/// the URL when one is given (Windows) and it holds another.
fn write_codex_boards(path: &Path, token: &str, url: Option<&str>) -> Result<(), String> {
    crate::agents::rewrite_config(path, |config| codex_with_token(config, token, url))
        .map(|_| ())
        .map_err(|e| format!("Could not update {}: {e}", path.display()))
}

/// `config.toml` with the token and the asks' wait (`X-Ava-Ask-Wait`) among the boards' `http_headers`, the other
/// headers kept, a `tool_timeout_sec` long enough for `ask_user` (an older, shorter one replaced), and `url` when one
/// is given; `None` when it has them all already, has no `[mcp_servers.ava-boards]` table, or would not read back.
fn codex_with_token(config: &str, token: &str, url: Option<&str>) -> Option<String> {
    let wait = CLIENT_WAIT_SECS.to_string();
    type Headers = Vec<(String, String)>;
    // The boards' headers, whether their timeout is long enough, and whether their URL is the one wanted.
    let boards_of = |text: &str| -> Option<(Headers, bool, bool)> {
        let table: toml::Table = text.parse().ok()?;
        let boards = table.get("mcp_servers")?.get("ava-boards")?.as_table()?;
        let headers = boards
            .get("http_headers")
            .and_then(toml::Value::as_table)
            .map(|headers| {
                headers
                    .iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                    .collect()
            })
            .unwrap_or_default();
        let timeout = boards.get("tool_timeout_sec").and_then(|t| {
            t.as_integer()
                .and_then(|t| u64::try_from(t).ok())
                .or_else(|| t.as_float().map(|t| t as u64))
        });
        let located = url.is_none_or(|url| boards.get("url").and_then(toml::Value::as_str) == Some(url));
        Some((headers, timeout.is_some_and(|t| t >= CLIENT_TIMEOUT_SECS), located))
    };
    let has =
        |headers: &[(String, String)], name: &str, value: &str| headers.iter().any(|(k, v)| k == name && v == value);
    let current = |headers: &[(String, String)], timed: bool, located: bool| {
        timed && located && has(headers, TOKEN_HEADER, token) && has(headers, ASK_WAIT_HEADER, &wait)
    };
    let (mut headers, timed, located) = boards_of(config)?;
    if current(&headers, timed, located) {
        return None;
    }
    headers.retain(|(k, _)| k != TOKEN_HEADER && k != ASK_WAIT_HEADER);
    headers.push((TOKEN_HEADER.to_owned(), token.to_owned()));
    headers.push((ASK_WAIT_HEADER.to_owned(), wait.clone()));
    // A JSON string is a TOML basic string.
    let quoted = |s: &str| serde_json::to_string(s).unwrap_or_default();
    let pairs: Vec<String> = headers
        .iter()
        .map(|(k, v)| format!("{} = {}", quoted(k), quoted(v)))
        .collect();
    let mut wanted = vec![("http_headers", format!("http_headers = {{ {} }}", pairs.join(", ")))];
    if !timed {
        wanted.push(("tool_timeout_sec", format!("tool_timeout_sec = {CLIENT_TIMEOUT_SECS}")));
    }
    if let Some(url) = url.filter(|_| !located) {
        wanted.push(("url", format!("url = {}", quoted(url))));
    }
    let mut lines: Vec<String> = config.lines().map(str::to_owned).collect();
    let start = lines
        .iter()
        .position(|l| matches!(l.trim(), "[mcp_servers.ava-boards]" | "[mcp_servers.\"ava-boards\"]"))?;
    let end = lines[start + 1..]
        .iter()
        .position(|l| l.trim_start().starts_with('['))
        .map_or(lines.len(), |i| start + 1 + i);
    // Each key replaces its older line in the table, or comes first in it.
    let mut new = Vec::new();
    for (key, line) in wanted {
        let old = (start + 1..end).find(|&i| {
            lines[i]
                .trim_start()
                .strip_prefix(key)
                .is_some_and(|rest| rest.trim_start().starts_with('='))
        });
        match old {
            Some(i) => lines[i] = line,
            None => new.push(line),
        }
    }
    lines.splice(start + 1..start + 1, new);
    let mut out = lines.join("\n");
    if config.ends_with('\n') {
        out.push('\n');
    }
    boards_of(&out)
        .is_some_and(|(headers, timed, located)| current(&headers, timed, located))
        .then_some(out)
}

/// What Codex is told when AVA launches it in a project: AVA's editor as an MCP server (`ava-ide`), and AVA's servers
/// the project gives (`servers`, ava_mcp.rs; `in_project`: false for the lead), its user-scope `ava-boards` turned off
/// for the launch; with none, the project for the boards, if it has them. The token comes from AVA's terminal
/// (`AVA_LOCAL_TOKEN`), never on the command line.
pub fn codex_args(
    codex_home: Option<&std::path::Path>,
    servers: &[crate::ava_mcp::Server],
    in_project: bool,
) -> Vec<String> {
    let mut args = vec![
        "-c".to_owned(),
        format!("mcp_servers.ava-ide.url=\"http://{}:{PORT}/ide\"", wsl_host::host()),
        "-c".to_owned(),
        format!("mcp_servers.ava-ide.env_http_headers={{ \"{TOKEN_HEADER}\" = \"{TOKEN_VARIABLE}\" }}"),
    ];
    if servers.is_empty() {
        args.extend(board_args(codex_home));
    } else {
        args.extend(crate::ava_mcp::codex_args(
            servers,
            has_codex_boards(codex_home),
            in_project,
        ));
    }
    args
}

/// Whether the account's Codex config has the user-scope `ava-boards`.
fn has_codex_boards(codex_home: Option<&std::path::Path>) -> bool {
    let home = codex_home.map_or_else(|| crate::agents::home().join(".codex"), std::path::Path::to_path_buf);
    std::fs::read_to_string(home.join("config.toml")).is_ok_and(|config| {
        config
            .lines()
            .any(|l| matches!(l.trim(), "[mcp_servers.ava-boards]" | "[mcp_servers.\"ava-boards\"]"))
    })
}

fn board_args(codex_home: Option<&std::path::Path>) -> Vec<String> {
    if has_codex_boards(codex_home) {
        vec![
            "-c".into(),
            format!("mcp_servers.ava-boards.bearer_token_env_var=\"{PROJECT_VARIABLE}\""),
            "-c".into(),
            format!(
                "mcp_servers.ava-boards.env_http_headers={{ \"X-Ava-Agent\" = \"{AGENT_VARIABLE}\", \"{MEMBER_HEADER}\" = \"{MEMBER_VARIABLE}\", \"X-Ava-Branch\" = \"{BRANCH_VARIABLE}\", \"{TERMINAL_HEADER}\" = \"{TERMINAL_VARIABLE}\", \"{TOKEN_HEADER}\" = \"{TOKEN_VARIABLE}\" }}"
            ),
            // Long enough for `ask_user`, whatever config.toml says.
            "-c".into(),
            format!("mcp_servers.ava-boards.tool_timeout_sec={CLIENT_TIMEOUT_SECS}"),
        ]
    } else {
        Vec::new()
    }
}

/// A request's first line and headers.
#[derive(Debug, Default)]
struct Head {
    method: String,
    path: String,
    length: usize,
    host: String,
    origin: bool,
    /// AVA's local token, as the client sent it (`X-Ava-Token`).
    token: Option<String>,
    /// The project an agent launched by AVA works in, sent as a bearer token (`AVA_PROJECT_ID`), and the member it
    /// runs as (`AVA_MEMBER_ID`).
    caller: Caller,
}

impl Head {
    fn under(&self, root: &str) -> bool {
        self.path == root || self.path.starts_with(&format!("{root}/")) || self.path.starts_with(&format!("{root}?"))
    }
}

fn read_head(reader: &mut impl BufRead) -> Option<Head> {
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut words = line.split_whitespace();
    let mut head = Head {
        method: words.next().unwrap_or_default().to_owned(),
        path: words.next().unwrap_or_default().to_owned(),
        ..Head::default()
    };
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
            break;
        }
        let Some((name, value)) = header.split_once(':') else {
            continue;
        };
        let value = value.trim();
        let given = || Some(value.to_owned()).filter(|v| !v.is_empty());
        if name.eq_ignore_ascii_case(TERMINAL_HEADER) {
            head.caller.terminal = Some(value.to_owned()).filter(|v| terminal_tag_shape(v));
            continue;
        }
        if name.eq_ignore_ascii_case(ASK_WAIT_HEADER) {
            head.caller.ask_wait = value.parse().ok();
            continue;
        }
        if name.eq_ignore_ascii_case(crate::ava_mcp::SERVERS_HEADER) {
            head.caller.split = !value.is_empty();
            continue;
        }
        match name.to_ascii_lowercase().as_str() {
            "content-length" => head.length = value.parse().unwrap_or(0),
            "host" => head.host = value.to_owned(),
            "origin" => head.origin = true,
            "x-ava-token" => head.token = given(),
            "x-ava-agent" => head.caller.agent = given(),
            "x-ava-branch" => head.caller.branch = given(),
            "authorization" => {
                head.caller.project = value
                    .strip_prefix("Bearer ")
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned);
            }
            "x-ava-member" => head.caller.member = given(),
            _ => {}
        }
    }
    Some(head)
}

/// Why a request is refused, before its body is read: a web page or another Host (403), no token or another one
/// (401, with a JSON-RPC error that tells the agent what to do), anything but a POST (405).
fn refusal(head: &Head, token: &str) -> Option<(&'static str, Option<Value>)> {
    // This Mac only (and WSL's side of it, on Windows). A page in a browser sends an Origin: refused.
    let local = [format!("127.0.0.1:{PORT}"), format!("localhost:{PORT}")];
    if head.origin || !(local.contains(&head.host) || wsl_host::serves(&head.host, PORT)) {
        return Some(("403 Forbidden", None));
    }
    if token.is_empty() || !head.token.as_deref().is_some_and(|given| same(given, token)) {
        let error = json!({
            "jsonrpc": "2.0", "id": null,
            "error": { "code": -32001, "message": UNAUTHORIZED },
        });
        return Some(("401 Unauthorized", Some(error)));
    }
    if head.method != "POST" {
        return Some(("405 Method Not Allowed", None));
    }
    None
}

fn serve(mut stream: TcpStream, app: &AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(reader_stream) = stream.try_clone() else { return };
    let mut reader = BufReader::new(reader_stream);
    let Some(head) = read_head(&mut reader) else {
        return;
    };
    if let Some((status, body)) = refusal(&head, token()) {
        return reply(&mut stream, status, body);
    }
    // `/ide`: AVA's editor for Codex and other agents (ide.rs); `/events`, what agents do (events.rs); anything else,
    // the boards.
    let (editor, events) = (head.under("/ide"), head.under("/events"));
    let caller = &head.caller;
    // A hook's payload carries the file an agent writes: more room there.
    let limit = if events { 8 << 20 } else { 1 << 20 };
    let mut body = vec![0; head.length.min(limit)];
    if reader.read_exact(&mut body).is_err() {
        return;
    }
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return reply(&mut stream, "400 Bad Request", None);
    };
    if events {
        crate::events::posted(
            app,
            &request,
            caller.project.as_deref(),
            caller.member.as_deref(),
            caller.terminal.as_deref(),
        );
        return reply(&mut stream, "202 Accepted", None);
    }
    let answered = if editor {
        crate::ide::mcp_answer(&request, app)
    } else {
        // One of AVA's servers (`/mcp/board`…), or the old `/mcp` with every tool.
        let at = crate::ava_mcp::endpoint(&head.path);
        if at == crate::ava_mcp::Endpoint::Unknown {
            let error = json!({
                "jsonrpc": "2.0", "id": request.get("id").cloned().unwrap_or(Value::Null),
                "error": { "code": -32601, "message": format!("AVA serves no MCP server at {}.", head.path) },
            });
            return reply(&mut stream, "404 Not Found", Some(error));
        }
        // `ask_user` waits for the user: it stops when the client hangs up.
        let gone = || client_gone(&stream);
        answer(&request, app, caller, at, &gone)
    };
    match answered {
        Some(answer) => reply(&mut stream, "200 OK", Some(answer)),
        None => reply(&mut stream, "202 Accepted", None),
    }
}

/// Whether the client hung up: a peek that reads the end of the stream, or fails for another reason than "nothing yet".
/// It peeks through a clone with a short read timeout, which bears on reads only: the socket stays blocking, so a large
/// reply written after it goes out whole. (The body was read already: nothing else reads from this socket.)
///
/// A half-closed socket counts as gone: a client that shut its writing side while still reading reads as one that left
/// (no MCP client does that today). And bytes it sent after the body (a pipelined request) hide a hang-up: the peek
/// sees them, not the end behind them, so such a client is waited for to the end of the wait.
fn client_gone(stream: &TcpStream) -> bool {
    let Ok(probe) = stream.try_clone() else {
        return true;
    };
    if probe.set_read_timeout(Some(Duration::from_millis(1))).is_err() {
        return false;
    }
    let mut byte = [0u8; 1];
    match probe.peek(&mut byte) {
        Ok(0) => true,
        Ok(_) => false,
        Err(e) => !matches!(
            e.kind(),
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut | std::io::ErrorKind::Interrupted
        ),
    }
}

fn reply(stream: &mut TcpStream, status: &str, body: Option<Value>) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
}

/// The JSON-RPC answer; `None` for a notification.
/// The author of an agent's changes: `agent/claude`, or `agent` when it did not say which it is.
fn actor_of(agent: Option<&str>) -> String {
    match agent {
        Some(kind) if kind.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && kind.len() <= 32 => {
            format!("{}/{kind}", tasks::AGENT)
        }
        _ => tasks::AGENT.to_owned(),
    }
}

/// What every client is told at `initialize` (Claude Code shows it to the model).
const INSTRUCTIONS: &str = "The task boards of the projects in AVA Code and their teams of agents: the shared state of \
    the work, which tasks there are, who holds each one and what the team says to each other. The user reads the same \
    board and messages in AVA. When you would ask the user to choose, call ask_user: they answer from AVA's inbox.";

/// `gone` says whether the client hung up, for the calls that wait.
fn answer(
    request: &Value,
    app: &AppHandle,
    caller: &Caller,
    at: crate::ava_mcp::Endpoint,
    gone: &dyn Fn() -> bool,
) -> Option<Value> {
    let id = request.get("id")?.clone();
    let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
    let result = match method {
        "initialize" => {
            let name = match at {
                crate::ava_mcp::Endpoint::Server(server) => format!("ava-code-{}", server.slug()),
                _ => "ava-code-boards".to_owned(),
            };
            json!({
                "protocolVersion": request.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-03-26")),
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": name, "version": env!("CARGO_PKG_VERSION") },
                "instructions": crate::ava_mcp::instructions(at, caller, INSTRUCTIONS),
            })
        }
        "tools/list" => json!({ "tools": crate::ava_mcp::tools(at, caller, every_tool(caller)) }),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let args = request.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            let text = |r: Result<String, String>| r.map(|text| vec![json!({ "type": "text", "text": text })]);
            // The design tools and the asks answer with content blocks of their own (a capture is an image).
            let content = match (crate::ava_mcp::misplaced(at, name), route(name)) {
                (Some(refused), _) => Err(refused),
                (None, Route::Design) => crate::design::mcp::call(name, &args, app, caller),
                (None, Route::Asks) => crate::asks::mcp::call(name, &args, app, caller, gone),
                (None, Route::Memory) => text(crate::memory_mcp::call(name, &args, app, caller)),
                (None, Route::Pages) => text(crate::pages::call(name, &args, app, caller)),
                (None, Route::Boards) => text(call(name, &args, app, caller)),
            };
            match content {
                Ok(blocks) => json!({ "content": blocks }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }
        }
        "ping" => json!({}),
        _ => {
            return Some(json!({
                "jsonrpc": "2.0", "id": id,
                "error": { "code": -32601, "message": format!("{method} is not supported") },
            }));
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// The tools whose calls go to the Design view's canvas (`design::mcp`).
const DESIGN_PREFIX: &str = "design_";
/// The tools whose calls go to the asks (`asks::mcp`).
const ASK_PREFIX: &str = "ask_";

/// Which module answers a tool.
#[derive(Debug, PartialEq, Eq)]
enum Route {
    Boards,
    Design,
    Asks,
    Memory,
    Pages,
}

fn route(name: &str) -> Route {
    if name.starts_with(DESIGN_PREFIX) {
        Route::Design
    } else if name.starts_with(ASK_PREFIX) {
        Route::Asks
    } else if name.starts_with(crate::memory_mcp::PREFIX) {
        Route::Memory
    } else if name.starts_with(crate::pages::PREFIX) {
        Route::Pages
    } else {
        Route::Boards
    }
}

/// The tools the caller sees: a team member sees its own work (setting up teams and bots is for the lead and the user's
/// agents); everyone sees the canvas's and the asks', whose writes follow the boards' rules.
fn listed(caller: &Caller) -> Vec<Value> {
    let mut all = tools();
    let member = caller.member_id().is_some();
    if !member {
        all.extend(crate::delegations::tools());
    }
    all.extend(
        crate::workforce::tools()
            .into_iter()
            .filter(|t| !member || crate::workforce::MEMBER_TOOLS.contains(&t["name"].as_str().unwrap_or(""))),
    );
    all.extend(crate::design::mcp::tools());
    all.extend(crate::asks::mcp::tools());
    all
}

/// Every tool the caller may see, on every server: the old `/mcp`'s list, the vault's tools added; each of AVA's
/// servers lists its own share of it (`ava_mcp::tools`).
pub(crate) fn every_tool(caller: &Caller) -> Vec<Value> {
    let mut all = listed(caller);
    all.extend(crate::memory_mcp::tools());
    all.extend(crate::pages::tools());
    all
}

fn tools() -> Vec<Value> {
    let project = json!({ "type": "string", "description": "The project's id or name." });
    let status = json!({
        "type": "string",
        "description": "The column, by id or name: list_projects gives each project's `columns`, in order, with what \
            each means (`category`: backlog, todo, started, review, done). The default board's ids (backlog, draft, \
            todo, inProgress, inTesting, inReview, waitingForMerge, done) work on every board: on one with columns of \
            its own, each stands for the first column of its kind.",
    });
    let priority = json!({
        "type": "string",
        "enum": ["urgent", "high", "medium", "low", "none"],
        "description": "How pressing it is: the board sorts and the user triages by it. Set it.",
    });
    let services = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "The project's services (repositories, packages) the task is about, by id or name \
            (list_projects gives them); empty for none. Set it when the project has services: the board groups and \
            filters by them. A sub-task takes its parent's when left out.",
    });
    let tags = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "Free labels (design, payments, auth…), the area of the work: the user filters by them. The \
            whole list, empty for none. Never people: they are assignees. Never the task's type: it has its own \
            field. A sub-task takes its parent's when left out.",
    });
    let size = json!({
        "type": "string",
        "enum": ["XS", "S", "M", "L", "XL", "none"],
        "description": "How big it is, as a T-shirt size: XS up to 30 minutes of work, S up to 2 hours, M up to a \
            day, L up to 3 days, XL more (split an XL into sub-tasks). The user plans with it: set it. A parent's \
            sub-tasks add up as points, XS 1, S 2, M 3, L 5, XL 8 (`points` in list_tasks).",
    });
    let kind = json!({
        "type": "string",
        "enum": ["epic", "feature", "bug", "chore", "improvement"],
        "description": "What kind of work it is; feature by default, so say it when it is not one. An epic is a \
            large task split into sub-tasks.",
    });
    let properties = json!({
        "type": "object",
        "description": "The project's own properties (list_properties gives them), by name: each an option's name, or a \
            list of them for a multi-select; null or [] clears one. Properties left out stay as they are.",
        "additionalProperties": { "anyOf": [
            { "type": "string" },
            { "type": "array", "items": { "type": "string" } },
            { "type": "null" },
        ] },
    });
    let sprint = json!({
        "type": "string",
        "description": "The sprint it is planned into, when the project uses sprints (`sprints` in list_projects; \
            list_sprints gives them): its name or id, `current` for the one under way, empty to take it out.",
    });
    let assignees = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "Everyone on it, people and bots alike, by name or id (list_tasks and list_projects show \
            them): `you` for the user, a team member's bot name, a teammate's name (added to the project when new), \
            `Bot (Owner)` for someone's bot. The whole list, empty for nobody. Team members given a task are told. \
            A team member that starts a task (claim_task, or status inProgress) is added to it.",
    });
    vec![
        json!({
            "name": "list_projects",
            "description": "The projects in AVA Code: id, name, folder on this Mac, services, tasks per status, the people \
                and bots tasks can be assigned to (`people`), its own properties of tasks and services (`properties`, \
                by name: list_properties gives their options), whether it uses sprints (`sprints`: list_sprints gives \
                them), whether it is the project you were launched in (`yours`) and whether you may write to its \
                board (`writable`).",
            "inputSchema": { "type": "object", "properties": {} },
        }),
        json!({
            "name": "list_tasks",
            "description": "A project's board: every task with its id, key (STO-12), type, status, priority, size \
                (XS to XL; and `points`, its size with its sub-tasks' as points, for a parent), version, parent, links, \
                services, tags, assignees (by name), the project's own properties (`properties`, by name, and \
                `propertiesViaServices`: what its services have, read-only), its sprint (`sprint`, by name), \
                description, checklist progress and comments. Archived tasks are left out unless `archived` is true, which lists only them.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "archived": { "type": "boolean", "description": "List the archived tasks instead." },
                },
                "required": ["project"],
            },
        }),
        json!({
            "name": "create_task",
            "description": "Adds a task to a project's board, or a sub-task under parent_id. Give it everything the \
                user plans and filters with, not only a title: type, priority, size, tags, assignees and services \
                (when the project has some). The answer lists what is still missing; set it with update_task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "title": { "type": "string" },
                    "description": { "type": "string", "description": "Markdown." },
                    "status": status,
                    "type": kind,
                    "priority": priority,
                    "version": { "type": "string", "description": "The version that ships it, e.g. 0.2.0." },
                    "services": services,
                    "tags": tags,
                    "assignees": assignees,
                    "size": size,
                    "properties": properties,
                    "sprint": sprint,
                    "parent_id": { "type": "string" },
                },
                "required": ["project", "title"],
            },
        }),
        json!({
            "name": "update_task",
            "description": "Changes a task: its status (to move it on the board), type, title, description, priority, \
                size, tags, services, pull request or issue link, assignees, parent. Fields left out stay as they are. \
                `task_id` takes the id, the key (STO-12) or the number (12): use the key in branch names and commits. \
                The description's `- [ ]` list is the task's checklist; tick items with `- [x]`. When you start a task \
                (inProgress), make sure it has a size and an assignee: the answer says what is still missing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "status": status,
                    "type": kind,
                    "title": { "type": "string" },
                    "description": { "type": "string", "description": "Markdown." },
                    "priority": priority,
                    "pull_request": { "type": "string", "description": "A pull request's or GitLab merge request's URL, added to the task's (a task done across several repositories has one per repository); empty removes them all." },
                    "pull_requests": { "type": "array", "items": { "type": "string" }, "description": "Several pull or merge requests' URLs, added to the task's." },
                    "issue": { "type": "string", "description": "A URL, or empty to remove it." },
                    "version": { "type": "string", "description": "The version that ships it, or empty to remove it." },
                    "due": { "type": "string", "description": "When it is due, YYYY-MM-DD, or empty to remove it." },
                    "services": services,
                    "tags": tags,
                    "size": size,
                    "blocked_by": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "The ids of the tasks that must be done before this one (it requires them); \
                            all of them, empty for none.",
                    },
                    "assignees": assignees,
                    "properties": properties,
                    "sprint": sprint,
                    "parent_id": {
                        "type": "string",
                        "description": "Moves the task under this one, with its sub-tasks; empty puts it back on the \
                            board.",
                    },
                },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "list_properties",
            "description": "A project's own properties of tasks and services, Notion-style: each one's name, type \
                (select: one option; multiSelect: several) and options, and the values each service has. A task \
                reads its services' values too, read-only (`propertiesViaServices` in list_tasks): the task's own \
                value says who it is for, its services' who is impacted. Set a task's with create_task or \
                update_task (`properties`).",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project },
                "required": ["project"],
            },
        }),
        json!({
            "name": "list_sprints",
            "description": "A project's sprints, when it uses them: each one's name, dates, goal and state (planned, \
                active, closed), and its numbers in points from the tasks' sizes (XS 1, S 2, M 3, L 5, XL 8): \
                committed when it started, scope now, completed, each member's capacity and planned and completed \
                share; then the velocity of the closed sprints and its average over the last three. Plan a task into \
                one with create_task or update_task (`sprint`).",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project },
                "required": ["project"],
            },
        }),
        json!({
            "name": "add_comment",
            "description": "Comments on a task (Markdown), as a teammate would: what you found, what is left, a question \
                for the user. It shows in the task's activity in AVA.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "body": { "type": "string", "description": "Markdown." },
                },
                "required": ["project", "task_id", "body"],
            },
        }),
        json!({
            "name": "archive_task",
            "description": "Takes a task and its sub-tasks off the board, kept to read again; `archived: false` \
                brings them back. Prefer it to delete_task for work that is finished or dropped.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "archived": { "type": "boolean", "description": "False to bring it back. Default true." },
                },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "delete_task",
            "description": "Deletes a task and its sub-tasks for good. Only when the user asks for it; otherwise \
                archive_task.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "task_id": { "type": "string" } },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "release_task",
            "description": "Releases your claim on a shared board's task, when you are done or stop working on it.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "task_id": { "type": "string" } },
                "required": ["project", "task_id"],
            },
        }),
    ]
}

/// The `sprint` an agent gave: `Some(None)` to take the task out of sprints, `None` when not given.
fn sprint_of(project: &Project, args: &Value) -> Result<Option<Option<String>>, String> {
    let Some(word) = args.get("sprint") else {
        return Ok(None);
    };
    let word = word.as_str().unwrap_or_default().trim();
    if word.is_empty() || word.eq_ignore_ascii_case("none") {
        return Ok(Some(None));
    }
    if !project.sprints.enabled {
        return Err(format!("{} doesn't use sprints: leave `sprint` out.", project.name));
    }
    let sprint = crate::sprints::named(project, word).ok_or_else(|| {
        if word.eq_ignore_ascii_case("current") {
            "No sprint is under way: name one (list_sprints gives them).".to_owned()
        } else {
            format!("No sprint is named “{word}”: list_sprints gives them.")
        }
    })?;
    Ok(Some(Some(sprint.id.clone())))
}

fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<String, String> {
    let store = app.state::<Store>();
    let by = |d: &Data| actor(d, caller);
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let changed = |project: Project| {
        let _ = app.emit("project-changed", &project);
        project
    };
    match name {
        "list_projects" => Ok(store.read(|d| {
            let projects: Vec<Value> = d
                .projects
                .iter()
                .map(|p| {
                    let mut counts = serde_json::Map::new();
                    for task in p.tasks.iter().filter(|t| !t.archived) {
                        let key = task.status.to_string();
                        let n = counts.get(&key).and_then(Value::as_u64).unwrap_or(0);
                        counts.insert(key, json!(n + 1));
                    }
                    let services: Vec<Value> = p
                        .services
                        .iter()
                        .map(|s| json!({ "id": s.id, "name": s.name }))
                        .collect();
                    json!({
                        "id": p.id,
                        "name": p.name,
                        "folder": p.workspace.as_ref().or(p.path.as_ref()),
                        "services": services,
                        "tasks": counts,
                        "yours": caller.project.as_deref() == Some(p.id.as_str()),
                        "writable": may_write(d, caller, &p.id),
                        "team": p.team.members.len(),
                        "people": crate::assignees::everyone(d, p),
                        "wipLimits": p.settings.get("board.wipLimits"),
                        "columns": columns_of(p),
                        "properties": p.properties.iter().map(|q| q.name.as_str()).collect::<Vec<_>>(),
                        "sprints": p.sprints.enabled,
                    })
                })
                .collect();
            json!(projects).to_string()
        })),
        "list_tasks" => {
            let project = text("project").unwrap_or_default();
            let archived = args.get("archived").and_then(Value::as_bool).unwrap_or(false);
            store.read(|d| {
                let p = resolve(&d.projects, &project)?;
                // The activity log stays in AVA: long, and the comments say what matters.
                let tasks: Vec<Value> = p
                    .tasks
                    .iter()
                    .filter(|t| t.archived == archived)
                    .map(|t| {
                        let mut task = json!(t);
                        if let Some(task) = task.as_object_mut() {
                            task.remove("activity");
                            task.remove("githubPeople");
                            let total = tasks::total_points(p, &t.id);
                            if total.is_some() && total != t.size.map(Size::points) {
                                task.insert("points".into(), json!(total));
                            }
                            let names: Vec<String> =
                                t.assignees.iter().map(|a| crate::assignees::name_of(d, p, a)).collect();
                            task.insert("assignees".into(), json!(names));
                            task.insert("key".into(), json!(tasks::key_of(p, t)));
                            // By name, as agents write them; none when the task has none.
                            let own = crate::properties::by_name(p, &t.properties);
                            if own.is_empty() {
                                task.remove("properties");
                            } else {
                                task.insert("properties".into(), Value::Object(own));
                            }
                            task.remove("sprintId");
                            if let Some(name) = crate::sprints::name_of(p, t.sprint_id.as_deref()) {
                                task.insert("sprint".into(), json!(name));
                            }
                            let via = crate::properties::rollup_by_name(p, t);
                            if !via.is_empty() {
                                task.insert("propertiesViaServices".into(), Value::Object(via));
                            }
                            let (done, total) = tasks::checklist(&t.description);
                            if total > 0 {
                                task.insert("checklist".into(), json!({ "done": done, "total": total }));
                            }
                            // Not to be started yet: the tasks it waits on.
                            let waiting: Vec<&str> = tasks::open_blockers(p, t).iter().map(|b| b.id.as_str()).collect();
                            if !waiting.is_empty() {
                                task.insert("waitingOn".into(), json!(waiting));
                            }
                        }
                        task
                    })
                    .collect();
                Ok(json!(tasks).to_string())
            })
        }
        "list_sprints" => {
            let project = text("project").unwrap_or_default();
            store.read(|d| {
                let p = resolve(&d.projects, &project)?;
                if !p.sprints.enabled {
                    return Err(format!("{} doesn't use sprints.", p.name));
                }
                Ok(crate::sprints::describe(p, |id| crate::assignees::name_of(d, p, id)).to_string())
            })
        }
        "list_properties" => {
            let project = text("project").unwrap_or_default();
            store.read(|d| {
                let p = resolve(&d.projects, &project)?;
                Ok(crate::properties::describe(p).to_string())
            })
        }
        "create_task" => {
            let project = text("project").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let assignees = assignees_of(d, index, args)?;
                let p = &mut d.projects[index];
                let task = NewTask {
                    title: text("title").unwrap_or_default(),
                    parent_id: text("parent_id"),
                    status: text("status").map(|s| column(p, &s)).transpose()?,
                    service_id: None,
                    priority: None,
                    version: None,
                    kind: text("type").map(|k| parse::<TaskType>(&k)).transpose()?,
                    tags: tags_of(args.get("tags")).unwrap_or_default(),
                    starter: starter(p, caller),
                    ..Default::default()
                };
                tasks::create(p, task, crate::projects::now(), &actor)?;
                let created = p.tasks.last().map(|t| t.id.clone()).unwrap_or_default();
                let description = text("description");
                let priority = priority(text("priority"))?;
                let version = text("version");
                let services = services_of(p, args.get("services"))?;
                let size = size_of(args)?;
                let sprint = sprint_of(p, args)?;
                let properties = match args.get("properties") {
                    Some(given) if !given.is_null() => {
                        let current = p.tasks.last().map(|t| t.properties.clone()).unwrap_or_default();
                        Some(crate::properties::from_words(p, given, &current)?)
                    }
                    _ => None,
                };
                if description.is_some()
                    || priority.is_some()
                    || version.is_some()
                    || services.is_some()
                    || assignees.is_some()
                    || size.is_some()
                    || properties.is_some()
                    || sprint.is_some()
                {
                    let task = p.tasks.last().ok_or("The task was not created.")?;
                    let mut fields = TaskFields::of(task);
                    fields.starter = starter(p, caller);
                    fields.description = description.unwrap_or_default();
                    fields.priority = priority.flatten();
                    fields.version = version;
                    if services.is_some() {
                        fields.service_ids = services;
                    }
                    if assignees.is_some() {
                        fields.assignees.clone_from(&assignees);
                    }
                    if let Some(size) = size {
                        fields.size = Some(size);
                    }
                    if properties.is_some() {
                        fields.properties = properties;
                    }
                    if sprint.is_some() {
                        fields.sprint_id = sprint;
                    }
                    tasks::update(p, &created, fields, &actor)?;
                }
                let note = wip_note(p, &created) + &missing_note(p, &created, args.get("type").is_some(), false);
                let given = members_given(p, &created, &[]);
                Ok((p.clone(), created, given, note))
            })?;
            let (project, created, given, note) = project;
            let project_id = project.id.clone();
            changed(project);
            for member in given {
                crate::workforce::tell_assigned(app, caller, &project_id, &created, &member);
            }
            Ok(format!("Created task {created}.{note}"))
        }
        "update_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
                let mut fields = TaskFields::of(task);
                fields.starter = starter(p, caller);
                if let Some(status) = text("status") {
                    fields.status = column(p, &status)?;
                    if workflow::is_done(p, &fields.status)
                        && !workflow::is_done(p, &task.status)
                        && caller.member_id().is_some()
                        && !crate::workforce::agents_finish(p)
                    {
                        return Err("In this project the user moves tasks to done: send a `result` message \
                                    (send_message), the task goes to review."
                            .into());
                    }
                }
                if let Some(title) = text("title") {
                    fields.title = title;
                }
                if let Some(description) = text("description") {
                    fields.description = description;
                }
                if let Some(priority) = priority(text("priority"))? {
                    fields.priority = priority;
                }
                // Pull requests add up: an agent in a multi-repo session opens one per repository. Empty clears them.
                let mut added: Vec<String> = text("pull_request").into_iter().collect();
                if let Some(list) = args.get("pull_requests").and_then(Value::as_array) {
                    added.extend(list.iter().filter_map(Value::as_str).map(str::to_owned));
                }
                if !added.is_empty() {
                    let mut list = task.pulls();
                    if added.iter().all(|u| u.trim().is_empty()) {
                        list.clear();
                    }
                    for url in added.into_iter().map(|u| u.trim().to_owned()).filter(|u| !u.is_empty()) {
                        if !list.contains(&url) {
                            list.push(url);
                        }
                    }
                    fields.pull_request = list.first().cloned();
                    fields.pull_requests = Some(list);
                }
                if let Some(url) = text("issue") {
                    fields.issue = Some(url);
                }
                if let Some(version) = text("version") {
                    fields.version = Some(version);
                }
                if let Some(due) = text("due") {
                    fields.due = Some(due);
                }
                if let Some(services) = services_of(p, args.get("services"))? {
                    fields.service_ids = Some(services);
                }
                if let Some(tags) = tags_of(args.get("tags")) {
                    fields.tags = Some(tags);
                }
                if let Some(ids) = tags_of(args.get("blocked_by")) {
                    fields.blocked_by = Some(ids);
                }
                if let Some(size) = size_of(args)? {
                    fields.size = Some(size);
                }
                if let Some(given) = args.get("properties").filter(|v| !v.is_null()) {
                    fields.properties = Some(crate::properties::from_words(p, given, &task.properties)?);
                }
                if let Some(sprint) = sprint_of(p, args)? {
                    fields.sprint_id = Some(sprint);
                }
                if let Some(kind) = text("type") {
                    fields.kind = Some(parse(&kind)?);
                }
                let before = d.projects[index]
                    .tasks
                    .iter()
                    .find(|t| t.id == id)
                    .map(|t| t.assignees.clone())
                    .unwrap_or_default();
                let was = d.projects[index]
                    .tasks
                    .iter()
                    .find(|t| t.id == id)
                    .map(|t| t.status.clone());
                if let Some(list) = assignees_of(d, index, args)? {
                    // `assignee` alone, from agents that knew only it, adds one.
                    fields.assignees = Some(if args.get("assignees").is_some() {
                        list
                    } else {
                        before.iter().chain(&list).cloned().collect()
                    });
                }
                let p = &mut d.projects[index];
                let starting = workflow::is_start(p, &fields.status) && was.as_ref() != Some(&fields.status);
                // A team member that starts a task takes it, unless it said who is on it.
                if starting
                    && args.get("assignees").is_none()
                    && let Some(me) = starter(p, caller)
                {
                    let mut list = fields.assignees.take().unwrap_or_else(|| before.clone());
                    if !list.contains(&me) {
                        list.push(me);
                    }
                    fields.assignees = Some(list);
                }
                tasks::update(p, &id, fields, &actor)?;
                let given = members_given(p, &id, &before);
                if let Some(parent) = text("parent_id") {
                    tasks::reparent(p, &id, Some(parent), &actor)?;
                }
                let mut note = if was.as_ref() == p.tasks.iter().find(|t| t.id == id).map(|t| &t.status) {
                    String::new()
                } else {
                    wip_note(p, &id)
                };
                note += &missing_note(p, &id, true, !starting);
                Ok((p.clone(), given, id, note))
            })?;
            let (project, given, id, note) = project;
            let project_id = project.id.clone();
            changed(project);
            for member in given {
                crate::workforce::tell_assigned(app, caller, &project_id, &id, &member);
            }
            Ok(format!("Updated task {id}.{note}"))
        }
        "add_comment" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let body = text("body").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                tasks::comment(p, &id, &body, &actor)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("Commented on task {id}."))
        }
        "archive_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let archived = args.get("archived").and_then(Value::as_bool).unwrap_or(true);
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
                let mut fields = TaskFields::of(task);
                fields.archived = archived;
                tasks::update(p, &id, fields, &actor)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("{} task {id}.", if archived { "Archived" } else { "Restored" }))
        }
        "delete_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                tasks::delete(p, &id)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("Deleted task {id} and its sub-tasks."))
        }
        // On a shared board, a claim is the team's, on its sync server; elsewhere `claim_task` is the workforce's.
        "claim_task" | "release_task"
            if name == "release_task"
                || store.read(|d| {
                    let project = text("project").or_else(|| caller.project.clone()).unwrap_or_default();
                    position(&d.projects, &project).is_ok_and(|i| d.projects[i].shared.is_some())
                }) =>
        {
            let project = text("project").or_else(|| caller.project.clone()).unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let (project, actor) = store.read(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                Ok::<_, String>((d.projects[index].clone(), by(d)))
            })?;
            if !project.tasks.iter().any(|t| t.id == id) {
                return Err(format!("{} has no task {id}.", project.name));
            }
            if project.shared.is_none() {
                return Err("This board is not shared: there is no claim to release.".into());
            }
            if name != "claim_task" {
                return crate::sync::release(&project, &id);
            }
            let kind = caller.agent.clone().unwrap_or_default();
            let session = text("session")
                .or_else(|| caller.branch.clone())
                .ok_or("Say which git branch you work on: the session argument.")?;
            let said = crate::sync::claim(&project, &id, &kind, &session)?;
            // The claimer here: the team member the agent runs as, else the user whose agent it is.
            let claimer = starter(&project, caller).unwrap_or_else(|| tasks::YOU.to_owned());
            let project = start_claimed(&store, &project.id, &id, &claimer, &actor).map(changed)?;
            Ok(said + &missing_note(&project, &id, true, false))
        }
        _ => crate::delegations::call(name, args, app, caller)
            .or_else(|| crate::workforce::call(name, args, app, caller))
            .unwrap_or_else(|| Err(format!("{name} is not a tool of AVA Code's boards."))),
    }
}

/// The project's columns for agents: id, name, what each means, whether it is hidden, its WIP limit.
fn columns_of(project: &Project) -> Vec<Value> {
    workflow::columns(project)
        .iter()
        .map(|c| {
            let mut column = json!({ "id": c.id, "name": c.name, "category": c.category });
            if c.hidden {
                column["hidden"] = json!(true);
            }
            if let Some(limit) = tasks::wip_limit(project, &Status::new(c.id.clone())) {
                column["wipLimit"] = json!(limit);
            }
            column
        })
        .collect()
}

/// The column a word names on the project's board (`workflow::resolve`), or what the board's columns are.
fn column(project: &Project, word: &str) -> Result<Status, String> {
    workflow::checked(project, Status::new(word.trim()), None)
}

/// What to tell an agent whose task now sits in a column over its WIP limit.
fn wip_note(project: &Project, id: &str) -> String {
    let Some(status) = project.tasks.iter().find(|t| t.id == id).map(|t| &t.status) else {
        return String::new();
    };
    let count = tasks::in_column(project, status);
    match tasks::wip_limit(project, status) {
        Some(limit) if count > limit as usize => format!(
            " Note: {} has {count} tasks, over its WIP limit of {limit}.",
            workflow::name(project, status)
        ),
        _ => String::new(),
    }
}

/// A `size` argument (XS to XL, `none` removes it): `None` when left out. Agents that still send an `estimate` in
/// hours (2, 1.5, "1h30", "45m") get the size it stands for.
fn size_of(args: &Value) -> Result<Option<Option<Size>>, String> {
    if let Some(value) = args.get("size").filter(|v| !v.is_null()) {
        let text = value.as_str().unwrap_or_default().trim();
        if text.is_empty() || text.eq_ignore_ascii_case("none") {
            return Ok(Some(None));
        }
        return Size::parse(text)
            .map(|s| Some(Some(s)))
            .ok_or_else(|| "The size is XS, S, M, L or XL (or none).".into());
    }
    let Some(value) = args.get("estimate").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    if let Some(size) = value.as_str().and_then(Size::parse) {
        return Ok(Some(Some(size)));
    }
    let minutes = match value {
        Value::Number(n) => n
            .as_f64()
            .filter(|h| h.is_finite() && *h >= 0.0 && *h <= f64::from(tasks::MAX_ESTIMATE / 60))
            .map(|h| (h * 60.0).round() as u32),
        Value::String(text) => tasks::duration(text),
        _ => None,
    }
    .ok_or("The size is XS, S, M, L or XL.")?;
    Ok(Some(Some(minutes).filter(|m| *m > 0).map(Size::of_minutes)))
}

/// What an agent left out of a task the user plans with, as a note for its answer: empty when nothing is, or when the
/// task is done or archived. `type_given`: whether it said the type (it defaults to feature). `light`: only the size
/// and the assignees, for an ordinary update.
pub(crate) fn missing_note(project: &Project, id: &str, type_given: bool, light: bool) -> String {
    let Some(task) = project.tasks.iter().find(|t| t.id == id) else {
        return String::new();
    };
    if workflow::is_done(project, &task.status) || task.archived {
        return String::new();
    }
    let mut missing = Vec::new();
    if !light && !type_given {
        missing.push("type");
    }
    if !light && task.priority.is_none() {
        missing.push("priority");
    }
    if task.size.is_none() {
        missing.push("size");
    }
    if !light && task.tags.is_empty() {
        missing.push("tags");
    }
    if task.assignees.is_empty() {
        missing.push("assignees");
    }
    if !light && task.service_ids.is_empty() && !project.services.is_empty() {
        missing.push("services");
    }
    if missing.is_empty() {
        return String::new();
    }
    format!(
        " Missing: {} — set {} with update_task.",
        missing.join(", "),
        if missing.len() == 1 { "it" } else { "them" }
    )
}

/// A claimed task has its claimer among its assignees, and one waiting (backlog, draft, to do) is now in progress.
fn start_claimed(
    store: &Store,
    project_id: &str,
    task_id: &str,
    claimer: &str,
    actor: &str,
) -> Result<Project, String> {
    store.write(|d| {
        let p = crate::projects::find(d, project_id)?;
        let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("The task is gone.")?;
        let waiting = workflow::waiting(p, &task.status);
        let assigned = task.assignees.iter().any(|a| a == claimer);
        if waiting || !assigned {
            let mut fields = TaskFields::of(task);
            if waiting {
                fields.status = workflow::start(p);
            }
            if !assigned {
                fields.assignees = Some([task.assignees.clone(), vec![claimer.to_owned()]].concat());
            }
            tasks::update(p, task_id, fields, actor)?;
        }
        Ok(p.clone())
    })
}

/// Who takes a task the caller puts in progress with no one on it: the team member the agent runs as, when it is one
/// of the project's; `None` for the user whose agent it is.
fn starter(project: &Project, caller: &Caller) -> Option<String> {
    caller
        .member_id()
        .filter(|m| project.team.members.iter().any(|x| x.id == *m))
        .map(str::to_owned)
}

/// A `tags` argument: strings, or nothing when left out.
fn tags_of(value: Option<&Value>) -> Option<Vec<String>> {
    value?
        .as_array()
        .map(|tags| tags.iter().filter_map(Value::as_str).map(str::to_owned).collect())
}

/// Which boards agents may write to. An agent launched by AVA in a project writes to that project's board and the
/// boards linked from it; any other agent, as `outside` says. Reading is open to all.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardAccess {
    /// A project's agents may also write to these boards: `from` → `to`.
    #[serde(default)]
    pub links: Vec<BoardLink>,
    /// Agents not launched from a project in AVA (a terminal elsewhere) may write to every board.
    #[serde(default = "yes")]
    pub outside: bool,
    /// The lead (the user's agent in Home's chat) may write to every board and change the teams.
    #[serde(default = "yes")]
    pub orchestrator: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoardLink {
    pub from: String,
    pub to: String,
}

fn yes() -> bool {
    true
}

impl Default for BoardAccess {
    fn default() -> Self {
        Self {
            links: Vec::new(),
            outside: true,
            orchestrator: true,
        }
    }
}

impl BoardAccess {
    pub(crate) fn may_write(&self, caller: Option<&str>, target: &str, data: &Data) -> bool {
        match caller.filter(|c| data.projects.iter().any(|p| p.id == *c)) {
            Some(from) => from == target || self.links.iter().any(|l| l.from == from && l.to == target),
            None => self.outside,
        }
    }
}

/// Whether the caller may write to the target's board: the lead as its rule says, the others as the boards'.
pub(crate) fn may_write(data: &Data, caller: &Caller, target: &str) -> bool {
    let access = &data.settings.board_access;
    if caller.lead() {
        return access.orchestrator;
    }
    access.may_write(caller.project.as_deref(), target, data)
}

/// The name written in a task's activity for the caller: its bot's name, the lead, or "agent".
pub(crate) fn actor(data: &Data, caller: &Caller) -> String {
    if caller.lead() {
        return "Lead".into();
    }
    if caller.orchestrator() {
        return "Orchestrator".into();
    }
    caller
        .member_id()
        .and_then(|m| {
            let project = data.projects.iter().find(|p| Some(&p.id) == caller.project.as_ref())?;
            project.team.members.iter().any(|x| x.id == m).then_some(project)
        })
        .map_or_else(
            || actor_of(caller.agent.as_deref()),
            |project| crate::bots::display_name(data, project, caller.member_id().unwrap_or_default()),
        )
}

/// The `assignees` an agent names (or the one `assignee` of older agents), as ids: `None` when left out. New names
/// join the project's people.
fn assignees_of(data: &mut Data, index: usize, args: &Value) -> Result<Option<Vec<String>>, String> {
    let names: Vec<String> = match (args.get("assignees"), args.get("assignee").and_then(Value::as_str)) {
        (Some(list), _) => tags_of(Some(list)).ok_or("`assignees` is a list of names.")?,
        (None, Some(one)) => vec![one.to_owned()],
        (None, None) => return Ok(None),
    };
    names
        .iter()
        .filter(|n| !n.trim().is_empty())
        .map(|n| crate::assignees::resolve(data, index, n))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// The team members on the task that were not among `before`: they are told.
fn members_given(project: &Project, task_id: &str, before: &[String]) -> Vec<String> {
    project
        .tasks
        .iter()
        .find(|t| t.id == task_id)
        .map(|t| {
            t.assignees
                .iter()
                .filter(|a| !before.contains(a) && project.team.members.iter().any(|m| &m.id == *a))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

/// A team member's writes need it to be in its project's team, and enabled.
pub(crate) fn check_member(data: &Data, caller: &Caller) -> Result<(), String> {
    let Some(member) = caller.member_id() else {
        return Ok(());
    };
    let found = data
        .projects
        .iter()
        .find(|p| Some(&p.id) == caller.project.as_ref())
        .and_then(|p| p.team.members.iter().find(|m| m.id == member));
    match found {
        Some(m) if m.enabled => Ok(()),
        Some(_) => Err("You are disabled in this project's team: AVA refuses your writes. Tell the user.".into()),
        None => Err("You are not in this project's team anymore: AVA refuses your writes.".into()),
    }
}

pub(crate) fn guard(data: &Data, caller: &Caller, index: usize) -> Result<(), String> {
    check_member(data, caller)?;
    let target = &data.projects[index];
    if may_write(data, caller, &target.id) {
        return crate::sync::check_writable(target);
    }
    if caller.lead() {
        return Err(
            "The lead may not write to the boards: the user turned it off in AVA, Settings, Integrations.".into(),
        );
    }
    let from = caller
        .project
        .as_deref()
        .and_then(|c| data.projects.iter().find(|p| p.id == c));
    Err(match from {
        Some(from) => format!(
            "You work in {}: you may write to its board, not to {}'s. The user links boards in AVA, Settings, \
             Integrations.",
            from.name, target.name
        ),
        None => format!(
            "Only agents launched from a project in AVA may write to the boards; {}'s is read-only here.",
            target.name
        ),
    })
}

#[tauri::command]
pub fn board_access(store: tauri::State<'_, Store>) -> BoardAccess {
    store.read(|d| d.settings.board_access.clone())
}

#[tauri::command]
pub fn set_board_access(store: tauri::State<'_, Store>, access: BoardAccess) -> Result<BoardAccess, String> {
    store.write(|d| {
        let mut access = access;
        let known = |id: &str| d.projects.iter().any(|p| p.id == id);
        access
            .links
            .retain(|l| l.from != l.to && known(&l.from) && known(&l.to));
        access.links.dedup();
        d.settings.board_access = access.clone();
        Ok(access)
    })
}

/// The services named, by id or name: `None` when not given.
fn services_of(project: &Project, value: Option<&Value>) -> Result<Option<Vec<String>>, String> {
    let Some(list) = value.and_then(Value::as_array) else {
        return Ok(None);
    };
    list.iter()
        .filter_map(Value::as_str)
        .map(|key| {
            project
                .services
                .iter()
                .find(|s| s.id == key || s.name.eq_ignore_ascii_case(key))
                .map(|s| s.id.clone())
                .ok_or_else(|| format!("No service is called {key}: see list_projects."))
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// `None`: not given; `Some(None)`: removed.
pub(crate) fn priority(value: Option<String>) -> Result<Option<Option<Priority>>, String> {
    match value.as_deref() {
        None => Ok(None),
        Some("" | "none") => Ok(Some(None)),
        Some(p) => parse(p).map(|p| Some(Some(p))),
    }
}

pub(crate) fn parse<T: serde::de::DeserializeOwned>(value: &str) -> Result<T, String> {
    serde_json::from_value(json!(value)).map_err(|_| format!("{value} is not one of the accepted values."))
}

pub(crate) fn position(projects: &[Project], key: &str) -> Result<usize, String> {
    projects
        .iter()
        .position(|p| p.id == key || p.name.eq_ignore_ascii_case(key))
        .ok_or_else(|| format!("No project is called {key}: see list_projects."))
}

fn resolve<'a>(projects: &'a [Project], key: &str) -> Result<&'a Project, String> {
    position(projects, key).map(|i| &projects[i])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(request: &str) -> Head {
        read_head(&mut std::io::Cursor::new(request.as_bytes())).unwrap()
    }

    fn post(path: &str, token: Option<&str>) -> Head {
        let token = token.map(|t| format!("X-Ava-Token: {t}\r\n")).unwrap_or_default();
        head(&format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:9130\r\nAuthorization: Bearer p1\r\n{token}Content-Length: 2\r\n\r\n{{}}"
        ))
    }

    #[test]
    fn lists_the_design_tools_and_routes_them_by_prefix() {
        for caller in [
            Caller::default(),
            Caller {
                project: Some("p1".into()),
                member: Some("m1".into()),
                ..Default::default()
            },
        ] {
            let all = listed(&caller);
            let names: Vec<&str> = all.iter().filter_map(|t| t["name"].as_str()).collect();
            let unique: std::collections::BTreeSet<&str> = names.iter().copied().collect();
            assert_eq!(unique.len(), names.len(), "no tool is listed twice: {names:?}");
            let design: Vec<&str> = names.iter().copied().filter(|n| n.starts_with(DESIGN_PREFIX)).collect();
            assert_eq!(design.len(), 16, "{design:?}");
            assert!(design.contains(&"design_frame_add") && design.contains(&"design_capture"));
        }
        // Only the canvas's tools go to design::mcp: no other tool starts with its prefix.
        let others = tools()
            .into_iter()
            .chain(crate::delegations::tools())
            .chain(crate::workforce::tools());
        for tool in others {
            assert!(!tool["name"].as_str().unwrap().starts_with(DESIGN_PREFIX), "{tool}");
        }
    }

    #[test]
    fn lists_the_ask_tools_and_routes_them_by_prefix() {
        for caller in [
            Caller::default(),
            Caller {
                project: Some("p1".into()),
                member: Some("m1".into()),
                ..Default::default()
            },
        ] {
            let names: Vec<String> = listed(&caller)
                .iter()
                .filter_map(|t| t["name"].as_str().map(str::to_owned))
                .collect();
            let asks: Vec<&str> = names
                .iter()
                .map(String::as_str)
                .filter(|n| n.starts_with(ASK_PREFIX))
                .collect();
            assert_eq!(asks, ["ask_user", "ask_answer", "ask_cancel"], "{names:?}");
        }
        // Only the asks go to asks::mcp: no other tool starts with its prefix.
        let others = tools()
            .into_iter()
            .chain(crate::delegations::tools())
            .chain(crate::workforce::tools())
            .chain(crate::design::mcp::tools());
        for tool in others {
            let name = tool["name"].as_str().unwrap();
            assert!(!name.starts_with(ASK_PREFIX), "{tool}");
            assert_ne!(route(name), Route::Asks, "{name}");
        }
        assert_eq!(route("ask_user"), Route::Asks);
        assert_eq!(route("ask_cancel"), Route::Asks);
        assert_eq!(route("design_frames"), Route::Design);
        assert_eq!(route("list_tasks"), Route::Boards);
        assert!(
            INSTRUCTIONS
                .contains("When you would ask the user to choose, call ask_user: they answer from AVA's inbox.")
        );
    }

    #[test]
    fn reads_the_terminal_and_the_wait_headers() {
        let with = |headers: &str| {
            head(&format!(
                "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:9130\r\n{headers}Content-Length: 2\r\n\r\n{{}}"
            ))
            .caller
        };
        let caller = with("X-Ava-Terminal: 0a1b2c3d-7\r\nX-Ava-Ask-Wait: 3600\r\n");
        assert_eq!(caller.terminal.as_deref(), Some("0a1b2c3d-7"));
        assert_eq!(caller.ask_wait, Some(3600));
        assert_eq!(
            with("x-ava-terminal: ffffffff-123456789\r\n").terminal.as_deref(),
            Some("ffffffff-123456789")
        );
        for bad in [
            "../x",
            "",
            "0A1B2C3D-7",
            "0a1b2c3-7",
            "0a1b2c3d-",
            "0a1b2c3d-1234567890",
            "0a1b2c3d-7 x",
        ] {
            assert_eq!(with(&format!("X-Ava-Terminal: {bad}\r\n")).terminal, None, "{bad:?}");
        }
        for bad in ["", "-1", "1.5", "soon"] {
            assert_eq!(with(&format!("X-Ava-Ask-Wait: {bad}\r\n")).ask_wait, None, "{bad:?}");
        }
        assert_eq!(with("").terminal, None);
        assert_eq!(with("").ask_wait, None);
        // The servers AVA gave at launch: an empty header (an agent started elsewhere) is none.
        assert!(with("X-Ava-Servers: board,ask\r\n").split);
        assert!(!with("X-Ava-Servers: \r\n").split);
        assert!(!with("").split);
    }

    /// A connected pair on loopback: the client's end and the server's.
    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (server, _) = listener.accept().unwrap();
        (client, server)
    }

    #[test]
    fn client_gone_sees_a_closed_peer() {
        let (client, server) = pair();
        assert!(!client_gone(&server));
        assert!(!client_gone(&server), "looking does not change it");
        drop(client);
        let started = std::time::Instant::now();
        while !client_gone(&server) {
            assert!(
                started.elapsed() < Duration::from_secs(1),
                "the peer closed a second ago"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_large_reply_arrives_whole_after_waiting() {
        let (mut client, server) = pair();
        // Six captures' worth of base64: far more than the socket's buffers hold.
        let big = json!({ "result": { "content": [{ "type": "image", "data": "A".repeat(2_000_000) }] } });
        let expected = big.to_string();
        let writer = std::thread::spawn(move || {
            let mut server = server;
            let waits = crate::asks::wait::AskWaits::default();
            let gone = || client_gone(&server);
            let end = waits.wait_for(
                Duration::from_millis(80),
                Duration::from_millis(10),
                &mut || false,
                &gone,
            );
            assert_eq!(end, crate::asks::wait::WaitEnd::Timeout);
            reply(&mut server, "200 OK", Some(big));
        });
        // The client reads late, so the writer fills the buffers and has to block.
        std::thread::sleep(Duration::from_millis(300));
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).unwrap();
        writer.join().unwrap();
        let answer = String::from_utf8(answer).unwrap();
        let (head, body) = answer.split_once("\r\n\r\n").unwrap();
        assert!(head.contains(&format!("Content-Length: {}", expected.len())), "{head}");
        assert_eq!(body.len(), expected.len());
        assert_eq!(body, expected);
    }

    #[test]
    fn refuses_a_request_without_the_token_on_every_path() {
        let token = "0123456789abcdef0123456789abcdef";
        for path in ["/mcp", "/ide", "/events", "/"] {
            let (status, body) = refusal(&post(path, None), token).unwrap();
            assert_eq!(status, "401 Unauthorized", "{path}");
            let message = body.unwrap()["error"]["message"].as_str().unwrap().to_owned();
            assert!(message.contains("Settings"), "it says how to fix it: {message}");
            let (status, _) = refusal(&post(path, Some("0123456789abcdef0123456789abcdee")), token).unwrap();
            assert_eq!(status, "401 Unauthorized", "a wrong token, {path}");
            assert_eq!(
                refusal(&post(path, Some("short")), token).unwrap().0,
                "401 Unauthorized"
            );
            assert!(
                refusal(&post(path, Some(token)), token).is_none(),
                "the right token, {path}"
            );
        }
        // The project is still the bearer, apart from the token.
        assert_eq!(post("/mcp", Some(token)).caller.project.as_deref(), Some("p1"));
        // No token made yet: nothing gets in.
        assert!(refusal(&post("/mcp", Some("")), "").is_some());
        // A browser is refused before the token is even looked at, and the token does not make a GET acceptable.
        let page = head(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:9130\r\nOrigin: https://example.com\r\nX-Ava-Token: {token}\r\n\r\n"
        ));
        assert_eq!(refusal(&page, token).unwrap().0, "403 Forbidden");
        let get = head(&format!(
            "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:9130\r\nx-ava-token: {token}\r\n\r\n"
        ));
        assert_eq!(refusal(&get, token).unwrap().0, "405 Method Not Allowed");
        // Another Host is refused whatever the token: DNS rebinding, or WSL's address where WSL's network is not NAT.
        let elsewhere = head(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 172.26.224.1:9130\r\nX-Ava-Token: {token}\r\n\r\n"
        ));
        if wsl_host::host() == wsl_host::LOOPBACK {
            assert_eq!(refusal(&elsewhere, token).unwrap().0, "403 Forbidden");
        }
    }

    #[test]
    fn keeps_the_token_across_launches_for_the_user_alone() {
        let dir = std::env::temp_dir().join(format!("ava-token-test-{}", uuid::Uuid::new_v4()));
        let file = dir.join(TOKEN_FILE);
        let first = load_token(&file);
        assert_eq!(first.len(), 64);
        assert_eq!(load_token(&file), first, "the same token at the next launch");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        // A file that holds no token gets a new one.
        std::fs::write(&file, "nope").unwrap();
        assert_ne!(load_token(&file), "nope");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn claude_code_gets_the_token_as_it_is() {
        let args = claude_add_args("http://127.0.0.1:9130/mcp", "secret");
        assert!(
            args.windows(2)
                .any(|w| w[0] == "--header" && w[1] == "X-Ava-Token: secret")
        );
        assert!(
            args.windows(2)
                .any(|w| w[0] == "--header" && w[1] == "Authorization: Bearer ${AVA_PROJECT_ID:-}")
        );
        assert_eq!(
            args.iter().filter(|a| *a == "--header").count(),
            8,
            "every header has its flag"
        );
        let current =
            |headers: Value| json!({ "mcpServers": { "ava-boards": { "headers": headers, "timeout": 3_660_000 } } });
        let old =
            json!({ "mcpServers": { "ava-boards": { "headers": { "Authorization": "Bearer ${AVA_PROJECT_ID:-}" } } } });
        assert!(claude_needs_update(&old, "secret", None));
        let other = current(json!({ "X-Ava-Token": "old", "X-Ava-Terminal": "t", "X-Ava-Ask-Wait": "3600" }));
        assert!(claude_needs_update(&other, "secret", None));
        let ok = current(
            json!({ "X-Ava-Token": "secret", "X-Ava-Terminal": "t", "X-Ava-Ask-Wait": "3600", "X-Ava-Servers": "" }),
        );
        assert!(!claude_needs_update(&ok, "secret", None));
        assert!(
            !claude_needs_update(&json!({ "mcpServers": {} }), "secret", None),
            "no boards, nothing to change"
        );
    }

    #[test]
    fn claude_add_args_send_the_terminal_and_the_wait() {
        let args = claude_add_args("http://127.0.0.1:9130/mcp", "secret");
        let headers: Vec<&str> = args
            .windows(2)
            .filter(|w| w[0] == "--header")
            .map(|w| w[1].as_str())
            .collect();
        assert!(headers.contains(&"X-Ava-Terminal: ${AVA_TERMINAL_ID:-}"), "{headers:?}");
        assert!(headers.contains(&"X-Ava-Ask-Wait: 3600"), "{headers:?}");
        // An agent AVA launched with its own servers says so: the old entry then lists nothing to it.
        assert!(headers.contains(&"X-Ava-Servers: ${AVA_MCP_SERVERS:-}"), "{headers:?}");
    }

    #[test]
    fn claude_entry_gets_the_timeout_and_keeps_the_rest() {
        let c = json!({ "mcpServers": { "ava-boards": { "type": "http", "url": "u", "headers": { "X-Mine": "1" } }, "other": {} } });
        let out = claude_with_timeout(&c).unwrap();
        assert_eq!(out.pointer("/mcpServers/ava-boards/timeout"), Some(&json!(3_660_000)));
        assert_eq!(out.pointer("/mcpServers/ava-boards/headers/X-Mine"), Some(&json!("1")));
        assert_eq!(out.pointer("/mcpServers/ava-boards/url"), Some(&json!("u")));
        assert_eq!(out.pointer("/mcpServers/other"), Some(&json!({})));
        assert!(claude_with_timeout(&out).is_none());
        // A longer one the user set stays; a shorter one is raised; no boards, nothing to do.
        let longer = json!({ "mcpServers": { "ava-boards": { "timeout": 7_200_000 } } });
        assert!(claude_with_timeout(&longer).is_none());
        let shorter = json!({ "mcpServers": { "ava-boards": { "timeout": 60_000 } } });
        assert_eq!(
            claude_with_timeout(&shorter)
                .unwrap()
                .pointer("/mcpServers/ava-boards/timeout"),
            Some(&json!(3_660_000))
        );
        assert!(claude_with_timeout(&json!({ "mcpServers": {} })).is_none());
        assert!(claude_with_timeout(&json!({})).is_none());
    }

    #[test]
    fn claude_needs_update_when_the_timeout_or_headers_are_missing() {
        let entry = |headers: Value, timeout: Value| json!({ "mcpServers": { "ava-boards": { "headers": headers, "timeout": timeout } } });
        let all = json!({
            "X-Ava-Token": "secret",
            "X-Ava-Terminal": "${AVA_TERMINAL_ID:-}",
            "X-Ava-Ask-Wait": "3600",
            "X-Ava-Servers": "${AVA_MCP_SERVERS:-}",
        });
        assert!(!claude_needs_update(
            &entry(all.clone(), json!(3_660_000)),
            "secret",
            None
        ));
        assert!(
            claude_needs_update(&entry(all.clone(), json!(60_000)), "secret", None),
            "too short"
        );
        assert!(
            claude_needs_update(&entry(all.clone(), Value::Null), "secret", None),
            "no timeout"
        );
        for missing in ["X-Ava-Terminal", "X-Ava-Ask-Wait", "X-Ava-Token", "X-Ava-Servers"] {
            let mut headers = all.clone();
            headers.as_object_mut().unwrap().remove(missing);
            assert!(
                claude_needs_update(&entry(headers, json!(3_660_000)), "secret", None),
                "{missing}"
            );
        }
    }

    /// A temporary folder of its own, for the agents' config files: never the user's.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_the_claude_timeout_into_the_accounts_file() {
        let dir = scratch("claude-json");
        let file = dir.join(".claude.json");
        let before = json!({
            "numStartups": 3,
            "projects": { "/x": { "hasTrustDialogAccepted": true } },
            "mcpServers": { "ava-boards": { "type": "http", "url": "u", "headers": { "X-Ava-Token": "t" } } },
        });
        std::fs::write(&file, before.to_string()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        write_claude_timeout(&file).unwrap();
        let after: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(after.pointer("/mcpServers/ava-boards/timeout"), Some(&json!(3_660_000)));
        assert_eq!(after["numStartups"], 3);
        assert_eq!(
            after.pointer("/projects/~1x/hasTrustDialogAccepted"),
            Some(&json!(true))
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(names, [".claude.json"], "no temporary file left behind");
        // A file without the boards, or none at all, is left as it is.
        let plain = dir.join("plain.json");
        std::fs::write(&plain, "{\"a\":1}").unwrap();
        write_claude_timeout(&plain).unwrap();
        assert_eq!(std::fs::read_to_string(&plain).unwrap(), "{\"a\":1}");
        write_claude_timeout(&dir.join("missing.json")).unwrap();
        assert!(!dir.join("missing.json").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn codex_config_gets_the_token_and_keeps_the_rest() {
        let config = "model = \"o3\"\n\n[mcp_servers.ava-boards]\nurl = \"http://127.0.0.1:9130/mcp\"\n\n[mcp_servers.other]\ncommand = \"x\"\n";
        let updated = codex_with_token(config, "secret", None).unwrap();
        assert!(
            updated.contains(
                "[mcp_servers.ava-boards]\nhttp_headers = { \"X-Ava-Token\" = \"secret\", \"X-Ava-Ask-Wait\" = \"3600\" }\ntool_timeout_sec = 3660\nurl"
            ),
            "{updated}"
        );
        assert!(updated.contains("[mcp_servers.other]\ncommand = \"x\"\n"));
        assert_eq!(codex_with_token(&updated, "secret", None), None, "once is enough");
        // Another token is replaced; the user's own headers stay.
        let old =
            "[mcp_servers.ava-boards]\nurl = \"u\"\nhttp_headers = { \"X-Ava-Token\" = \"old\", \"X-Mine\" = \"1\" }\n";
        let updated = codex_with_token(old, "secret", None).unwrap();
        assert!(
            updated.contains(
                "http_headers = { \"X-Mine\" = \"1\", \"X-Ava-Token\" = \"secret\", \"X-Ava-Ask-Wait\" = \"3600\" }"
            ),
            "{updated}"
        );
        assert!(!updated.contains("old"));
        // No boards: nothing to write.
        assert_eq!(
            codex_with_token("[mcp_servers.other]\ncommand = \"x\"\n", "secret", None),
            None
        );
    }

    #[test]
    fn codex_config_gets_the_wait_header_and_the_tool_timeout() {
        // The token is there already: the wait header and the timeout are still added.
        let config = "[mcp_servers.ava-boards]\nurl = \"u\"\nhttp_headers = { \"X-Ava-Token\" = \"secret\", \"X-Mine\" = \"1\" }\ntool_timeout_sec = 60\n\n[mcp_servers.other]\ncommand = \"x\"\n";
        let updated = codex_with_token(config, "secret", None).unwrap();
        assert!(updated.contains("tool_timeout_sec = 3660"), "{updated}");
        assert!(
            !updated.contains("tool_timeout_sec = 60\n"),
            "the older one is replaced: {updated}"
        );
        assert!(updated.contains("\"X-Ava-Ask-Wait\" = \"3600\""), "{updated}");
        assert!(updated.contains("\"X-Mine\" = \"1\""), "{updated}");
        assert!(updated.contains("[mcp_servers.other]\ncommand = \"x\"\n"));
        let table: toml::Table = updated.parse().unwrap();
        assert_eq!(
            table["mcp_servers"]["ava-boards"]["tool_timeout_sec"].as_integer(),
            Some(3660)
        );
        assert_eq!(
            codex_with_token(&updated, "secret", None),
            None,
            "a second pass changes nothing"
        );
        // Each of the three alone is enough to write.
        let no_wait = "[mcp_servers.ava-boards]\nurl = \"u\"\nhttp_headers = { \"X-Ava-Token\" = \"secret\" }\ntool_timeout_sec = 3660\n";
        assert!(
            codex_with_token(no_wait, "secret", None)
                .unwrap()
                .contains("\"X-Ava-Ask-Wait\" = \"3600\"")
        );
        let no_timeout = "[mcp_servers.ava-boards]\nurl = \"u\"\nhttp_headers = { \"X-Ava-Token\" = \"secret\", \"X-Ava-Ask-Wait\" = \"3600\" }\n";
        assert!(
            codex_with_token(no_timeout, "secret", None)
                .unwrap()
                .contains("tool_timeout_sec = 3660")
        );
    }

    #[test]
    fn configs_follow_the_wsl_address_on_windows() {
        // Claude Code: another URL than the one given means adding the boards again; none given (macOS), no check.
        let headers =
            json!({ "X-Ava-Token": "secret", "X-Ava-Terminal": "t", "X-Ava-Ask-Wait": "3600", "X-Ava-Servers": "" });
        let at = |url: &str| json!({ "mcpServers": { "ava-boards": { "url": url, "headers": headers, "timeout": 3_660_000 } } });
        let wsl = "http://172.26.224.1:9130/mcp";
        assert!(claude_needs_update(
            &at("http://127.0.0.1:9130/mcp"),
            "secret",
            Some(wsl)
        ));
        assert!(!claude_needs_update(&at(wsl), "secret", Some(wsl)));
        assert!(!claude_needs_update(&at("http://127.0.0.1:9130/mcp"), "secret", None));
        // Codex: the URL is replaced in place, the rest kept; once is enough.
        let config = "[mcp_servers.ava-boards]\nurl = \"http://127.0.0.1:9130/mcp\"\nhttp_headers = { \"X-Ava-Token\" = \"secret\", \"X-Ava-Ask-Wait\" = \"3600\" }\ntool_timeout_sec = 3660\n";
        assert_eq!(codex_with_token(config, "secret", None), None);
        let updated = codex_with_token(config, "secret", Some(wsl)).unwrap();
        let table: toml::Table = updated.parse().unwrap();
        assert_eq!(table["mcp_servers"]["ava-boards"]["url"].as_str(), Some(wsl));
        assert_eq!(updated.matches("url =").count(), 1, "{updated}");
        assert_eq!(codex_with_token(&updated, "secret", Some(wsl)), None);
    }

    #[test]
    fn writes_the_codex_config_through_a_temporary_file() {
        let dir = scratch("codex-config");
        let file = dir.join("config.toml");
        std::fs::write(&file, "model = \"o3\"\n\n[mcp_servers.ava-boards]\nurl = \"u\"\n").unwrap();
        write_codex_boards(&file, "secret", None).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("model = \"o3\"\n"), "{text}");
        assert!(
            text.contains("tool_timeout_sec = 3660") && text.contains("\"X-Ava-Token\" = \"secret\""),
            "{text}"
        );
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(names, ["config.toml"], "no temporary file left behind");
        // Missing, or without the boards: nothing is written.
        write_codex_boards(&dir.join("none.toml"), "secret", None).unwrap();
        assert!(!dir.join("none.toml").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn codex_launched_by_ava_reads_the_token_from_its_terminal() {
        let dir = std::env::temp_dir().join(format!("ava-codex-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.toml"), "[mcp_servers.ava-boards]\nurl = \"u\"\n").unwrap();
        let args = codex_args(Some(&dir), &[], true).join(" ");
        assert!(args.contains("mcp_servers.ava-ide.env_http_headers={ \"X-Ava-Token\" = \"AVA_LOCAL_TOKEN\" }"));
        assert!(
            args.contains("mcp_servers.ava-boards.env_http_headers=")
                && args.contains("\"X-Ava-Token\" = \"AVA_LOCAL_TOKEN\"")
        );
        // With AVA's servers, the old entry is off for the launch, written either way TOML allows.
        for table in ["[mcp_servers.ava-boards]", "[mcp_servers.\"ava-boards\"]"] {
            std::fs::write(dir.join("config.toml"), format!("{table}\nurl = \"u\"\n")).unwrap();
            let args = codex_args(Some(&dir), &[crate::ava_mcp::Server::Board], true);
            assert!(
                args.iter().any(|a| a == "mcp_servers.ava-boards.enabled=false"),
                "{table}: {args:?}"
            );
            assert!(args.iter().any(|a| a.starts_with("mcp_servers.ava-board.url=")));
        }
        std::fs::write(dir.join("config.toml"), "[mcp_servers.other]\nurl = \"u\"\n").unwrap();
        let args = codex_args(Some(&dir), &[crate::ava_mcp::Server::Board], true);
        assert!(!args.iter().any(|a| a.contains("ava-boards")), "{args:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn codex_launched_by_ava_sends_its_terminal_and_waits_long() {
        let dir = scratch("codex-args");
        std::fs::write(dir.join("config.toml"), "[mcp_servers.ava-boards]\nurl = \"u\"\n").unwrap();
        let args = board_args(Some(&dir));
        assert!(
            args.windows(2)
                .any(|w| w[0] == "-c" && w[1] == "mcp_servers.ava-boards.tool_timeout_sec=3660"),
            "{args:?}"
        );
        let headers = args
            .iter()
            .find(|a| a.starts_with("mcp_servers.ava-boards.env_http_headers="))
            .unwrap();
        assert!(
            headers.contains("\"X-Ava-Terminal\" = \"AVA_TERMINAL_ID\""),
            "{headers}"
        );
        // Without the boards in its config, Codex is told nothing about them.
        std::fs::write(dir.join("config.toml"), "model = \"o3\"\n").unwrap();
        assert!(board_args(Some(&dir)).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn names_the_agent_that_changed_the_board() {
        assert_eq!(actor_of(Some("claude")), "agent/claude");
        assert_eq!(actor_of(Some("codex")), "agent/codex");
        assert_eq!(actor_of(None), "agent");
        // A header that is not a plain id is not trusted as one.
        assert_eq!(actor_of(Some("you\"/x")), "agent");
    }

    #[test]
    fn claim_moves_the_task_in_progress() {
        let dir = std::env::temp_dir().join(format!("ava-board-test-{}", uuid::Uuid::new_v4()));
        let store = Store::open(dir.join("ava.json")).unwrap();
        let project = crate::projects::new_project(&store, "P".into(), None).unwrap();
        store
            .write(|d| {
                let p = crate::projects::find(d, &project.id)?;
                let todo = NewTask {
                    title: "To do".into(),
                    ..Default::default()
                };
                tasks::create(p, todo, 1, tasks::YOU)?;
                let review = NewTask {
                    title: "In review".into(),
                    status: Some(Status::IN_REVIEW),
                    ..Default::default()
                };
                tasks::create(p, review, 2, tasks::YOU)
            })
            .unwrap();
        let ids: Vec<String> = store.read(|d| d.projects[0].tasks.iter().map(|t| t.id.clone()).collect());
        let after = super::start_claimed(&store, &project.id, &ids[0], tasks::YOU, "agent/claude").unwrap();
        assert_eq!(after.tasks[0].status, Status::IN_PROGRESS);
        assert_eq!(after.tasks[0].assignees, [tasks::YOU], "the claimer is assigned");
        assert_eq!(after.tasks[0].activity.last().unwrap().actor, "agent/claude");
        let after = super::start_claimed(&store, &project.id, &ids[1], tasks::YOU, "agent/claude").unwrap();
        assert_eq!(
            after.tasks[1].status,
            Status::IN_REVIEW,
            "a task further along stays where it is"
        );
    }

    #[test]
    fn an_agent_that_starts_a_task_takes_it() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"team":{"members":[{"id":"m1","botId":"b","createdAt":1}]}}"#,
        )
        .unwrap();
        let bot = Caller {
            project: Some("p".into()),
            member: Some("m1".into()),
            ..Default::default()
        };
        let claude = Caller {
            agent: Some("claude".into()),
            ..Default::default()
        };
        let stranger = Caller {
            member: Some("m9".into()),
            ..Default::default()
        };
        assert_eq!(starter(&p, &bot).as_deref(), Some("m1"));
        assert_eq!(starter(&p, &claude), None);
        assert_eq!(
            starter(&p, &stranger),
            None,
            "a member of another project is no one here"
        );
        for (caller, expected) in [(&bot, "m1"), (&claude, tasks::YOU)] {
            // As update_task does it.
            let task = NewTask {
                title: "Cart".into(),
                ..Default::default()
            };
            tasks::create(&mut p, task, 1, "agent").unwrap();
            let task = p.tasks.last().unwrap();
            let id = task.id.clone();
            let mut fields = TaskFields::of(task);
            fields.starter = starter(&p, caller);
            fields.status = parse("inProgress").unwrap();
            tasks::update(&mut p, &id, fields, "agent").unwrap();
            assert_eq!(p.tasks.last().unwrap().assignees, [expected]);
        }
    }

    #[test]
    fn reads_sizes_and_the_old_estimates_in_hours() {
        assert_eq!(size_of(&json!({})), Ok(None));
        assert_eq!(size_of(&json!({ "size": "xl" })), Ok(Some(Some(Size::Xl))));
        assert_eq!(size_of(&json!({ "size": "none" })), Ok(Some(None)));
        assert!(size_of(&json!({ "size": "huge-ish" })).is_err());
        // Agents that still send hours get the size they stand for.
        assert_eq!(size_of(&json!({ "estimate": 1.5 })), Ok(Some(Some(Size::S))));
        assert_eq!(size_of(&json!({ "estimate": "3h" })), Ok(Some(Some(Size::M))));
        assert_eq!(size_of(&json!({ "estimate": "L" })), Ok(Some(Some(Size::L))));
        assert_eq!(size_of(&json!({ "estimate": 0 })), Ok(Some(None)));
    }

    #[test]
    fn tells_agents_what_a_task_is_missing() {
        let mut p: Project = serde_json::from_str(r#"{"id":"p","name":"P","createdAt":1}"#).unwrap();
        tasks::create(
            &mut p,
            NewTask {
                title: "Cart".into(),
                ..Default::default()
            },
            1,
            "agent",
        )
        .unwrap();
        let id = p.tasks[0].id.clone();
        assert_eq!(
            missing_note(&p, &id, false, false),
            " Missing: type, priority, size, tags, assignees — set them with update_task."
        );
        assert_eq!(
            missing_note(&p, &id, true, true),
            " Missing: size, assignees — set them with update_task."
        );
        let task = &mut p.tasks[0];
        task.size = Some(Size::M);
        task.priority = Some(Priority::High);
        task.tags = vec!["payments".into()];
        task.assignees = vec![tasks::YOU.into()];
        assert_eq!(missing_note(&p, &id, true, false), "");
        p.tasks[0].size = None;
        p.tasks[0].status = Status::DONE;
        assert_eq!(missing_note(&p, &id, true, false), "", "nothing to say of a done task");
    }

    #[test]
    fn reads_statuses_and_priorities() {
        assert_eq!(priority(Some("none".into())).ok(), Some(Some(None)));
        assert_eq!(priority(Some("high".into())).ok(), Some(Some(Some(Priority::High))));
        assert_eq!(priority(None).ok(), Some(None));
    }

    #[test]
    fn agents_write_to_their_project_and_linked_boards() {
        let data: Data = serde_json::from_str(
            r#"{"projects":[{"id":"a","name":"A","createdAt":1},{"id":"b","name":"B","createdAt":1},
               {"id":"c","name":"C","createdAt":1}]}"#,
        )
        .unwrap();
        let mut access = BoardAccess::default();
        access.links.push(BoardLink {
            from: "a".into(),
            to: "b".into(),
        });
        assert!(access.may_write(Some("a"), "a", &data));
        assert!(access.may_write(Some("a"), "b", &data));
        assert!(!access.may_write(Some("a"), "c", &data));
        assert!(!access.may_write(Some("b"), "a", &data), "links go one way");
        // Outside AVA, or from a project that is gone: the outside rule.
        assert!(access.may_write(None, "c", &data));
        assert!(access.may_write(Some("gone"), "c", &data));
        access.outside = false;
        assert!(!access.may_write(None, "c", &data));
        // An old ava.json, without the field: outside agents still write.
        let old: crate::store::Settings = serde_json::from_str("{}").unwrap();
        assert!(old.board_access.outside);
    }
}
