//! GitHub Copilot through its official language server, `@github/copilot-language-server` (MIT, documented for any
//! editor to integrate, as Zed does): ghost-text completions over LSP (`textDocument/inlineCompletion`), Ctrl+K edits
//! over its ACP mode (`--acp`). AVA stores no token and never sees one: the server keeps the sign-in where every
//! editor's Copilot keeps it (`~/.config/github-copilot`), and the quotas are the account's own.

use crate::wsl::Command;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::agents::{find_program, program_path};
use crate::logging::LogErr;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const PACKAGE: &str = "@github/copilot-language-server";
/// The server starts in a few seconds; a sign-in waits for the person in their browser.
const START: Duration = Duration::from_secs(60);
const SIGN_IN: Duration = Duration::from_secs(15 * 60);
const EDIT: Duration = Duration::from_secs(180);

// ---- JSON-RPC over stdio: Content-Length frames (LSP) or one message a line (ACP) -------------------------------

#[derive(Clone, Copy, PartialEq)]
enum Framing {
    Headers,
    Lines,
}

type Reply = Sender<Result<Value>>;
type Listener = Box<dyn Fn(&str, &Value) + Send + Sync>;

struct Rpc {
    stdin: Arc<Mutex<ChildStdin>>,
    child: Mutex<Child>,
    framing: Framing,
    next: AtomicU64,
    pending: Arc<Mutex<HashMap<u64, Reply>>>,
}

fn write_message(stdin: &Mutex<ChildStdin>, framing: Framing, message: &Value) -> Result<()> {
    let text = message.to_string();
    let mut stdin = stdin.lock().map_err(|e| e.to_string())?;
    match framing {
        Framing::Headers => write!(stdin, "Content-Length: {}\r\n\r\n{text}", text.len()),
        Framing::Lines => writeln!(stdin, "{text}"),
    }
    .and_then(|()| stdin.flush())
    .map_err(|_| "GitHub Copilot stopped.".to_owned())
}

fn read_message(reader: &mut impl BufRead, framing: Framing) -> Option<String> {
    if framing == Framing::Lines {
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).ok()? == 0 {
                return None;
            }
            if !line.trim().is_empty() {
                return Some(line);
            }
        }
    }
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

impl Rpc {
    /// Starts the server; `listen` hears its notifications. Its requests get an answer from `answer`.
    fn start(
        program: &Path,
        args: &[&str],
        cwd: &Path,
        framing: Framing,
        listen: Listener,
        answer: fn(&str, &Value) -> Value,
    ) -> Result<Self> {
        let mut child = Command::new(program)
            .args(args)
            .current_dir(cwd)
            .env("PATH", program_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            // Its ACP mode hangs when its error output goes nowhere: read, and dropped.
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("GitHub Copilot did not start: {e}"))?;
        if let Some(mut stderr) = child.stderr.take() {
            std::thread::spawn(move || std::io::copy(&mut stderr, &mut std::io::sink()));
        }
        let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("No input")?));
        let stdout = child.stdout.take().ok_or("No output")?;
        let pending: Arc<Mutex<HashMap<u64, Reply>>> = Arc::default();
        let (writer, waiting) = (stdin.clone(), pending.clone());
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Some(text) = read_message(&mut reader, framing) {
                let Ok(message) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                let method = message["method"].as_str();
                match (message.get("id"), method) {
                    // The server asks something of the client.
                    (Some(id), Some(method)) => {
                        let reply = json!({ "jsonrpc": "2.0", "id": id, "result": answer(method, &message["params"]) });
                        let _ = write_message(&writer, framing, &reply);
                    }
                    (Some(id), None) => {
                        let Some(id) = id.as_u64() else { continue };
                        let sender = waiting.lock().ok().and_then(|mut p| p.remove(&id));
                        if let Some(sender) = sender {
                            let _ = sender.send(match message.get("error") {
                                Some(error) => Err(error["message"].as_str().unwrap_or("Copilot failed.").to_owned()),
                                None => Ok(message["result"].clone()),
                            });
                        }
                    }
                    (None, Some(method)) => listen(method, &message["params"]),
                    _ => {}
                }
            }
            // Stopped: every request still waiting fails now rather than at its timeout.
            if let Ok(mut waiting) = waiting.lock() {
                for (_, sender) in waiting.drain() {
                    let _ = sender.send(Err("GitHub Copilot stopped.".into()));
                }
            }
        });
        Ok(Self {
            stdin,
            child: Mutex::new(child),
            framing,
            next: AtomicU64::new(1),
            pending,
        })
    }

    fn alive(&self) -> bool {
        self.child
            .lock()
            .map(|mut c| c.try_wait().ok().flatten().is_none())
            .unwrap_or(false)
    }

    fn notify(&self, method: &str, params: Value) -> Result<()> {
        write_message(
            &self.stdin,
            self.framing,
            &json!({ "jsonrpc": "2.0", "method": method, "params": params }),
        )
    }

    /// Sends a request and waits for its answer, blocking: call it off the async runtime. Past `timeout`, the request
    /// is cancelled on the server too.
    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().map_err(|e| e.to_string())?.insert(id, sender);
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        if let Err(e) = write_message(&self.stdin, self.framing, &message) {
            self.forget(id);
            return Err(e);
        }
        receiver.recv_timeout(timeout).unwrap_or_else(|_| {
            self.forget(id);
            if self.framing == Framing::Headers {
                let _ = self.notify("$/cancelRequest", json!({ "id": id }));
            }
            Err("GitHub Copilot took too long.".into())
        })
    }

    fn forget(&self, id: u64) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
    }
}

impl Drop for Rpc {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

// ---- The server program ------------------------------------------------------------------------------------------

/// Where AVA installs the server: its own folder in the app data, not a global npm package.
fn install_dir(store: &Store) -> PathBuf {
    store.dir().join("copilot")
}

/// The server and its arguments before `--stdio` or `--acp`: one on the PATH, else the native build AVA installed,
/// else its Node script.
fn program(store: &Store) -> Option<(PathBuf, Vec<String>)> {
    if let Some(bin) = find_program("copilot-language-server") {
        return Some((bin, vec![]));
    }
    let modules = install_dir(store).join("node_modules/@github");
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let native = modules.join(format!("copilot-language-server-darwin-{arch}/copilot-language-server"));
    if native.is_file() {
        return Some((native, vec![]));
    }
    let script = modules.join("copilot-language-server/dist/language-server.js");
    let node = find_program("node")?;
    script
        .is_file()
        .then(|| (node, vec![script.to_string_lossy().into_owned()]))
}

fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// The language id Copilot expects for a file, from its extension.
fn language_id(path: &str) -> String {
    let ext = Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "typescriptreact",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "javascriptreact",
        "rs" => "rust",
        "py" | "pyi" => "python",
        "go" => "go",
        "md" | "mdx" => "markdown",
        "sh" | "bash" | "zsh" => "shellscript",
        "yml" | "yaml" => "yaml",
        "rb" => "ruby",
        "kt" | "kts" => "kotlin",
        "cs" => "csharp",
        "cpp" | "cc" | "cxx" | "hpp" | "hh" => "cpp",
        "h" | "c" => "c",
        "" => "plaintext",
        other => other,
    }
    .to_owned()
}

/// What `textDocument/didChange` sends from `old` to `new`: the changed middle, as an LSP range (UTF-16) of `old`.
fn change(old: &str, new: &str) -> Value {
    let mut start = old.bytes().zip(new.bytes()).take_while(|(a, b)| a == b).count();
    while !old.is_char_boundary(start) || !new.is_char_boundary(start) {
        start -= 1;
    }
    let mut common = old[start..]
        .bytes()
        .rev()
        .zip(new[start..].bytes().rev())
        .take_while(|(a, b)| a == b)
        .count();
    while !old.is_char_boundary(old.len() - common) || !new.is_char_boundary(new.len() - common) {
        common -= 1;
    }
    let position = |offset: usize| {
        let before = &old[..offset];
        let line = before.matches('\n').count();
        let line_start = before.rfind('\n').map_or(0, |i| i + 1);
        json!({ "line": line, "character": before[line_start..].encode_utf16().count() })
    };
    json!({
        "range": { "start": position(start), "end": position(old.len() - common) },
        "text": &new[start..new.len() - common],
    })
}

// ---- State --------------------------------------------------------------------------------------------------------

#[derive(Default)]
struct Documents {
    /// Open documents: their version and text, as the server has them.
    open: HashMap<String, (i64, String)>,
    folders: HashSet<String>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// `OK`, `NotSignedIn`, `NotAuthorized` (no Copilot on the account)… as the server says it.
    pub status: String,
    pub user: Option<String>,
}

/// Ctrl+K edits in progress over ACP: what each session writes goes to its sender.
type Sessions = Arc<Mutex<HashMap<String, Sender<String>>>>;

#[derive(Default)]
pub struct Copilot {
    lsp: Arc<Mutex<Option<Arc<Rpc>>>>,
    acp: Arc<Mutex<Option<Arc<Rpc>>>>,
    /// When a server was last asked something, in seconds since the epoch: one idle for `IDLE` stops.
    used: Arc<std::sync::atomic::AtomicU64>,
    /// The thread that stops the idle servers, started with the first one.
    reaper: std::sync::OnceLock<()>,
    documents: Mutex<Documents>,
    account: Arc<Mutex<Option<Account>>>,
    sessions: Sessions,
    /// Held while a server starts, so two callers never start two.
    starting: Mutex<()>,
}

/// The server's requests to the client: nothing to show, no configuration, permissions refused.
fn answer(method: &str, _params: &Value) -> Value {
    match method {
        // ACP: Ctrl+K only wants the answer, never a tool run or a file written.
        "session/request_permission" => json!({ "outcome": { "outcome": "cancelled" } }),
        "workspace/configuration" => json!([]),
        _ => Value::Null,
    }
}

/// A Copilot server unused for this long stops (its Node process holds 150 to 300 MB); the next request starts it again.
const IDLE: Duration = Duration::from_secs(15 * 60);

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Copilot {
    /// Notes the servers were used, and starts the thread that stops them once they are idle.
    fn touch(&self) {
        self.used.store(now_secs(), std::sync::atomic::Ordering::Relaxed);
        self.reaper.get_or_init(|| {
            let (lsp, acp, used) = (self.lsp.clone(), self.acp.clone(), self.used.clone());
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(60));
                    let last = used.load(std::sync::atomic::Ordering::Relaxed);
                    if now_secs().saturating_sub(last) < IDLE.as_secs() {
                        continue;
                    }
                    for server in [&lsp, &acp] {
                        // Dropped outside the lock: the Rpc's drop ends the process.
                        let gone = server.lock().ok().and_then(|mut s| s.take());
                        drop(gone);
                    }
                }
            });
        });
    }

    /// The running language server, started (and initialized) when it is not.
    fn lsp(&self, store: &Store) -> Result<Arc<Rpc>> {
        self.touch();
        let _one = self.starting.lock().map_err(|e| e.to_string())?;
        if let Some(rpc) = self.lsp.lock().map_err(|e| e.to_string())?.clone()
            && rpc.alive()
        {
            return Ok(rpc);
        }
        let (program, mut args) = program(store).ok_or("Install the GitHub Copilot language server first.")?;
        args.push("--stdio".into());
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let account = self.account.clone();
        let listen: Listener = Box::new(move |method, params| {
            // Sign-in changes arrive as status notifications.
            if method == "didChangeStatus/v2"
                && let Some(statuses) = params["statuses"].as_array()
            {
                for status in statuses.iter().filter(|s| s["category"] == "auth") {
                    if let Ok(mut account) = account.lock() {
                        *account = Some(Account {
                            status: status["result"]["status"].as_str().unwrap_or("NotSignedIn").to_owned(),
                            user: status["result"]["user"].as_str().map(str::to_owned),
                        });
                    }
                }
            }
        });
        let rpc = Rpc::start(
            &program,
            &args,
            &crate::agents::home(),
            Framing::Headers,
            listen,
            answer,
        )?;
        rpc.request(
            "initialize",
            json!({
                "processId": std::process::id(),
                "workspaceFolders": [],
                "capabilities": { "workspace": { "workspaceFolders": true } },
                "initializationOptions": {
                    "editorInfo": { "name": "AVA Code", "version": version() },
                    "editorPluginInfo": { "name": "AVA Code Copilot", "version": version() },
                },
            }),
            START,
        )?;
        rpc.notify("initialized", json!({}))?;
        rpc.notify("workspace/didChangeConfiguration", json!({ "settings": {} }))?;
        let rpc = Arc::new(rpc);
        *self.lsp.lock().map_err(|e| e.to_string())? = Some(rpc.clone());
        *self.documents.lock().map_err(|e| e.to_string())? = Documents::default();
        Ok(rpc)
    }

    /// The ACP server for Ctrl+K, started (and initialized) when it is not.
    fn acp(&self, store: &Store) -> Result<Arc<Rpc>> {
        self.touch();
        let _one = self.starting.lock().map_err(|e| e.to_string())?;
        if let Some(rpc) = self.acp.lock().map_err(|e| e.to_string())?.clone()
            && rpc.alive()
        {
            return Ok(rpc);
        }
        let (program, mut args) = program(store).ok_or("Install the GitHub Copilot language server first.")?;
        args.push("--acp".into());
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let sessions = self.sessions.clone();
        let listen: Listener = Box::new(move |method, params| {
            let update = &params["update"];
            if method != "session/update" || update["sessionUpdate"] != "agent_message_chunk" {
                return;
            }
            let (Some(session), Some(text)) = (params["sessionId"].as_str(), update["content"]["text"].as_str()) else {
                return;
            };
            if let Some(sender) = sessions.lock().ok().and_then(|s| s.get(session).cloned()) {
                let _ = sender.send(text.to_owned());
            }
        });
        let rpc = Rpc::start(&program, &args, &scratch()?, Framing::Lines, listen, answer)?;
        rpc.request(
            "initialize",
            json!({
                "protocolVersion": 1,
                "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false },
            }),
            START,
        )?;
        let rpc = Arc::new(rpc);
        *self.acp.lock().map_err(|e| e.to_string())? = Some(rpc.clone());
        Ok(rpc)
    }

    fn stop(&self) {
        for server in [&self.lsp, &self.acp] {
            if let Ok(mut server) = server.lock() {
                server.take();
            }
        }
    }

    fn account(&self, rpc: &Rpc) -> Result<Account> {
        let status = rpc.request("checkStatus", json!({}), START)?;
        let account = Account {
            status: status["status"].as_str().unwrap_or("NotSignedIn").to_owned(),
            user: status["user"].as_str().map(str::to_owned),
        };
        *self.account.lock().map_err(|e| e.to_string())? = Some(account.clone());
        Ok(account)
    }

    /// Tells the server about the project's folder (better suggestions) and the file's text, as it is now.
    fn sync(&self, rpc: &Rpc, folder: &Path, uri: &str, path: &str, text: &str) -> Result<i64> {
        let mut documents = self.documents.lock().map_err(|e| e.to_string())?;
        let folder_uri = crate::lsp::uri(folder);
        if documents.folders.insert(folder_uri.clone()) {
            let name = folder
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            rpc.notify(
                "workspace/didChangeWorkspaceFolders",
                json!({ "event": { "added": [{ "uri": folder_uri, "name": name }], "removed": [] } }),
            )?;
        }
        match documents.open.get_mut(uri) {
            Some((version, old)) => {
                if old != text {
                    *version += 1;
                    rpc.notify(
                        "textDocument/didChange",
                        json!({
                            "textDocument": { "uri": uri, "version": *version },
                            "contentChanges": [change(old, text)],
                        }),
                    )?;
                    text.clone_into(old);
                }
                Ok(*version)
            }
            None => {
                rpc.notify(
                    "textDocument/didOpen",
                    json!({ "textDocument": { "uri": uri, "languageId": language_id(path), "version": 1, "text": text } }),
                )?;
                documents.open.insert(uri.to_owned(), (1, text.to_owned()));
                Ok(1)
            }
        }
    }

    /// The edit Copilot's agent writes for `prompt`, streamed to `chunk` as it comes. Blocking.
    pub fn edit(&self, store: &Store, prompt: &str, chunk: &dyn Fn(&str)) -> Result<String> {
        let rpc = self.acp(store)?;
        let session = rpc
            .request("session/new", json!({ "cwd": scratch()?, "mcpServers": [] }), START)
            .map_err(signed_out)?;
        let id = session["sessionId"]
            .as_str()
            .ok_or("Copilot opened no session.")?
            .to_owned();
        let (sender, receiver) = mpsc::channel();
        self.sessions
            .lock()
            .map_err(|e| e.to_string())?
            .insert(id.clone(), sender);
        // The prompt is answered on another thread; the chunks are passed on here as they come.
        let (done, finished) = mpsc::channel();
        let (asker, session_id, text) = (rpc.clone(), id.clone(), prompt.to_owned());
        std::thread::spawn(move || {
            let result = asker.request(
                "session/prompt",
                json!({ "sessionId": session_id, "prompt": [{ "type": "text", "text": text }] }),
                EDIT,
            );
            let _ = done.send(result);
        });
        let mut written = String::new();
        let result = loop {
            while let Ok(text) = receiver.try_recv() {
                written.push_str(&text);
                chunk(&text);
            }
            match finished.recv_timeout(Duration::from_millis(40)) {
                Ok(result) => break result,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break Err("GitHub Copilot stopped.".into()),
            }
        };
        // Chunks that came in with the answer.
        while let Ok(text) = receiver.try_recv() {
            written.push_str(&text);
            chunk(&text);
        }
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(&id);
        }
        let answer = result.map_err(signed_out)?;
        match answer["stopReason"].as_str() {
            Some("refusal") => Err("GitHub Copilot declined this edit.".into()),
            Some("max_tokens") => Err("GitHub Copilot's answer was cut short.".into()),
            _ => Ok(written),
        }
    }
}

/// An empty folder for the agent to work from: Ctrl+K sends the code in the prompt, the agent needs no files.
fn scratch() -> Result<PathBuf> {
    let dir = std::env::temp_dir().join("ava-copilot");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// The server's sign-in errors, said as what to do.
fn signed_out(error: String) -> String {
    let lower = error.to_lowercase();
    if lower.contains("auth") || lower.contains("sign") || lower.contains("not logged") {
        "Sign in to GitHub Copilot in Settings → AI.".into()
    } else if lower.contains("quota") || lower.contains("limit") {
        format!("GitHub Copilot: {error}")
    } else {
        error
    }
}

// ---- Commands -----------------------------------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    pub account: Option<Account>,
    pub error: Option<String>,
}

pub fn installed(store: &Store) -> bool {
    program(store).is_some()
}

/// Starts the language server ahead of the first suggestion.
pub fn warm_up(store: &Store, copilot: &Copilot) {
    copilot.lsp(store).log_err("could not start GitHub Copilot");
}

/// Installed or not, and the account the server is signed in with (starting the server when needed).
pub fn status(store: &Store, copilot: &Copilot) -> Status {
    if program(store).is_none() {
        return Status {
            installed: false,
            account: None,
            error: None,
        };
    }
    match copilot.lsp(store).and_then(|rpc| copilot.account(&rpc)) {
        Ok(account) => Status {
            installed: true,
            account: Some(account),
            error: None,
        },
        Err(error) => Status {
            installed: true,
            account: None,
            error: Some(error),
        },
    }
}

/// Installs the server in AVA's data folder, with npm.
#[tauri::command]
pub async fn copilot_install(store: State<'_, Store>, copilot: State<'_, Copilot>) -> Result<()> {
    // A server already running keeps the old version until it restarts.
    copilot.stop();
    let dir = install_dir(&store);
    crate::github::blocking(move || {
        let npm = find_program("npm").ok_or("Install Node.js first: npm installs the Copilot language server.")?;
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let output = Command::new(npm)
            .args(["install", "--no-audit", "--no-fund", "--prefix"])
            .arg(&dir)
            .arg(format!("{PACKAGE}@latest"))
            .env("PATH", program_path())
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            let error = String::from_utf8_lossy(&output.stderr);
            Err(error
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("npm failed")
                .to_owned())
        }
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_uri: String,
    /// What finishes the sign-in once the code is entered: passed back to `copilot_finish_sign_in`.
    pub command: Value,
}

/// Starts GitHub's device sign-in: the code to enter on github.com/login/device. None when already signed in.
pub fn sign_in(store: &Store, copilot: &Copilot) -> Result<Option<DeviceCode>> {
    let rpc = copilot.lsp(store)?;
    let reply = rpc.request("signIn", json!({}), START)?;
    if reply["status"] == "AlreadySignedIn" || reply["status"] == "OK" {
        return Ok(None);
    }
    Ok(Some(DeviceCode {
        user_code: reply["userCode"].as_str().unwrap_or_default().to_owned(),
        verification_uri: reply["verificationUri"]
            .as_str()
            .unwrap_or("https://github.com/login/device")
            .to_owned(),
        command: reply["command"].clone(),
    }))
}

/// Opens GitHub for the device code and waits until the person has entered it.
#[tauri::command]
pub async fn copilot_finish_sign_in(app: AppHandle, command: Value) -> Result<Account> {
    crate::github::blocking(move || {
        let (store, copilot) = (app.state::<Store>(), app.state::<Copilot>());
        let rpc = copilot.lsp(&store)?;
        let name = command["command"].as_str().unwrap_or("github.copilot.finishDeviceFlow");
        let arguments = command.get("arguments").cloned().unwrap_or_else(|| json!([]));
        rpc.request(
            "workspace/executeCommand",
            json!({ "command": name, "arguments": arguments }),
            SIGN_IN,
        )?;
        copilot.account(&rpc)
    })
    .await
}

pub fn sign_out(store: &Store, copilot: &Copilot) -> Result<()> {
    let rpc = copilot.lsp(store)?;
    rpc.request("signOut", json!({}), START)?;
    *copilot.account.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

/// Ghost-text suggestions at the cursor (`line`, `character`, UTF-16) of the file with `text`: each one Copilot's
/// `{ insertText, range, command }`, the range in LSP positions.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn copilot_complete(
    app: AppHandle,
    store: State<'_, Store>,
    copilot: State<'_, Copilot>,
    project_id: String,
    path: String,
    text: String,
    line: u32,
    character: u32,
    tab_size: u32,
    insert_spaces: bool,
    invoked: bool,
    timeout_ms: Option<u64>,
) -> Result<Vec<Value>> {
    let folder = crate::files::root(&store, &project_id)?;
    let file = crate::files::inside(&folder, &path)?;
    let uri = crate::lsp::uri(&file);
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(5_000).clamp(500, 30_000));
    let rpc = {
        // Starting takes seconds: never while the person types, the first request starts it and gets nothing.
        let running = copilot.lsp.lock().map_err(|e| e.to_string())?.clone();
        match running.filter(|r| r.alive()) {
            Some(rpc) => rpc,
            None => {
                std::thread::spawn(move || {
                    app.state::<Copilot>()
                        .lsp(&app.state::<Store>())
                        .log_err("could not start GitHub Copilot");
                });
                return Ok(vec![]);
            }
        }
    };
    let version = copilot.sync(&rpc, &folder, &uri, &path, &text)?;
    crate::github::blocking(move || {
        let reply = rpc.request(
            "textDocument/inlineCompletion",
            json!({
                "textDocument": { "uri": uri, "version": version },
                "position": { "line": line, "character": character },
                "context": { "triggerKind": if invoked { 1 } else { 2 } },
                "formattingOptions": { "tabSize": tab_size, "insertSpaces": insert_spaces },
            }),
            timeout,
        );
        match reply {
            Ok(reply) => Ok(reply["items"].as_array().cloned().unwrap_or_default()),
            // A newer request replaced it: no suggestion, no error.
            Err(e) if e.to_lowercase().contains("cancel") => Ok(vec![]),
            Err(e) => Err(e),
        }
    })
    .await
}

/// A suggestion was shown (`accepted` false) or taken: Copilot counts them, as its own editors report them.
#[tauri::command]
pub fn copilot_feedback(copilot: State<'_, Copilot>, item: Value, accepted: bool) -> Result<()> {
    let Some(rpc) = copilot.lsp.lock().map_err(|e| e.to_string())?.clone() else {
        return Ok(());
    };
    if !accepted {
        return rpc.notify("textDocument/didShowCompletion", json!({ "item": item }));
    }
    let command = &item["command"];
    let Some(name) = command["command"].as_str() else {
        return Ok(());
    };
    let arguments = command.get("arguments").cloned().unwrap_or_else(|| json!([]));
    // The answer does not matter: sent without waiting for it.
    let id = rpc.next.fetch_add(1, Ordering::Relaxed);
    write_message(
        &rpc.stdin,
        rpc.framing,
        &json!({ "jsonrpc": "2.0", "id": id, "method": "workspace/executeCommand",
                 "params": { "command": name, "arguments": arguments } }),
    )
}

/// Ctrl+K through Copilot's agent: what it writes, streamed to `on_chunk`.
pub async fn edit(app: AppHandle, prompt: String, on_chunk: Channel<String>) -> Result<String> {
    crate::github::blocking(move || {
        app.state::<Copilot>().edit(&app.state::<Store>(), &prompt, &|text| {
            let _ = on_chunk.send(text.to_owned());
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sends_only_the_changed_middle() {
        let change = change("let a = 1;\nlet b = 2;\n", "let a = 1;\nlet bc = 2;\n");
        assert_eq!(change["range"]["start"], json!({ "line": 1, "character": 5 }));
        assert_eq!(change["range"]["end"], json!({ "line": 1, "character": 5 }));
        assert_eq!(change["text"], "c");
    }

    #[test]
    fn counts_characters_in_utf16() {
        let change = change("é😀x", "é😀yx");
        assert_eq!(change["range"]["start"], json!({ "line": 0, "character": 3 }));
        assert_eq!(change["text"], "y");
    }

    #[test]
    fn replaces_everything_when_nothing_is_shared() {
        let change = change("ab\ncd", "");
        assert_eq!(change["range"]["start"], json!({ "line": 0, "character": 0 }));
        assert_eq!(change["range"]["end"], json!({ "line": 1, "character": 2 }));
        assert_eq!(change["text"], "");
    }

    #[test]
    fn reads_both_framings() {
        let mut headers = BufReader::new("Content-Length: 2\r\n\r\n{}".as_bytes());
        assert_eq!(read_message(&mut headers, Framing::Headers).as_deref(), Some("{}"));
        let mut lines = BufReader::new("\n{\"a\":1}\n".as_bytes());
        assert_eq!(read_message(&mut lines, Framing::Lines).as_deref(), Some("{\"a\":1}\n"));
    }

    /// Against the real server: `COPILOT_LS=/path/to/copilot-language-server cargo test -- --ignored real_server`.
    #[test]
    #[ignore = "needs the Copilot language server and a signed-in account"]
    fn real_server() {
        let program = PathBuf::from(std::env::var("COPILOT_LS").expect("COPILOT_LS"));
        let listen: Listener = Box::new(|_, _| {});
        let rpc = Rpc::start(
            &program,
            &["--stdio"],
            &scratch().unwrap(),
            Framing::Headers,
            listen,
            answer,
        )
        .unwrap();
        let init = json!({ "processId": std::process::id(), "capabilities": {},
            "initializationOptions": { "editorInfo": { "name": "AVA Code", "version": "0" },
                                       "editorPluginInfo": { "name": "AVA Code Copilot", "version": "0" } } });
        rpc.request("initialize", init, START).unwrap();
        rpc.notify("initialized", json!({})).unwrap();
        let status = rpc.request("checkStatus", json!({}), START).unwrap();
        assert_eq!(status["status"], "OK", "{status}");
        let copilot = Copilot::default();
        let (dir, path) = (scratch().unwrap(), "a.ts");
        let uri = crate::lsp::uri(&dir.join(path));
        let old = "// add two numbers\nfunction add(a: number, b: number) {\n}\n";
        copilot.sync(&rpc, &dir, &uri, path, old).unwrap();
        let new = "// add two numbers\nfunction add(a: number, b: number) {\n  \n}\n";
        let version = copilot.sync(&rpc, &dir, &uri, path, new).unwrap();
        assert_eq!(version, 2);
        let reply = rpc
            .request(
                "textDocument/inlineCompletion",
                json!({ "textDocument": { "uri": uri, "version": version }, "position": { "line": 2, "character": 2 },
                        "context": { "triggerKind": 2 }, "formattingOptions": { "tabSize": 2, "insertSpaces": true } }),
                Duration::from_secs(30),
            )
            .unwrap();
        let text = reply["items"][0]["insertText"].as_str().unwrap_or_default().to_owned();
        assert!(text.contains("return"), "{reply}");

        let sessions: Sessions = Arc::default();
        let heard = sessions.clone();
        let listen: Listener = Box::new(move |method, params| {
            let update = &params["update"];
            if method == "session/update" && update["sessionUpdate"] == "agent_message_chunk" {
                let session = params["sessionId"].as_str().unwrap_or_default();
                if let Some(sender) = heard.lock().unwrap().get(session) {
                    let _ = sender.send(update["content"]["text"].as_str().unwrap_or_default().to_owned());
                }
            }
        });
        let acp = Rpc::start(
            &program,
            &["--acp"],
            &scratch().unwrap(),
            Framing::Lines,
            listen,
            answer,
        )
        .unwrap();
        acp.request(
            "initialize",
            json!({ "protocolVersion": 1, "clientCapabilities": {} }),
            START,
        )
        .unwrap();
        let copilot = Copilot {
            acp: Arc::new(Mutex::new(Some(Arc::new(acp)))),
            sessions,
            ..Copilot::default()
        };
        let store = Store::open(scratch().unwrap().join("ava-test.json")).unwrap();
        let chunks = Mutex::new(0);
        let code = copilot
            .edit(
                &store,
                "Reply with exactly this code and nothing else: const x = 1;",
                &|_| {
                    *chunks.lock().unwrap() += 1;
                },
            )
            .unwrap();
        assert!(code.contains("const x = 1;"), "{code}");
        assert!(*chunks.lock().unwrap() > 0);
    }

    #[test]
    fn names_languages() {
        assert_eq!(language_id("a/b.tsx"), "typescriptreact");
        assert_eq!(language_id("Makefile"), "plaintext");
        assert_eq!(language_id("x.swift"), "swift");
    }
}
