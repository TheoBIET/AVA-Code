//! Language servers for the Code tab, as Zed runs them: the project's TypeScript, rust-analyzer, Pyright or gopls,
//! one per server and folder, over stdio. The UI is the LSP client (`@codemirror/lsp-client`); this side frames the
//! JSON-RPC messages and passes them along, `ava://lsp` for what a server says.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::agents::{find_program, program_path};
use crate::files::{inside, root};
use crate::lint::{nearest, node_bin};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

struct Server {
    stdin: Arc<Mutex<ChildStdin>>,
    child: Child,
}

#[derive(Default)]
pub struct Servers(Mutex<HashMap<String, Server>>);

impl Drop for Servers {
    fn drop(&mut self) {
        if let Ok(mut servers) = self.0.lock() {
            for server in servers.values_mut() {
                let _ = server.child.kill();
            }
        }
    }
}

/// The server a file talks to, or how to get one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Session {
    Ready {
        /// The running server: one per program and folder.
        id: String,
        name: String,
        root_uri: String,
        file_uri: String,
        language_id: String,
    },
    /// No server installed for this language: the command that installs one.
    Missing { name: String, install: String },
    /// A language without a server here.
    None,
}

struct Kind {
    name: &'static str,
    language: &'static str,
    install: &'static str,
}

fn kind(file: &Path) -> Option<Kind> {
    let ext = file.extension()?.to_string_lossy().to_lowercase();
    let (name, install) = match ext.as_str() {
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" => (
            "typescript-language-server",
            "npm install --global typescript-language-server typescript",
        ),
        "rs" => ("rust-analyzer", "rustup component add rust-analyzer"),
        "py" | "pyi" => ("pyright", "npm install --global pyright"),
        "go" => ("gopls", "go install golang.org/x/tools/gopls@latest"),
        _ => return None,
    };
    let language = match ext.as_str() {
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "typescriptreact",
        "jsx" => "javascriptreact",
        "js" | "mjs" | "cjs" => "javascript",
        "rs" => "rust",
        "py" | "pyi" => "python",
        _ => "go",
    };
    Some(Kind {
        name,
        language,
        install,
    })
}

/// The program and its arguments for the server, the project's own first.
fn program(kind: &Kind, root: &Path, file: &Path) -> Option<(PathBuf, Vec<&'static str>)> {
    let runs = |path: &PathBuf| {
        Command::new(path)
            .arg("--version")
            .env("PATH", program_path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    match kind.name {
        "typescript-language-server" => node_bin(root, file, "typescript-language-server")
            .map(|(bin, _)| bin)
            .or_else(|| find_program("typescript-language-server"))
            .map(|bin| (bin, vec!["--stdio"]))
            .or_else(|| find_program("vtsls").map(|bin| (bin, vec!["--stdio"]))),
        // rustup's proxy is there even without the component: it has to run.
        "rust-analyzer" => find_program("rust-analyzer").filter(runs).map(|bin| (bin, vec![])),
        "pyright" => ["basedpyright-langserver", "pyright-langserver"]
            .iter()
            .find_map(|name| {
                node_bin(root, file, name)
                    .map(|(bin, _)| bin)
                    .or_else(|| find_program(name))
            })
            .map(|bin| (bin, vec!["--stdio"])),
        _ => find_program("gopls").map(|bin| (bin, vec![])),
    }
}

/// The folder the server works in: the outermost Cargo.toml for Rust (the workspace), the project's otherwise.
fn workspace(kind: &Kind, root: &Path, file: &Path) -> PathBuf {
    if kind.name != "rust-analyzer" || root.join("Cargo.toml").exists() {
        return root.to_path_buf();
    }
    let mut found = None;
    let mut dir = file.parent();
    while let Some(d) = dir {
        if !d.starts_with(root) {
            break;
        }
        if d.join("Cargo.toml").exists() {
            found = Some(d.to_path_buf());
        }
        dir = d.parent();
    }
    found
        .or_else(|| nearest(root, file, "Cargo.toml"))
        .unwrap_or_else(|| root.to_path_buf())
}

pub(crate) fn uri(path: &Path) -> String {
    let text = path.to_string_lossy();
    let mut out = String::from("file://");
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// The server for the file, started if it is not running yet.
#[tauri::command]
pub async fn lsp_start(
    app: AppHandle,
    store: State<'_, Store>,
    servers: State<'_, Servers>,
    project_id: String,
    path: String,
) -> Result<Session> {
    let root = root(&store, &project_id)?;
    let file = inside(&root, &path)?;
    let Some(kind) = kind(&file) else {
        return Ok(Session::None);
    };
    let folder = workspace(&kind, &root, &file);
    // Looking for the program runs it (`--version`): not on the async runtime.
    let found = {
        let (root, file) = (root.clone(), file.clone());
        crate::github::blocking(move || Ok(self::kind(&file).and_then(|kind| program(&kind, &root, &file)))).await?
    };
    let Some((program, args)) = found else {
        return Ok(Session::Missing {
            name: kind.name.into(),
            install: kind.install.into(),
        });
    };
    let id = format!("{}:{}", kind.name, folder.display());
    let ready = Session::Ready {
        id: id.clone(),
        name: kind.name.into(),
        root_uri: uri(&folder),
        file_uri: uri(&file),
        language_id: kind.language.into(),
    };
    let mut running = servers.0.lock().map_err(|e| e.to_string())?;
    if let Some(server) = running.get_mut(&id) {
        if server.child.try_wait().ok().flatten().is_none() {
            return Ok(ready);
        }
        running.remove(&id);
    }
    let mut child = Command::new(&program)
        .args(&args)
        .current_dir(&folder)
        .env("PATH", program_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", kind.name))?;
    let stdin = child.stdin.take().ok_or("No input")?;
    let stdout = child.stdout.take().ok_or("No output")?;
    let server = id.clone();
    std::thread::spawn(move || forward(&app, &server, stdout));
    running.insert(
        id,
        Server {
            stdin: Arc::new(Mutex::new(stdin)),
            child,
        },
    );
    Ok(ready)
}

#[derive(Serialize, Clone)]
struct Message<'a> {
    id: &'a str,
    /// The JSON-RPC message, as the server wrote it; None when the server stopped.
    message: Option<String>,
}

/// Reads the server's `Content-Length` framed messages and emits each one.
fn forward(app: &AppHandle, id: &str, stdout: impl Read) {
    let mut reader = BufReader::new(stdout);
    while let Some(message) = read_message(&mut reader) {
        let _ = app.emit(
            "ava://lsp",
            Message {
                id,
                message: Some(message),
            },
        );
    }
    let _ = app.emit("ava://lsp", Message { id, message: None });
}

fn read_message(reader: &mut impl BufRead) -> Option<String> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse::<usize>().ok();
        }
    }
    let mut body = vec![0; length?];
    reader.read_exact(&mut body).ok()?;
    String::from_utf8(body).ok()
}

/// Stops a server nobody uses: rust-analyzer or tsserver hold hundreds of MB while they run.
#[tauri::command]
pub fn lsp_stop(servers: State<'_, Servers>, id: String) -> Result<()> {
    let stopped = servers.0.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(mut server) = stopped {
        let _ = server.child.kill();
        // Reaped off the command's thread, so the process does not stay a zombie.
        std::thread::spawn(move || {
            let _ = server.child.wait();
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn lsp_send(servers: State<'_, Servers>, id: String, message: String) -> Result<()> {
    let stdin = {
        let running = servers.0.lock().map_err(|e| e.to_string())?;
        running
            .get(&id)
            .map(|s| s.stdin.clone())
            .ok_or("The language server stopped.")?
    };
    crate::github::blocking(move || {
        let mut stdin = stdin.lock().map_err(|e| e.to_string())?;
        write!(stdin, "Content-Length: {}\r\n\r\n{message}", message.len())
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("The language server stopped: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_framed_messages() {
        let text = "Content-Length: 2\r\n\r\n{}Content-Type: x\r\ncontent-length: 7\r\n\r\n{\"a\":1}";
        let mut reader = BufReader::new(text.as_bytes());
        assert_eq!(read_message(&mut reader).as_deref(), Some("{}"));
        assert_eq!(read_message(&mut reader).as_deref(), Some("{\"a\":1}"));
        assert_eq!(read_message(&mut reader), None);
    }

    #[test]
    fn writes_file_uris() {
        assert_eq!(uri(Path::new("/Users/a/My App/x.ts")), "file:///Users/a/My%20App/x.ts");
    }

    #[test]
    fn picks_the_language() {
        assert_eq!(kind(Path::new("a/b.tsx")).map(|k| k.language), Some("typescriptreact"));
        assert_eq!(kind(Path::new("a/b.rs")).map(|k| k.name), Some("rust-analyzer"));
        assert!(kind(Path::new("a/b.md")).is_none());
    }
}
