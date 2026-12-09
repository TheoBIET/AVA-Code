//! AVA Code as Claude Code's IDE, the way its VS Code extension is: a WebSocket MCP server on 127.0.0.1, announced by a
//! lock file in `~/.claude/ide/`, so `claude` run in AVA's terminals sees the open file and the selected lines, and can
//! open files in AVA. The protocol is the one claudecode.nvim documents. No diff tool: Claude then asks in its terminal.

use std::io::ErrorKind;
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};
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
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (server, app) = (server.clone(), app.clone());
                std::thread::spawn(move || server.serve(stream, &app));
            }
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
    pub fn env(&self) -> [(&'static str, String); 2] {
        [
            ("CLAUDE_CODE_SSE_PORT", self.port.to_string()),
            ("ENABLE_IDE_INTEGRATION", "true".to_owned()),
        ]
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
            shared.clients.push(sender);
        }
        self.run(&mut socket, &outgoing, app);
    }

    fn run(&self, socket: &mut WebSocket<TcpStream>, outgoing: &Receiver<String>, app: &AppHandle) {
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
                    if let Some(reply) = self.answer(&request, app)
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
    fn answer(&self, request: &Value, app: &AppHandle) -> Option<Value> {
        let id = request.get("id")?.clone();
        let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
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

    fn call(&self, name: &str, args: &Value, app: &AppHandle) -> String {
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
            "getDiagnostics" => "[]".to_owned(),
            "checkDocumentDirty" => {
                let path = args.get("filePath").and_then(Value::as_str).unwrap_or_default();
                json!({ "success": true, "filePath": path, "isDirty": false, "isUntitled": false }).to_string()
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

    fn broadcast(shared: &mut Shared, message: &Value) {
        let text = message.to_string();
        shared.clients.retain(|client| client.send(text.clone()).is_ok());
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
    fn lists_the_tools_claude_uses() {
        let names: Vec<String> = tools()
            .iter()
            .filter_map(|t| t["name"].as_str().map(str::to_owned))
            .collect();
        assert!(names.contains(&"getCurrentSelection".to_owned()));
        assert!(names.contains(&"openFile".to_owned()));
        assert!(!names.contains(&"openDiff".to_owned()));
    }
}
