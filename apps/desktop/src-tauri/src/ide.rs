//! AVA Code as Claude Code's IDE, the way its VS Code extension is: a WebSocket MCP server on 127.0.0.1, announced by a
//! lock file in `~/.claude/ide/`, so `claude` run in AVA's terminals sees the open file and the selected lines, and can
//! open files in AVA. The protocol is the one claudecode.nvim documents. Codex and other MCP clients get the same
//! editor tools over plain MCP on the boards' port (`/ide`, `mcp_answer`).
//!
//! On Windows, `claude` runs in WSL and finds the lock file in the distro's home (AVA's `HOME`). In WSL's NAT mode it
//! cannot reach Windows on 127.0.0.1: the server listens on the Windows side of WSL's network too (`wsl_host`), and
//! AVA's terminals tell Claude Code that address in `CLAUDE_CODE_IDE_HOST_OVERRIDE`, which it uses for its IDE's host.

use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::{Message, WebSocket};

type Result<T> = std::result::Result<T, String>;

const AUTH_HEADER: &str = "x-claude-code-ide-authorization";

#[derive(Default)]
struct Shared {
    selection: Option<Value>,
    editors: Vec<Value>,
    folders: Vec<String>,
    clients: Vec<Sender<String>>,
    /// Diffs Claude Code waits on, by tab name: how to answer the `openDiff` call.
    diffs: Vec<PendingDiff>,
    /// The editor's problems, by file URI then by source (`lint`, `lsp`), as VS Code gives them.
    diagnostics: std::collections::BTreeMap<String, std::collections::BTreeMap<String, Vec<Value>>>,
}

struct PendingDiff {
    tab: String,
    id: Value,
    client: Sender<String>,
}

/// The server: its port and token, and what the editor shows now.
#[derive(Clone)]
pub struct Ide {
    pub port: u16,
    token: String,
    shared: Arc<Mutex<Shared>>,
}

impl Ide {
    /// Listens on a free port of 127.0.0.1 and writes the lock file. `None` when it cannot listen.
    pub fn start(app: AppHandle) -> Option<Self> {
        let listener = TcpListener::bind("127.0.0.1:0").ok()?;
        let port = listener.local_addr().ok()?.port();
        let ide = Self {
            port,
            token: uuid::Uuid::new_v4().simple().to_string(),
            shared: Arc::default(),
        };
        ide.write_lock();
        let server = ide.clone();
        let (wsl_server, wsl_app) = (ide.clone(), app.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (server, app) = (server.clone(), app.clone());
                std::thread::spawn(move || server.serve(stream, &app));
            }
        });
        crate::board::wsl_host::listen(port, move |stream| {
            let (server, app) = (wsl_server.clone(), wsl_app.clone());
            std::thread::spawn(move || server.serve(stream, &app));
        });
        Some(ide)
    }

    fn lock_path(&self) -> PathBuf {
        crate::agents::home()
            .join(".claude/ide")
            .join(format!("{}.lock", self.port))
    }

    fn write_lock(&self) {
        let folders = self.shared.lock().map(|s| s.folders.clone()).unwrap_or_default();
        let lock = json!({
            "pid": std::process::id(),
            "workspaceFolders": folders,
            "ideName": "AVA Code",
            "transport": "ws",
            "authToken": self.token,
        });
        let path = self.lock_path();
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&path, lock.to_string());
        // The token is the key to the server: the file is the user's alone.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }

    /// Removes the lock file, as AVA quits.
    pub fn stop(&self) {
        let _ = std::fs::remove_file(self.lock_path());
    }

    /// The environment that makes `claude` connect to AVA.
    pub fn env(&self) -> Vec<(&'static str, String)> {
        let mut env = vec![
            ("CLAUDE_CODE_SSE_PORT", self.port.to_string()),
            ("ENABLE_IDE_INTEGRATION", "true".to_owned()),
        ];
        // WSL in NAT mode: where Windows is, as Claude Code's IDE host (it would try 127.0.0.1, the distro's VM).
        let host = crate::board::wsl_host::host();
        if host != crate::board::wsl_host::LOOPBACK {
            env.push(("CLAUDE_CODE_IDE_HOST_OVERRIDE", host.to_owned()));
        }
        env
    }

    fn serve(&self, stream: TcpStream, app: &AppHandle) {
        let token = self.token.clone();
        let check = move |request: &Request, response: Response| -> std::result::Result<Response, ErrorResponse> {
            let given = request.headers().get(AUTH_HEADER).and_then(|v| v.to_str().ok());
            if given == Some(token.as_str()) {
                Ok(response)
            } else {
                let mut refused = ErrorResponse::new(Some("unauthorized".into()));
                *refused.status_mut() = tungstenite::http::StatusCode::UNAUTHORIZED;
                Err(refused)
            }
        };
        let Ok(mut socket) = tungstenite::accept_hdr(stream, check) else {
            return;
        };
        let _ = socket.get_ref().set_read_timeout(Some(Duration::from_millis(100)));
        let (sender, outgoing) = channel();
        if let Ok(mut shared) = self.shared.lock() {
            shared.clients.push(sender.clone());
        }
        self.run(&mut socket, &outgoing, &sender, app);
    }

    fn run(
        &self,
        socket: &mut WebSocket<TcpStream>,
        outgoing: &Receiver<String>,
        me: &Sender<String>,
        app: &AppHandle,
    ) {
        loop {
            while let Ok(text) = outgoing.try_recv() {
                if socket.send(Message::text(text)).is_err() {
                    return;
                }
            }
            match socket.read() {
                Ok(Message::Text(text)) => {
                    let Ok(request) = serde_json::from_str::<Value>(&text) else {
                        continue;
                    };
                    if let Some(reply) = self.answer(&request, me, app)
                        && socket.send(Message::text(reply.to_string())).is_err()
                    {
                        return;
                    }
                }
                Ok(Message::Close(_)) => return,
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(_) => return,
            }
        }
    }

    /// The JSON-RPC answer to a request; `None` for a notification.
    fn answer(&self, request: &Value, me: &Sender<String>, app: &AppHandle) -> Option<Value> {
        let id = request.get("id")?.clone();
        let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
        // A diff is answered later, when the user accepts or rejects it in AVA.
        if method == "tools/call" && request.pointer("/params/name").and_then(Value::as_str) == Some("openDiff") {
            let args = request.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            let tab = args
                .get("tab_name")
                .and_then(Value::as_str)
                .unwrap_or("Claude's changes")
                .to_owned();
            if let Ok(mut shared) = self.shared.lock() {
                shared.diffs.retain(|d| d.tab != tab);
                shared.diffs.push(PendingDiff {
                    tab: tab.clone(),
                    id,
                    client: me.clone(),
                });
            }
            let _ = app.emit(
                "ide-open-diff",
                json!({
                    "tab": tab,
                    "path": args.get("old_file_path").or_else(|| args.get("new_file_path")),
                    "contents": args.get("new_file_contents"),
                }),
            );
            return None;
        }
        let result = match method {
            "initialize" => json!({
                "protocolVersion": request.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-03-26")),
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "ava-code", "version": env!("CARGO_PKG_VERSION") },
            }),
            "tools/list" => json!({ "tools": tools() }),
            "tools/call" => {
                let name = request
                    .pointer("/params/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let args = request.pointer("/params/arguments").cloned().unwrap_or(json!({}));
                json!({ "content": [{ "type": "text", "text": self.call(name, &args, app) }] })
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

    pub(crate) fn call(&self, name: &str, args: &Value, app: &AppHandle) -> String {
        let shared = self.shared.lock();
        let Ok(shared) = shared else { return String::new() };
        match name {
            "getCurrentSelection" | "getLatestSelection" => match &shared.selection {
                Some(selection) => {
                    let mut answer = selection.clone();
                    answer["success"] = json!(true);
                    answer.to_string()
                }
                None => json!({ "success": false, "message": "No active editor found" }).to_string(),
            },
            "getOpenEditors" => json!({ "tabs": shared.editors }).to_string(),
            "getWorkspaceFolders" => json!({
                "success": true,
                "folders": shared.folders.iter().map(|f| json!({
                    "name": f.rsplit('/').next().unwrap_or(f), "uri": format!("file://{f}"), "path": f,
                })).collect::<Vec<_>>(),
                "rootPath": shared.folders.first(),
            })
            .to_string(),
            "getDiagnostics" => {
                let only = args.get("uri").and_then(Value::as_str).filter(|u| !u.is_empty());
                diagnostics_of(&shared.diagnostics, only).to_string()
            }
            "checkDocumentDirty" => {
                let path = args.get("filePath").and_then(Value::as_str).unwrap_or_default();
                json!({ "success": true, "filePath": path, "isDirty": false, "isUntitled": false }).to_string()
            }
            "close_tab" | "closeAllDiffTabs" => {
                let tab = args.get("tab_name").and_then(Value::as_str);
                drop(shared);
                let closed = self.close_diffs(tab, app);
                if name == "close_tab" {
                    "TAB_CLOSED".to_owned()
                } else {
                    format!("CLOSED_{closed}_DIFF_TABS")
                }
            }
            "openFile" => {
                let path = args
                    .get("filePath")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let _ = app.emit(
                    "ide-open-file",
                    json!({ "path": path, "startText": args.get("startText") }),
                );
                format!("Opened file: {path}")
            }
            _ => format!("{name} is not supported by AVA Code"),
        }
    }

    /// Closes the diffs Claude Code gave up on (one tab, or all): rejected, so its call ends.
    fn close_diffs(&self, tab: Option<&str>, app: &AppHandle) -> usize {
        let Ok(mut shared) = self.shared.lock() else { return 0 };
        let (gone, kept): (Vec<_>, Vec<_>) = shared.diffs.drain(..).partition(|d| tab.is_none_or(|t| d.tab == t));
        shared.diffs = kept;
        for diff in &gone {
            reply(diff, &["DIFF_REJECTED", &diff.tab]);
            let _ = app.emit("ide-close-diff", &diff.tab);
        }
        gone.len()
    }

    /// The user's answer to a diff: accepted with its final text, or rejected.
    pub fn answer_diff(&self, tab: &str, contents: Option<&str>) {
        let Ok(mut shared) = self.shared.lock() else { return };
        let Some(at) = shared.diffs.iter().position(|d| d.tab == tab) else {
            return;
        };
        let diff = shared.diffs.remove(at);
        match contents {
            Some(text) => reply(&diff, &["FILE_SAVED", text]),
            None => reply(&diff, &["DIFF_REJECTED", &diff.tab]),
        }
    }

    fn broadcast(shared: &mut Shared, message: &Value) {
        let text = message.to_string();
        shared.clients.retain(|client| client.send(text.clone()).is_ok());
    }
}

/// The tools other agents get over plain MCP (`http://127.0.0.1:9130/ide`): what the editor shows, without the diff
/// tabs, which follow Claude Code's own flow.
const SHARED_TOOLS: [&str; 6] = [
    "getCurrentSelection",
    "getLatestSelection",
    "getOpenEditors",
    "getWorkspaceFolders",
    "getDiagnostics",
    "openFile",
];

/// AVA's editor as an MCP server for Codex and other agents, on the boards' port: the same tools as Claude Code's IDE
/// link. `None` for a notification.
pub(crate) fn mcp_answer(request: &Value, app: &AppHandle) -> Option<Value> {
    let id = request.get("id")?.clone();
    let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
    let result = match method {
        "initialize" => json!({
            "protocolVersion": request.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-03-26")),
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "ava-code-ide", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "AVA Code's editor, where the user works: the file and lines they have selected \
                (getCurrentSelection, when they say \"this\" or \"here\"), the open files, the problems linters and \
                language servers found (getDiagnostics), and openFile to show them a file.",
        }),
        "tools/list" => json!({
            "tools": tools()
                .into_iter()
                .filter(|t| t["name"].as_str().is_some_and(|n| SHARED_TOOLS.contains(&n)))
                .collect::<Vec<_>>(),
        }),
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let args = request.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            let ide = app.try_state::<Option<Ide>>();
            match ide.as_deref().and_then(Option::as_ref) {
                Some(ide) if SHARED_TOOLS.contains(&name) => {
                    json!({ "content": [{ "type": "text", "text": ide.call(name, &args, app) }] })
                }
                Some(_) => {
                    json!({ "content": [{ "type": "text", "text": format!("No tool {name}.") }], "isError": true })
                }
                None => {
                    json!({ "content": [{ "type": "text", "text": "AVA's editor link is off." }], "isError": true })
                }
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

/// `getDiagnostics`' answer: each file's problems, every source together; one file when `only` names it.
fn diagnostics_of(
    all: &std::collections::BTreeMap<String, std::collections::BTreeMap<String, Vec<Value>>>,
    only: Option<&str>,
) -> Value {
    let same = |a: &str, b: &str| a == b || a.trim_start_matches("file://") == b.trim_start_matches("file://");
    Value::Array(
        all.iter()
            .filter(|(uri, _)| only.is_none_or(|o| same(uri, o)))
            .map(|(uri, sources)| json!({ "uri": uri, "diagnostics": sources.values().flatten().collect::<Vec<_>>() }))
            .filter(|file| file["diagnostics"].as_array().is_some_and(|d| !d.is_empty()))
            .collect(),
    )
}

/// The JSON-RPC result of an `openDiff` call, as texts.
fn reply(diff: &PendingDiff, texts: &[&str]) {
    let content: Vec<Value> = texts.iter().map(|t| json!({ "type": "text", "text": t })).collect();
    let message = json!({ "jsonrpc": "2.0", "id": diff.id, "result": { "content": content } });
    let _ = diff.client.send(message.to_string());
}

/// The user accepts (`contents`, the text to keep) or rejects (`null`) the diff Claude Code opened.
#[tauri::command]
pub fn ide_diff(ide: State<'_, Option<Ide>>, tab: String, contents: Option<String>) {
    if let Some(ide) = ide.inner() {
        ide.answer_diff(&tab, contents.as_deref());
    }
}

fn tools() -> Vec<Value> {
    let none = json!({ "type": "object", "properties": {} });
    let path =
        json!({ "type": "object", "properties": { "filePath": { "type": "string" } }, "required": ["filePath"] });
    vec![
        json!({ "name": "getCurrentSelection", "description": "The selection in the active editor.", "inputSchema": none }),
        json!({ "name": "getLatestSelection", "description": "The last selection made in an editor.", "inputSchema": none }),
        json!({ "name": "getOpenEditors", "description": "The files open in AVA Code.", "inputSchema": none }),
        json!({ "name": "getWorkspaceFolders", "description": "The project's folders.", "inputSchema": none }),
        json!({ "name": "getDiagnostics", "description": "Problems in the open files.", "inputSchema": {
            "type": "object", "properties": { "uri": { "type": "string" } } } }),
        json!({ "name": "checkDocumentDirty", "description": "Whether a file has unsaved changes.", "inputSchema": path }),
        json!({ "name": "openFile", "description": "Opens a file in AVA Code's editor.", "inputSchema": {
            "type": "object",
            "properties": {
                "filePath": { "type": "string" },
                "startText": { "type": "string" },
                "endText": { "type": "string" },
                "makeFrontmost": { "type": "boolean" }
            },
            "required": ["filePath"] } }),
        json!({ "name": "openDiff", "description": "Shows proposed changes to a file in AVA Code; answers once the user accepts or rejects them.", "inputSchema": {
            "type": "object",
            "properties": {
                "old_file_path": { "type": "string" },
                "new_file_path": { "type": "string" },
                "new_file_contents": { "type": "string" },
                "tab_name": { "type": "string" }
            },
            "required": ["old_file_path", "new_file_path", "new_file_contents", "tab_name"] } }),
        json!({ "name": "close_tab", "description": "Closes a diff tab.", "inputSchema": {
            "type": "object", "properties": { "tab_name": { "type": "string" } }, "required": ["tab_name"] } }),
        json!({ "name": "closeAllDiffTabs", "description": "Closes every diff tab.", "inputSchema": none }),
    ]
}

/// The editor's selection changed: kept for the tools, and sent to the connected agents.
#[tauri::command]
pub fn ide_selection(ide: State<'_, Option<Ide>>, selection: Value) -> Result<()> {
    let Some(ide) = ide.inner() else { return Ok(()) };
    let mut shared = ide.shared.lock().map_err(|e| e.to_string())?;
    shared.selection = Some(selection.clone());
    Ide::broadcast(
        &mut shared,
        &json!({ "jsonrpc": "2.0", "method": "selection_changed", "params": selection }),
    );
    Ok(())
}

/// A file's problems from one source (`lint`, `lsp`), for `getDiagnostics`; Claude is told they changed.
#[tauri::command]
pub fn ide_diagnostics(
    ide: State<'_, Option<Ide>>,
    uri: String,
    source: String,
    diagnostics: Vec<Value>,
) -> Result<()> {
    let Some(ide) = ide.inner() else { return Ok(()) };
    let mut shared = ide.shared.lock().map_err(|e| e.to_string())?;
    let file = shared.diagnostics.entry(uri.clone()).or_default();
    if file.get(&source) == Some(&diagnostics) {
        return Ok(());
    }
    file.insert(source, diagnostics);
    Ide::broadcast(
        &mut shared,
        &json!({ "jsonrpc": "2.0", "method": "diagnostics_changed", "params": { "uris": [uri] } }),
    );
    Ok(())
}

/// Sends lines of a file to the agents as an @-mention (lines from 0), as VS Code's ⌥⌘K; how many agents got it.
#[tauri::command]
pub fn ide_at_mention(
    ide: State<'_, Option<Ide>>,
    file_path: String,
    line_start: Option<u32>,
    line_end: Option<u32>,
) -> Result<usize> {
    let Some(ide) = ide.inner() else { return Ok(0) };
    let mut shared = ide.shared.lock().map_err(|e| e.to_string())?;
    Ide::broadcast(
        &mut shared,
        &json!({ "jsonrpc": "2.0", "method": "at_mentioned", "params": {
            "filePath": file_path, "lineStart": line_start, "lineEnd": line_end,
        } }),
    );
    Ok(shared.clients.len())
}

/// The open files, and the project's folders (written in the lock file).
#[tauri::command]
pub fn ide_workspace(ide: State<'_, Option<Ide>>, folders: Vec<String>, editors: Vec<Value>) -> Result<()> {
    let Some(ide) = ide.inner() else { return Ok(()) };
    let changed = {
        let mut shared = ide.shared.lock().map_err(|e| e.to_string())?;
        shared.editors = editors;
        let changed = shared.folders != folders;
        shared.folders = folders;
        changed
    };
    if changed {
        ide.write_lock();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn other_agents_get_existing_tools() {
        let names: Vec<String> = tools()
            .iter()
            .filter_map(|t| t["name"].as_str().map(str::to_owned))
            .collect();
        for tool in SHARED_TOOLS {
            assert!(names.iter().any(|n| n == tool), "{tool}");
        }
    }

    #[test]
    fn gives_each_files_problems_from_every_source() {
        let mut all = std::collections::BTreeMap::new();
        let problem = |m: &str| json!({ "message": m, "severity": "Error" });
        all.entry("file:///p/a.ts".to_owned())
            .or_insert_with(std::collections::BTreeMap::new)
            .insert("lint".to_owned(), vec![problem("unused")]);
        all.get_mut("file:///p/a.ts")
            .unwrap()
            .insert("lsp".to_owned(), vec![problem("type")]);
        all.entry("file:///p/b.ts".to_owned())
            .or_default()
            .insert("lint".to_owned(), vec![]);
        let every = diagnostics_of(&all, None);
        assert_eq!(
            every.as_array().unwrap().len(),
            1,
            "files without problems are left out"
        );
        assert_eq!(every[0]["diagnostics"].as_array().unwrap().len(), 2);
        assert_eq!(diagnostics_of(&all, Some("/p/a.ts"))[0]["uri"], "file:///p/a.ts");
        assert_eq!(diagnostics_of(&all, Some("file:///p/c.ts")), json!([]));
    }

    #[test]
    fn lists_the_tools_claude_uses() {
        let names: Vec<String> = tools()
            .iter()
            .filter_map(|t| t["name"].as_str().map(str::to_owned))
            .collect();
        assert!(names.contains(&"getCurrentSelection".to_owned()));
        assert!(names.contains(&"openFile".to_owned()));
        assert!(names.contains(&"openDiff".to_owned()));
        assert!(names.contains(&"close_tab".to_owned()));
    }
}
