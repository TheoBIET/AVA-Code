//! MCP diet: one stdio MCP server shared by every session of a project, instead of one per agent. AVA runs the
//! server's command once (from the project's `.mcp.json`) and serves it over Streamable HTTP on
//! `http://127.0.0.1:<port>/mcp/<token>`; each agent AVA launches in the project gets that URL in its own launch
//! config (Claude Code: `--mcp-config` plus `disabledMcpjsonServers` in its `--settings`; Codex: `-c mcp_servers.<name>.url`),
//! never in the user's config files.
//!
//! The bridge is a minimal JSON-RPC multiplexer, no MCP crate: each client request gets a fresh id on the way to the
//! child and its own back on the way out (`Remap`). The child is initialized once: the first client's `initialize`
//! goes through, later clients get the same answer, and `notifications/initialized` is sent once. Server requests
//! (`roots/list`, `ping`) are answered by the bridge; server notifications (logs, list changes) are dropped. Replies are
//! plain JSON (no SSE stream), which the Streamable HTTP transport allows. Sharing is a per-server choice (Settings in
//! the MCP view), off by default: servers that keep state per client (a browser, a shell) should stay unshared.

use crate::wsl::Command;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How long a tool call may take before the client gets an error.
const CALL_TIMEOUT: Duration = Duration::from_secs(600);
const BODY_LIMIT: usize = 8 << 20;

// ---------------------------------------------------------------------------------------------------------------
// Id remapping

/// What a line from the child is, once its id is mapped back.
#[derive(Debug, PartialEq)]
pub(crate) enum Inbound {
    /// The answer to a client's request: the child's id for it, the client, and the message with the client's own id.
    Response(u64, String, Value),
    /// A request of the server's (`roots/list`, `ping`…): the bridge answers it.
    Request(Value),
    /// A notification (logs, list changes), or an answer nobody waits for.
    Other(Value),
}

/// Client ids ↔ the child's: every request out gets the next number, and its client and own id are kept until the
/// answer comes back.
#[derive(Debug, Default)]
pub(crate) struct Remap {
    next: u64,
    pending: HashMap<u64, (String, Value)>,
}

impl Remap {
    /// A client's message on its way to the child: a request gets a fresh id (returned), a notification goes as it is
    /// (a cancellation names the fresh id of the request it cancels).
    pub fn outbound(&mut self, client: &str, mut message: Value) -> (Value, Option<u64>) {
        let is_request = message.get("method").is_some() && message.get("id").is_some_and(|id| !id.is_null());
        if is_request {
            self.next += 1;
            let id = self.next;
            let original = message["id"].take();
            message["id"] = json!(id);
            self.pending.insert(id, (client.to_owned(), original));
            return (message, Some(id));
        }
        if message.get("method").and_then(Value::as_str) == Some("notifications/cancelled")
            && let Some(theirs) = message.pointer("/params/requestId").cloned()
            && let Some(ours) = self
                .pending
                .iter()
                .find(|(_, (c, id))| c == client && *id == theirs)
                .map(|(ours, _)| *ours)
        {
            message["params"]["requestId"] = json!(ours);
        }
        (message, None)
    }

    /// A line from the child.
    pub fn inbound(&mut self, mut message: Value) -> Inbound {
        let is_answer =
            message.get("method").is_none() && (message.get("result").is_some() || message.get("error").is_some());
        if is_answer {
            if let Some(ours) = message.get("id").and_then(Value::as_u64)
                && let Some((client, original)) = self.pending.remove(&ours)
            {
                message["id"] = original;
                return Inbound::Response(ours, client, message);
            }
            return Inbound::Other(message);
        }
        if message.get("method").is_some() && message.get("id").is_some_and(|id| !id.is_null()) {
            return Inbound::Request(message);
        }
        Inbound::Other(message)
    }

    /// A request that will get no answer (timed out, the client left).
    pub fn forget(&mut self, id: u64) {
        self.pending.remove(&id);
    }

    #[cfg(test)]
    pub fn waiting(&self) -> usize {
        self.pending.len()
    }
}

/// The bridge's own answer to a server's request.
pub(crate) fn answer_server(request: &Value, root: &Path) -> Value {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    match request.get("method").and_then(Value::as_str).unwrap_or_default() {
        "roots/list" => json!({
            "jsonrpc": "2.0", "id": id,
            "result": { "roots": [{
                "uri": format!("file://{}", root.display()),
                "name": root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            }] },
        }),
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        method => json!({
            "jsonrpc": "2.0", "id": id,
            "error": { "code": -32601, "message": format!("{method} is not available through AVA's shared server") },
        }),
    }
}

/// `${VAR}` and `${VAR:-default}` in a `.mcp.json` value, from `vars`; unknown ones become empty (or the default).
pub(crate) fn expand(value: &str, vars: &HashMap<String, String>) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let inner = &after[..end];
        let (name, default) = inner.split_once(":-").map_or((inner, ""), |(n, d)| (n, d));
        out.push_str(vars.get(name).map_or(default, String::as_str));
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// A server that likely keeps state per client (a browser, a shell, a connection): sharing it may mix sessions.
pub(crate) fn likely_stateful(name: &str, entry: &Value) -> bool {
    const STATEFUL: [&str; 11] = [
        "playwright",
        "puppeteer",
        "browser",
        "chrome",
        "selenium",
        "shell",
        "terminal",
        "desktop-commander",
        "tmux",
        "ssh",
        "jupyter",
    ];
    let mut words = vec![name.to_ascii_lowercase()];
    if let Some(command) = entry.get("command").and_then(Value::as_str) {
        words.push(command.to_ascii_lowercase());
    }
    if let Some(args) = entry.get("args").and_then(Value::as_array) {
        words.extend(args.iter().filter_map(Value::as_str).map(str::to_ascii_lowercase));
    }
    words.iter().any(|w| STATEFUL.iter().any(|s| w.contains(s)))
}

// ---------------------------------------------------------------------------------------------------------------
// Bridges

struct Bridge {
    project_id: String,
    name: String,
    token: String,
    root: PathBuf,
    pid: u32,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    remap: Mutex<Remap>,
    waiters: Mutex<HashMap<u64, Sender<Value>>>,
    /// The child's answer to the first `initialize`, given to every later client.
    init: Mutex<Option<Value>>,
    initialized: AtomicBool,
    clients: Mutex<HashSet<String>>,
    alive: AtomicBool,
}

impl Bridge {
    fn send(&self, message: &Value) -> Result<()> {
        let mut stdin = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        writeln!(stdin, "{message}")
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("The shared server {} stopped: {e}", self.name))
    }

    /// A client's request, through to the child and its answer back.
    fn call(&self, client: &str, request: Value) -> Value {
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let error =
            |message: String| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32603, "message": message } });
        if !self.alive.load(Ordering::Relaxed) {
            return error(format!("The shared server {} is not running.", self.name));
        }
        let (tx, rx) = channel();
        let (message, ours) = self
            .remap
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .outbound(client, request);
        let Some(ours) = ours else {
            return error("Not a request.".into());
        };
        self.waiters.lock().unwrap_or_else(|e| e.into_inner()).insert(ours, tx);
        if let Err(e) = self.send(&message) {
            self.waiters.lock().unwrap_or_else(|e| e.into_inner()).remove(&ours);
            self.remap.lock().unwrap_or_else(|e| e.into_inner()).forget(ours);
            return error(e);
        }
        match rx.recv_timeout(CALL_TIMEOUT) {
            Ok(answer) => answer,
            Err(_) => {
                self.waiters.lock().unwrap_or_else(|e| e.into_inner()).remove(&ours);
                self.remap.lock().unwrap_or_else(|e| e.into_inner()).forget(ours);
                error(format!("The shared server {} did not answer.", self.name))
            }
        }
    }

    /// `initialize`: the child's own answer the first time, the same one for every later client.
    fn initialize(&self, client: &str, request: Value) -> Value {
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let mut init = self.init.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(result) = init.as_ref() {
            return json!({ "jsonrpc": "2.0", "id": id, "result": result });
        }
        let answer = self.call(client, request);
        if let Some(result) = answer.get("result") {
            *init = Some(result.clone());
        }
        answer
    }

    /// A client's notification: `initialized` goes once, a cancellation is mapped, the rest go as they are.
    fn notify(&self, client: &str, message: Value) {
        if message.get("method").and_then(Value::as_str) == Some("notifications/initialized")
            && self.initialized.swap(true, Ordering::Relaxed)
        {
            return;
        }
        let (message, _) = self
            .remap
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .outbound(client, message);
        let _ = self.send(&message);
    }

    fn stop(&self) {
        self.alive.store(false, Ordering::Relaxed);
        #[cfg(unix)]
        // SAFETY: a signal to the process group the bridge made for its child (`process_group(0)`).
        unsafe {
            libc::kill(-(i32::try_from(self.pid).unwrap_or(i32::MAX)), libc::SIGTERM);
        }
        #[cfg(windows)]
        crate::wsl::kill_tree(self.pid);
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
    }
}

static BRIDGES: LazyLock<Mutex<HashMap<String, Arc<Bridge>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static PORT: OnceLock<u16> = OnceLock::new();

fn key(project_id: &str, name: &str) -> String {
    format!("{project_id}\u{1f}{name}")
}

/// The listener, started once on a free port of 127.0.0.1.
fn port() -> Result<u16> {
    if let Some(port) = PORT.get() {
        return Ok(*port);
    }
    let listener =
        TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("Could not open the shared MCP port: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    if PORT.set(port).is_err() {
        return PORT.get().copied().ok_or_else(|| "No port.".to_owned());
    }
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || serve(stream));
        }
    });
    // Windows: also where agents in WSL reach AVA (the token in the path guards both).
    crate::board::wsl_host::listen(port, |stream| {
        std::thread::spawn(move || serve(stream));
    });
    Ok(port)
}

fn url_of(port: u16, token: &str) -> String {
    format!("http://{}:{port}/mcp/{token}", crate::board::wsl_host::host())
}

/// Starts the shared server `name` of the project, unless it runs already: its URL.
fn ensure(store: &Store, project_id: &str, name: &str) -> Result<String> {
    let port = port()?;
    {
        let bridges = BRIDGES.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(bridge) = bridges
            .get(&key(project_id, name))
            .filter(|b| b.alive.load(Ordering::Relaxed))
        {
            return Ok(url_of(port, &bridge.token));
        }
    }
    let project = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).cloned())
        .ok_or_else(crate::projects::not_found)?;
    let root = crate::skills::folder(&project)?;
    let entries = crate::mcp::entries(&root)?;
    let entry = entries
        .get(name)
        .ok_or_else(|| format!("{name} is not in the project's .mcp.json."))?;
    let command = entry
        .get("command")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{name} is not a stdio server: it needs no sharing."))?;
    let mut vars: HashMap<String, String> = std::env::vars().collect();
    for (k, v) in crate::integrations::env(store, project_id) {
        if let Some(v) = v {
            vars.insert(k, v);
        }
    }
    let args: Vec<String> = entry
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(|s| expand(s, &vars)).collect())
        .unwrap_or_default();
    let mut process = Command::new(expand(command, &vars));
    process
        .args(&args)
        .current_dir(&root)
        .env("PATH", crate::agents::program_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (k, v) in crate::integrations::env(store, project_id) {
        if let Some(v) = v {
            process.env(k, v);
        }
    }
    if let Some(env) = entry.get("env").and_then(Value::as_object) {
        for (k, v) in env {
            if let Some(v) = v.as_str() {
                process.env(k, expand(v, &vars));
            }
        }
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut process, 0);
    let mut child = process.spawn().map_err(|e| format!("Could not start {name}: {e}"))?;
    let stdin = child.stdin.take().ok_or("No input to the server.")?;
    let stdout = child.stdout.take().ok_or("No output from the server.")?;
    let bridge = Arc::new(Bridge {
        project_id: project_id.to_owned(),
        name: name.to_owned(),
        token: uuid::Uuid::new_v4().simple().to_string(),
        root,
        pid: child.id(),
        stdin: Mutex::new(stdin),
        child: Mutex::new(child),
        remap: Mutex::new(Remap::default()),
        waiters: Mutex::new(HashMap::new()),
        init: Mutex::new(None),
        initialized: AtomicBool::new(false),
        clients: Mutex::new(HashSet::new()),
        alive: AtomicBool::new(true),
    });
    let reader = bridge.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let inbound = reader.remap.lock().unwrap_or_else(|e| e.into_inner()).inbound(message);
            match inbound {
                Inbound::Response(ours, _, answer) => {
                    let waiter = reader.waiters.lock().unwrap_or_else(|e| e.into_inner()).remove(&ours);
                    if let Some(waiter) = waiter {
                        let _ = waiter.send(answer);
                    }
                }
                Inbound::Request(request) => {
                    let _ = reader.send(&answer_server(&request, &reader.root));
                }
                Inbound::Other(_) => {}
            }
        }
        reader.alive.store(false, Ordering::Relaxed);
        // Every caller still waiting gets an error: their senders go.
        reader.waiters.lock().unwrap_or_else(|e| e.into_inner()).clear();
        let _ = reader.child.lock().unwrap_or_else(|e| e.into_inner()).wait();
    });
    let url = url_of(port, &bridge.token);
    BRIDGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key(project_id, name), bridge);
    Ok(url)
}

fn stop(project_id: &str, name: &str) {
    let bridge = BRIDGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&key(project_id, name));
    if let Some(bridge) = bridge {
        std::thread::spawn(move || bridge.stop());
    }
}

/// Stops every shared server: AVA quits.
pub fn stop_all() {
    let all: Vec<Arc<Bridge>> = BRIDGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
        .map(|(_, b)| b)
        .collect();
    for bridge in all {
        bridge.stop();
    }
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP

fn reply(stream: &mut TcpStream, status: &str, session: Option<&str>, body: Option<&Value>) {
    let body = body.map(Value::to_string).unwrap_or_default();
    let session = session.map(|s| format!("Mcp-Session-Id: {s}\r\n")).unwrap_or_default();
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\n{session}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
}

fn serve(mut stream: TcpStream) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let Ok(read) = stream.try_clone() else { return };
    let mut reader = BufReader::new(read);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut words = line.split_whitespace();
    let (method, path) = (
        words.next().unwrap_or_default().to_owned(),
        words.next().unwrap_or_default().to_owned(),
    );
    let (mut length, mut origin, mut session) = (0usize, false, None::<String>);
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            let value = value.trim();
            match name.to_ascii_lowercase().as_str() {
                "content-length" => length = value.parse().unwrap_or(0),
                "origin" => origin = true,
                "mcp-session-id" => session = Some(value.to_owned()).filter(|v| !v.is_empty()),
                _ => {}
            }
        }
    }
    // Agents on this Mac only: a page in a browser sends an Origin.
    if origin {
        return reply(&mut stream, "403 Forbidden", None, None);
    }
    let token = path
        .strip_prefix("/mcp/")
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default();
    let bridge = BRIDGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .find(|b| !token.is_empty() && b.token == token)
        .cloned();
    let Some(bridge) = bridge else {
        return reply(&mut stream, "404 Not Found", None, None);
    };
    match method.as_str() {
        "POST" => {}
        "DELETE" => {
            if let Some(session) = &session {
                bridge.clients.lock().unwrap_or_else(|e| e.into_inner()).remove(session);
            }
            return reply(&mut stream, "200 OK", None, None);
        }
        // No stream of server messages: the transport allows a 405 here.
        _ => return reply(&mut stream, "405 Method Not Allowed", None, None),
    }
    let mut body = vec![0; length.min(BODY_LIMIT)];
    if reader.read_exact(&mut body).is_err() {
        return;
    }
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return reply(&mut stream, "400 Bad Request", None, None);
    };
    let is_init = |m: &Value| m.get("method").and_then(Value::as_str) == Some("initialize");
    let starts = match &request {
        Value::Array(items) => items.iter().any(is_init),
        one => is_init(one),
    };
    let client = match (&session, starts) {
        (_, true) => uuid::Uuid::new_v4().to_string(),
        (Some(s), false) => s.clone(),
        (None, false) => "anonymous".to_owned(),
    };
    bridge
        .clients
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(client.clone());
    let handle = |message: Value| -> Option<Value> {
        let is_request = message.get("method").is_some() && message.get("id").is_some_and(|id| !id.is_null());
        if !is_request {
            if message.get("method").is_some() {
                bridge.notify(&client, message);
            }
            return None;
        }
        Some(if is_init(&message) {
            bridge.initialize(&client, message)
        } else {
            bridge.call(&client, message)
        })
    };
    let answers: Option<Value> = match request {
        Value::Array(items) => {
            let out: Vec<Value> = items.into_iter().filter_map(handle).collect();
            (!out.is_empty()).then(|| Value::Array(out))
        }
        one => handle(one),
    };
    let header = starts.then_some(client.as_str());
    match answers {
        Some(answers) => reply(&mut stream, "200 OK", header, Some(&answers)),
        None => reply(&mut stream, "202 Accepted", header, None),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Launches and the MCP view

/// The project's servers to share, as the user chose; only stdio servers of its `.mcp.json`.
fn chosen(store: &Store, project_id: &str) -> Vec<String> {
    store.read(|d| d.mcp_shared.get(project_id).cloned().unwrap_or_default())
}

/// The shared servers an agent launched in the project gets instead of its own: each name and URL, started if need
/// be. A server that cannot start is left to the agent (it starts its own, as before).
pub(crate) fn for_launch(store: &Store, project_id: &str) -> Vec<(String, String)> {
    if project_id.is_empty() {
        return Vec::new();
    }
    chosen(store, project_id)
        .into_iter()
        .filter_map(|name| {
            let url = ensure(store, project_id, &name)
                .map_err(|e| eprintln!("ava: could not share {name}: {e}"))
                .ok()?;
            Some((name, url))
        })
        .collect()
}

/// Claude Code's `--settings` with the shared servers of `.mcp.json` turned off (they come by `--mcp-config`).
pub(crate) fn claude_settings(settings: &str, shared: &[(String, String)]) -> String {
    if shared.is_empty() {
        return settings.to_owned();
    }
    let mut value: Value = serde_json::from_str(settings).unwrap_or_else(|_| json!({}));
    value["disabledMcpjsonServers"] = json!(shared.iter().map(|(n, _)| n).collect::<Vec<_>>());
    value.to_string()
}

/// Claude Code's `--mcp-config`: the shared servers by URL, after `servers` (AVA's own, ava_mcp.rs), in one value.
pub(crate) fn claude_args(shared: &[(String, String)], mut servers: serde_json::Map<String, Value>) -> Vec<String> {
    servers.extend(
        shared
            .iter()
            .map(|(name, url)| (name.clone(), json!({ "type": "http", "url": url }))),
    );
    if servers.is_empty() {
        return Vec::new();
    }
    vec!["--mcp-config".into(), json!({ "mcpServers": servers }).to_string()]
}

/// Codex's `-c` overrides with the shared servers by URL, in place of any it had for them.
pub(crate) fn codex_args(args: Vec<String>, shared: &[(String, String)]) -> Vec<String> {
    if shared.is_empty() {
        return args;
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let pair = args[i] == "-c" && i + 1 < args.len();
        if pair
            && shared
                .iter()
                .any(|(n, _)| args[i + 1].starts_with(&format!("mcp_servers.{n}.")))
        {
            i += 2;
            continue;
        }
        out.push(args[i].clone());
        i += 1;
    }
    for (name, url) in shared {
        out.push("-c".into());
        out.push(format!(
            "mcp_servers.{name}.url={}",
            serde_json::to_string(url).unwrap_or_default()
        ));
    }
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedServer {
    pub name: String,
    pub shared: bool,
    pub running: bool,
    pub pid: Option<u32>,
    /// Agents connected to it since it started.
    pub clients: usize,
    pub stateful: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSharing {
    /// The stdio servers of `.mcp.json`: the ones each agent would start for itself.
    pub servers: Vec<SharedServer>,
    /// The project's sessions with a folder, the project's own folder included.
    pub sessions: usize,
}

/// A shared server's process, for the status bar.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Running {
    pub project_id: String,
    pub name: String,
    pub pid: u32,
    pub clients: usize,
}

pub(crate) fn running() -> Vec<Running> {
    BRIDGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .filter(|b| b.alive.load(Ordering::Relaxed))
        .map(|b| Running {
            project_id: b.project_id.clone(),
            name: b.name.clone(),
            pid: b.pid,
            clients: b.clients.lock().unwrap_or_else(|e| e.into_inner()).len(),
        })
        .collect()
}

#[tauri::command]
pub async fn mcp_sharing(app: AppHandle, project_id: String) -> Result<McpSharing> {
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        let project = store
            .read(|d| d.projects.iter().find(|p| p.id == project_id).cloned())
            .ok_or_else(crate::projects::not_found)?;
        let Ok(root) = crate::skills::folder(&project) else {
            return Ok(McpSharing {
                servers: Vec::new(),
                sessions: 0,
            });
        };
        let entries = crate::mcp::entries(&root).unwrap_or_default();
        let chosen = chosen(&store, &project_id);
        let live = running();
        let servers = entries
            .iter()
            .filter(|(_, e)| e.get("command").and_then(Value::as_str).is_some())
            .map(|(name, entry)| {
                let run = live.iter().find(|r| r.project_id == project_id && &r.name == name);
                SharedServer {
                    name: name.clone(),
                    shared: chosen.contains(name),
                    running: run.is_some(),
                    pid: run.map(|r| r.pid),
                    clients: run.map_or(0, |r| r.clients),
                    stateful: likely_stateful(name, entry),
                }
            })
            .collect();
        let sessions = 1 + project.sessions.iter().filter(|s| Path::new(&s.path).is_dir()).count();
        Ok(McpSharing { servers, sessions })
    })
    .await
}

/// Shares a stdio server between the project's sessions, or stops sharing it. Agents already running keep what they
/// have; the next ones launched get the change.
#[tauri::command]
pub async fn set_mcp_shared(app: AppHandle, project_id: String, name: String, shared: bool) -> Result<()> {
    {
        let store = app.state::<Store>();
        store.write(|d| {
            let list = d.mcp_shared.entry(project_id.clone()).or_default();
            list.retain(|n| n != &name);
            if shared {
                list.push(name.clone());
            }
            if list.is_empty() {
                d.mcp_shared.remove(&project_id);
            }
            Ok(())
        })?;
    }
    crate::github::blocking(move || {
        if shared {
            ensure(&app.state::<Store>(), &project_id, &name).map(|_| ())
        } else {
            stop(&project_id, &name);
            Ok(())
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remaps_ids_per_client() {
        let mut remap = Remap::default();
        let (a, ours_a) = remap.outbound("A", json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
        let (b, ours_b) = remap.outbound("B", json!({"jsonrpc":"2.0","id":1,"method":"tools/call"}));
        // Both clients used id 1: the child sees two ids.
        assert_eq!((a["id"].clone(), b["id"].clone()), (json!(1), json!(2)));
        assert_eq!((ours_a, ours_b), (Some(1), Some(2)));
        assert_eq!(remap.waiting(), 2);
        // Answers go back to their client, with its id; out of order is fine.
        assert_eq!(
            remap.inbound(json!({"jsonrpc":"2.0","id":2,"result":{"ok":true}})),
            Inbound::Response(2, "B".into(), json!({"jsonrpc":"2.0","id":1,"result":{"ok":true}}))
        );
        assert_eq!(
            remap.inbound(json!({"jsonrpc":"2.0","id":1,"error":{"code":1}})),
            Inbound::Response(1, "A".into(), json!({"jsonrpc":"2.0","id":1,"error":{"code":1}}))
        );
        assert_eq!(remap.waiting(), 0);
        // String ids come back as strings.
        let (_, ours) = remap.outbound("C", json!({"jsonrpc":"2.0","id":"x-7","method":"ping"}));
        assert_eq!(ours, Some(3));
        assert_eq!(
            remap.inbound(json!({"jsonrpc":"2.0","id":3,"result":{}})),
            Inbound::Response(3, "C".into(), json!({"jsonrpc":"2.0","id":"x-7","result":{}}))
        );
        // An answer nobody waits for, a server request, a notification.
        assert!(matches!(
            remap.inbound(json!({"jsonrpc":"2.0","id":99,"result":{}})),
            Inbound::Other(_)
        ));
        assert!(matches!(
            remap.inbound(json!({"jsonrpc":"2.0","id":5,"method":"roots/list"})),
            Inbound::Request(_)
        ));
        assert!(matches!(
            remap.inbound(json!({"jsonrpc":"2.0","method":"notifications/message"})),
            Inbound::Other(_)
        ));
    }

    #[test]
    fn maps_cancellations_and_leaves_notifications() {
        let mut remap = Remap::default();
        remap.outbound("A", json!({"jsonrpc":"2.0","id":"q","method":"tools/call"}));
        remap.outbound("B", json!({"jsonrpc":"2.0","id":"q","method":"tools/call"}));
        let (cancel, ours) = remap.outbound(
            "B",
            json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"q"}}),
        );
        assert_eq!(ours, None);
        assert_eq!(cancel["params"]["requestId"], json!(2));
        let (note, _) = remap.outbound("A", json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
        assert_eq!(note, json!({"jsonrpc":"2.0","method":"notifications/initialized"}));
    }

    #[test]
    fn answers_the_servers_requests() {
        let root = Path::new("/Users/me/Development/halden");
        let roots = answer_server(&json!({"jsonrpc":"2.0","id":4,"method":"roots/list"}), root);
        assert_eq!(roots["id"], json!(4));
        assert_eq!(
            roots["result"]["roots"][0]["uri"],
            json!("file:///Users/me/Development/halden")
        );
        let other = answer_server(&json!({"jsonrpc":"2.0","id":5,"method":"sampling/createMessage"}), root);
        assert_eq!(other["error"]["code"], json!(-32601));
    }

    #[test]
    fn expands_variables() {
        let vars = HashMap::from([("LINEAR_KEY".to_owned(), "k1".to_owned())]);
        assert_eq!(expand("Bearer ${LINEAR_KEY}", &vars), "Bearer k1");
        assert_eq!(expand("${MISSING:-x}/${MISSING}", &vars), "x/");
        assert_eq!(expand("plain", &vars), "plain");
        assert_eq!(expand("${OPEN", &vars), "${OPEN");
    }

    #[test]
    fn tells_launches_about_shared_servers() {
        let shared = vec![("linear".to_owned(), "http://127.0.0.1:5/mcp/t".to_owned())];
        let settings = claude_settings(r#"{"hooks":{}}"#, &shared);
        let value: Value = serde_json::from_str(&settings).unwrap();
        assert_eq!(value["disabledMcpjsonServers"], json!(["linear"]));
        assert_eq!(value["hooks"], json!({}));
        assert_eq!(claude_settings("{}", &[]), "{}");
        let args = claude_args(&shared, serde_json::Map::new());
        assert_eq!(args[0], "--mcp-config");
        let config: Value = serde_json::from_str(&args[1]).unwrap();
        assert_eq!(config["mcpServers"]["linear"]["type"], json!("http"));
        let codex = codex_args(
            vec![
                "-c".into(),
                "notify=[]".into(),
                "-c".into(),
                "mcp_servers.linear.command=\"npx\"".into(),
                "-c".into(),
                "mcp_servers.linear.args=[]".into(),
            ],
            &shared,
        );
        assert_eq!(
            codex,
            [
                "-c",
                "notify=[]",
                "-c",
                "mcp_servers.linear.url=\"http://127.0.0.1:5/mcp/t\""
            ]
        );
    }

    #[test]
    fn flags_servers_that_keep_state() {
        assert!(likely_stateful(
            "playwright",
            &json!({"command":"npx","args":["@playwright/mcp"]})
        ));
        assert!(likely_stateful(
            "web",
            &json!({"command":"npx","args":["-y","@browsermcp/mcp"]})
        ));
        assert!(!likely_stateful(
            "linear",
            &json!({"command":"npx","args":["-y","linear-mcp"]})
        ));
    }
}
