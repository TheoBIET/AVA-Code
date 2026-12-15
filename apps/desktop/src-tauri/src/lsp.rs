//! Language servers for the Code tab, as Zed runs them: one per server and folder, over stdio (which server serves a
//! language, and installing a missing one, live in `lsp_servers.rs`). The UI is the LSP client
//! (`@codemirror/lsp-client`); this side frames the JSON-RPC messages and passes them along, `ava://lsp` for what a
//! server says. Edits a server makes to files no editor holds are applied here (`lsp_apply_edit`).

use crate::wsl::Command;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::agents::{find_program, program_path};
use crate::files::{inside, root};
use crate::lint::nearest;
use crate::logging::LogErr;
use crate::lsp_servers::{
    Plan, Tools, by_key, initialization_options, install, language, locate, plan, runs, servers_dir,
    settings as settings_of,
};
use crate::store::Store;
use crate::user_settings::SettingsPath;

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
    #[serde(rename_all = "camelCase")]
    Ready {
        /// The running server: one per program and folder.
        id: String,
        name: String,
        root_uri: String,
        file_uri: String,
        language_id: String,
        /// Its key in settings.json (`languageServers.<language>`).
        language: String,
        initialization_options: Value,
        /// What the server reads through `workspace/configuration`.
        settings: Value,
    },
    /// No server for this language here: how AVA would install one, or why it cannot.
    Missing {
        name: String,
        language: String,
        label: String,
        plan: Plan,
    },
    /// Turned off in settings.json.
    Off { name: String, label: String },
    /// A language without a server.
    None,
}

/// The folder the server works in: the outermost Cargo.toml for Rust (the workspace), the project's otherwise.
fn workspace(name: &str, root: &Path, file: &Path) -> PathBuf {
    if name != "rust-analyzer" || root.join("Cargo.toml").exists() {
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

/// Whether settings.json turned the language's server off (`"languageServers.yaml": false`).
fn turned_off(settings: &SettingsPath, key: &str) -> bool {
    crate::user_settings::value(&settings.0, &format!("languageServers.{key}")) == Some(Value::Bool(false))
}

/// The server for the file, started if it is not running yet.
#[tauri::command]
pub async fn lsp_start(
    app: AppHandle,
    store: State<'_, Store>,
    servers: State<'_, Servers>,
    settings: State<'_, SettingsPath>,
    project_id: String,
    path: String,
) -> Result<Session> {
    let root = root(&store, &project_id)?;
    let file = inside(&root, &path)?;
    let Some(lang) = language(&file) else {
        return Ok(Session::None);
    };
    if turned_off(&settings, lang.key) {
        return Ok(Session::Off {
            name: lang.spec.name.into(),
            label: lang.label.into(),
        });
    }
    let folder = workspace(lang.spec.name, &root, &file);
    let data = store.dir();
    // Looking for the program runs it (`--version`), JSON's schemas may be fetched: not on the async runtime.
    let found = {
        let (root, file, data) = (root.clone(), file.clone(), data.clone());
        crate::github::blocking(move || {
            let spec = language(&file).ok_or("No language")?.spec;
            Ok(
                match locate(spec, &root, &file, &servers_dir(&data), &find_program, &runs) {
                    Some(program) => Ok((program, settings_of(spec, &data))),
                    None => Err(plan(spec, &Tools::find())),
                },
            )
        })
        .await?
    };
    let (program, server_settings) = match found {
        Ok(found) => found,
        Err(plan) => {
            return Ok(Session::Missing {
                name: lang.spec.name.into(),
                language: lang.key.into(),
                label: lang.label.into(),
                plan,
            });
        }
    };
    let id = format!("{}:{}", lang.spec.name, folder.display());
    let ready = Session::Ready {
        id: id.clone(),
        name: lang.spec.name.into(),
        root_uri: uri(&folder),
        file_uri: uri(&file),
        language_id: lang.language_id.into(),
        language: lang.key.into(),
        initialization_options: initialization_options(lang.spec),
        settings: server_settings,
    };
    let mut running = servers.0.lock().map_err(|e| e.to_string())?;
    if let Some(server) = running.get_mut(&id) {
        if server.child.try_wait().ok().flatten().is_none() {
            return Ok(ready);
        }
        running.remove(&id);
    }
    let mut child = Command::new(&program)
        .args(lang.spec.args)
        .current_dir(&folder)
        .env("PATH", program_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", lang.spec.name))?;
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

/// Where an install is: running (with what it does), done, or failed (with why).
#[derive(Serialize, Clone)]
struct InstallProgress<'a> {
    language: &'a str,
    state: &'a str,
    message: String,
}

/// Languages whose server is being installed: one install at a time each.
static INSTALLING: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Installs the language's server into AVA's `servers/` folder; `ava://lsp-install` follows it.
#[tauri::command]
pub async fn lsp_install(app: AppHandle, store: State<'_, Store>, language: String) -> Result<()> {
    let lang = by_key(&language).ok_or("AVA has no language server for this language.")?;
    {
        let mut busy = INSTALLING.lock().map_err(|e| e.to_string())?;
        if busy.contains(&language) {
            return Err(format!("{} is being installed already.", lang.spec.name));
        }
        busy.push(language.clone());
    }
    let dir = servers_dir(&store.dir());
    let result = crate::github::blocking({
        let (app, language) = (app.clone(), language.clone());
        move || {
            let step = |message: &str| {
                let _ = app.emit(
                    "ava://lsp-install",
                    InstallProgress {
                        language: &language,
                        state: "running",
                        message: message.to_owned(),
                    },
                );
            };
            install(lang.spec, &dir, &Tools::find(), &step)
        }
    })
    .await;
    if let Ok(mut busy) = INSTALLING.lock() {
        busy.retain(|l| *l != language);
    }
    result.clone().log_err(format_args!("installing {}", lang.spec.name));
    let _ = app.emit(
        "ava://lsp-install",
        InstallProgress {
            language: &language,
            state: if result.is_ok() { "done" } else { "failed" },
            message: match &result {
                Ok(()) => format!("{} is installed.", lang.spec.name),
                Err(e) => e.clone(),
            },
        },
    );
    result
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

pub(crate) fn read_message(reader: &mut impl BufRead) -> Option<String> {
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
}
