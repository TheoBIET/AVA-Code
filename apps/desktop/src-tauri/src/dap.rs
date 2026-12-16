//! The debugger: a Debug Adapter Protocol client. An adapter (`dap_adapters.rs`) is started over stdio or reached over
//! TCP; messages are `Content-Length` framed like LSP's. Requests wait for their response here; events, and the
//! sessions starting and ending, go to the UI through the Channel `dap_start` was given (`lib/debug.ts`). The handshake
//! (initialize, launch, breakpoints, configurationDone) runs here, so does what an adapter asks of the client:
//! `runInTerminal` (the program run with its output in the Debug console) and `startDebugging` (js-debug's child
//! sessions, on a new connection to the same server).

use crate::wsl::Command;
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::Channel;

use crate::agents::{find_program, program_path};
use crate::dap_adapters::{Adapter, Transport, launcher};
use crate::dap_attach::prepare_attach;
use crate::dap_config::{
    Breakpoint, ExceptionFilters, by_file, cargo_args, cargo_program, exception_filters, prepare, python_for,
    save_breakpoints, source_breakpoint, substitute,
};
use crate::lsp::read_message;
use crate::lsp_servers::servers_dir;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Where a session's events go: the UI's Channel, or a test's list.
pub(crate) type Sink = Arc<dyn Fn(Value) + Send + Sync>;

const STOPPED: &str = "The debugger stopped.";

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

// ---- The connection -----------------------------------------------------------------------------------------------

/// One connection to an adapter: numbered requests, each waiting for its response.
pub(crate) struct Conn {
    writer: Mutex<Box<dyn Write + Send>>,
    seq: AtomicI64,
    pending: Mutex<HashMap<i64, mpsc::Sender<Value>>>,
    closed: AtomicBool,
}

/// A message as DAP frames it.
pub(crate) fn frame(body: &str) -> String {
    format!("Content-Length: {}\r\n\r\n{body}", body.len())
}

impl Conn {
    pub fn new(writer: Box<dyn Write + Send>) -> Arc<Self> {
        Arc::new(Self {
            writer: Mutex::new(writer),
            seq: AtomicI64::new(0),
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        })
    }

    fn write(&self, seq: i64, mut message: Value) -> Result<()> {
        message["seq"] = json!(seq);
        let mut writer = lock(&self.writer);
        writer
            .write_all(frame(&message.to_string()).as_bytes())
            .and_then(|()| writer.flush())
            .map_err(|_| STOPPED.to_owned())
    }

    /// Sends a request; its response comes on the receiver.
    pub fn send(&self, command: &str, arguments: Value) -> Result<mpsc::Receiver<Value>> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(STOPPED.into());
        }
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = mpsc::channel();
        // In first: the response may come back before `write` returns.
        lock(&self.pending).insert(seq, tx);
        let sent = self.write(
            seq,
            json!({ "type": "request", "command": command, "arguments": arguments }),
        );
        if let Err(e) = sent {
            lock(&self.pending).remove(&seq);
            return Err(e);
        }
        Ok(rx)
    }

    /// A request and its outcome: the response's body, or why it failed.
    pub fn request(&self, command: &str, arguments: Value, timeout: Duration) -> Result<Value> {
        let rx = self.send(command, arguments)?;
        let response = wait(&rx, timeout, command)?;
        outcome(&response)
    }

    /// Answers a request the adapter made.
    pub fn respond(&self, request: &Value, result: Result<Value>) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let mut message = json!({
            "type": "response",
            "request_seq": request.get("seq").cloned().unwrap_or(json!(0)),
            "command": request.get("command").cloned().unwrap_or(json!("")),
            "success": result.is_ok(),
        });
        match result {
            Ok(body) => message["body"] = body,
            Err(e) => message["message"] = json!(e),
        }
        let _ = self.write(seq, message);
    }

    fn dispatch(&self, response: Value) {
        let Some(seq) = response.get("request_seq").and_then(Value::as_i64) else {
            return;
        };
        if let Some(tx) = lock(&self.pending).remove(&seq) {
            let _ = tx.send(response);
        }
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// No more answers will come: whoever waits is told the debugger stopped.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        lock(&self.pending).clear();
    }
}

fn wait(rx: &mpsc::Receiver<Value>, timeout: Duration, command: &str) -> Result<Value> {
    rx.recv_timeout(timeout).map_err(|e| match e {
        RecvTimeoutError::Timeout => format!("The debugger did not answer “{command}” in time."),
        RecvTimeoutError::Disconnected => STOPPED.to_owned(),
    })
}

/// A response's body, or its error as a sentence (`{name}`s of the error's format filled).
pub(crate) fn outcome(response: &Value) -> Result<Value> {
    if response.get("success").and_then(Value::as_bool) == Some(true) {
        return Ok(response.get("body").cloned().unwrap_or(Value::Null));
    }
    let error = &response["body"]["error"];
    let text = match error.get("format").and_then(Value::as_str) {
        Some(format) => {
            let mut text = format.to_owned();
            if let Some(vars) = error.get("variables").and_then(Value::as_object) {
                for (name, value) in vars {
                    text = text.replace(&format!("{{{name}}}"), value.as_str().unwrap_or_default());
                }
            }
            text
        }
        None => response
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("The debugger refused it.")
            .to_owned(),
    };
    Err(text)
}

// ---- Sessions -----------------------------------------------------------------------------------------------------

/// A debug session: one connection to an adapter. js-debug's children have a parent and share its server.
pub(crate) struct Session {
    pub id: String,
    pub project_id: String,
    pub root: PathBuf,
    pub parent: Option<String>,
    adapter: Adapter,
    conn: Arc<Conn>,
    /// The adapter's TCP address: children connect there.
    address: Option<SocketAddr>,
    socket: Option<TcpStream>,
    /// The adapter's process (the root session's).
    process: Mutex<Option<Child>>,
    /// Programs started for `runInTerminal`.
    debuggees: Mutex<Vec<Child>>,
    breakpoints: Mutex<Vec<Breakpoint>>,
    /// The exception filters chosen in the project; None for the adapter's defaults.
    filters: Mutex<Option<Vec<String>>>,
    /// The filters the adapter has.
    announced: Mutex<Vec<Value>>,
    /// Whether stopping ends the program: not one AVA attached to, unless its configuration says so.
    terminate: bool,
    initialized: Mutex<Option<mpsc::Sender<()>>>,
    ended: AtomicBool,
    had_children: AtomicBool,
    sink: Sink,
    /// The adapter's last words on stderr, for an error.
    stderr: Arc<Mutex<Vec<String>>>,
    /// The files its stacks named: the ones outside the project open only if they are here.
    sources: Mutex<HashSet<String>>,
}

impl Session {
    fn emit(&self, mut value: Value) {
        value["session"] = json!(self.id);
        (self.sink)(value);
    }

    /// A request of the UI's, the files its answer names kept.
    fn ask(&self, command: &str, arguments: Value, timeout: Duration) -> Result<Value> {
        let body = self.conn.request(command, arguments, timeout)?;
        if command == "stackTrace" {
            let frames = body.get("stackFrames").and_then(Value::as_array);
            lock(&self.sources).extend(
                frames
                    .into_iter()
                    .flatten()
                    .filter_map(|f| f["source"]["path"].as_str().map(str::to_owned)),
            );
        }
        Ok(body)
    }

    fn source(&self, source: &Value) -> Result<String> {
        let reference = source.get("sourceReference").and_then(Value::as_i64).unwrap_or(0);
        if reference > 0 {
            let body = self.conn.request(
                "source",
                json!({ "source": source, "sourceReference": reference }),
                Duration::from_secs(10),
            )?;
            let text = body.get("content").and_then(Value::as_str);
            return Ok(text.ok_or("The debugger has no text for it.")?.to_owned());
        }
        let path = source.get("path").and_then(Value::as_str).unwrap_or_default();
        if !lock(&self.sources).contains(path) {
            return Err(format!("{path} is not in the program's call stack."));
        }
        crate::code::read_content(std::path::Path::new(path), path)?
            .text
            .ok_or_else(|| format!("{path} is not a text file AVA can show."))
    }

    fn say(&self, text: &str, category: &str) {
        self.emit(json!({ "kind": "event", "event": "output", "body": { "category": category, "output": text } }));
    }
}

/// Kills a process and the ones it started (it leads its own group).
pub(crate) fn kill_tree(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(pid) = i32::try_from(child.id())
        && pid > 0
    {
        // SAFETY: a negative pid signals the process group the child leads (made with `process_group(0)`); it
        // touches no memory of ours.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
    #[cfg(windows)]
    crate::wsl::kill_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(mut process) = lock(&self.process).take() {
            kill_tree(&mut process);
        }
        for mut child in lock(&self.debuggees).drain(..) {
            kill_tree(&mut child);
        }
    }
}

/// The sessions running.
#[derive(Default, Clone)]
pub struct Debugger(Arc<Mutex<HashMap<String, Arc<Session>>>>);

impl Debugger {
    fn get(&self, id: &str) -> Option<Arc<Session>> {
        lock(&self.0).get(id).cloned()
    }

    fn children(&self, id: &str) -> Vec<Arc<Session>> {
        lock(&self.0)
            .values()
            .filter(|s| s.parent.as_deref() == Some(id))
            .cloned()
            .collect()
    }

    fn of_project(&self, project_id: &str) -> Vec<Arc<Session>> {
        lock(&self.0)
            .values()
            .filter(|s| s.project_id == project_id)
            .cloned()
            .collect()
    }

    /// The session at the top of this one's family.
    fn root_of(&self, id: &str) -> Option<Arc<Session>> {
        let mut session = self.get(id)?;
        while let Some(parent) = session.parent.as_deref().and_then(|p| self.get(p)) {
            session = parent;
        }
        Some(session)
    }
}

/// What a new session is made of.
pub(crate) struct Opening {
    pub id: String,
    pub project_id: String,
    pub root: PathBuf,
    pub parent: Option<String>,
    pub name: String,
    pub adapter: Adapter,
    pub address: Option<SocketAddr>,
    pub socket: Option<TcpStream>,
    pub process: Option<Child>,
    pub breakpoints: Vec<Breakpoint>,
    pub filters: Option<Vec<String>>,
    pub terminate: bool,
    pub sink: Sink,
    pub stderr: Arc<Mutex<Vec<String>>>,
}

/// Registers a session and reads what its adapter says, until it stops.
pub(crate) fn open(
    debugger: &Debugger,
    o: Opening,
    reader: impl Read + Send + 'static,
    writer: Box<dyn Write + Send>,
) -> Arc<Session> {
    let session = Arc::new(Session {
        id: o.id,
        project_id: o.project_id,
        root: o.root,
        parent: o.parent,
        adapter: o.adapter,
        conn: Conn::new(writer),
        address: o.address,
        socket: o.socket,
        process: Mutex::new(o.process),
        debuggees: Mutex::new(vec![]),
        breakpoints: Mutex::new(o.breakpoints),
        filters: Mutex::new(o.filters),
        announced: Mutex::default(),
        terminate: o.terminate,
        initialized: Mutex::new(None),
        ended: AtomicBool::new(false),
        had_children: AtomicBool::new(false),
        sink: o.sink,
        stderr: o.stderr,
        sources: Mutex::default(),
    });
    lock(&debugger.0).insert(session.id.clone(), session.clone());
    if let Some(parent) = session.parent.as_deref().and_then(|p| debugger.get(p)) {
        parent.had_children.store(true, Ordering::SeqCst);
    }
    session.emit(json!({
        "kind": "session",
        "parent": session.parent,
        "name": o.name,
        "root": session.root.to_string_lossy(),
        "adapter": session.adapter.id(),
        "attached": !session.terminate,
    }));
    let (debugger, reading) = (debugger.clone(), session.clone());
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        while let Some(text) = read_message(&mut reader) {
            let Ok(message) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            match message.get("type").and_then(Value::as_str) {
                Some("response") => reading.conn.dispatch(message),
                Some("event") => on_event(&debugger, &reading, message),
                Some("request") => {
                    let (debugger, session) = (debugger.clone(), reading.clone());
                    std::thread::spawn(move || reverse(&debugger, &session, &message));
                }
                _ => {}
            }
        }
        reading.conn.close();
        finish(&debugger, &reading);
    });
    session
}

fn on_event(debugger: &Debugger, session: &Arc<Session>, message: Value) {
    let event = message
        .get("event")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    if event == "initialized"
        && let Some(tx) = lock(&session.initialized).take()
    {
        let _ = tx.send(());
    }
    session
        .emit(json!({ "kind": "event", "event": event, "body": message.get("body").cloned().unwrap_or(Value::Null) }));
    // debugpy's own event for a Python process the program started: it waits for a client of its own.
    if event == "debugpyAttach" {
        let body = message.get("body").cloned().unwrap_or(json!({}));
        let port = body["connect"]["port"].as_u64().and_then(|p| u16::try_from(p).ok());
        if let Some(port) = port {
            let (debugger, session) = (debugger.clone(), session.clone());
            std::thread::spawn(move || {
                let address = SocketAddr::from(([127, 0, 0, 1], port));
                let arguments = json!({ "request": "attach", "configuration": body });
                if let Err(e) = start_child(&debugger, &session, address, &arguments) {
                    session.say(&format!("A child process was not debugged: {e}\n"), "stderr");
                }
            });
        }
        return;
    }
    if event == "terminated" {
        let (debugger, session) = (debugger.clone(), session.clone());
        std::thread::spawn(move || end(&debugger, &session, false));
    }
}

/// Ends a session: its children first, then `disconnect` (stopping the program when `terminate`), then its processes.
pub(crate) fn end(debugger: &Debugger, session: &Arc<Session>, terminate: bool) {
    if session.ended.swap(true, Ordering::SeqCst) {
        return;
    }
    for child in debugger.children(&session.id) {
        end(debugger, &child, terminate);
    }
    if !session.conn.is_closed() {
        let _ = session.conn.request(
            "disconnect",
            json!({ "restart": false, "terminateDebuggee": terminate }),
            Duration::from_secs(3),
        );
    }
    session.conn.close();
    finish(debugger, session);
}

/// Lets go of a session: its processes killed, the UI told once.
fn finish(debugger: &Debugger, session: &Arc<Session>) {
    session.ended.store(true, Ordering::SeqCst);
    if let Some(socket) = &session.socket {
        let _ = socket.shutdown(Shutdown::Both);
    }
    for mut child in lock(&session.debuggees).drain(..) {
        kill_tree(&mut child);
    }
    if let Some(mut process) = lock(&session.process).take() {
        // Off this thread: a process may take a moment to go.
        std::thread::spawn(move || kill_tree(&mut process));
    }
    if lock(&debugger.0).remove(&session.id).is_none() {
        return;
    }
    session.emit(json!({ "kind": "ended" }));
    // js-debug's parent session only hosts its children: it ends with the last one. debugpy's runs a program.
    if let Some(parent) = session.parent.as_deref().and_then(|p| debugger.get(p))
        && parent.adapter == Adapter::Node
        && parent.had_children.load(Ordering::SeqCst)
        && debugger.children(&parent.id).is_empty()
    {
        let debugger = debugger.clone();
        std::thread::spawn(move || end(&debugger, &parent, parent.terminate));
    }
}

/// What the adapter asks of AVA.
fn reverse(debugger: &Debugger, session: &Arc<Session>, request: &Value) {
    let arguments = request.get("arguments").cloned().unwrap_or(Value::Null);
    let result = match request.get("command").and_then(Value::as_str) {
        Some("runInTerminal") => run_in_terminal(session, &arguments),
        // debugpy names where its child process waits (`connect`); js-debug, a new connection to its server.
        Some("startDebugging") => {
            let connect = arguments["configuration"]
                .as_object()
                .filter(|c| c.contains_key("connect"))
                .map(crate::dap_attach::debugpy_server)
                .transpose()
                .map(Option::flatten);
            match connect {
                Ok(Some(address)) => start_child(debugger, session, address, &arguments),
                Ok(None) => match session.address {
                    Some(address) => start_child(debugger, session, address, &arguments),
                    None => Err("AVA starts child sessions only for adapters it reaches over TCP.".into()),
                },
                Err(e) => Err(e),
            }
        }
        Some(other) => Err(format!("AVA does not support “{other}”.")),
        None => Err("No command.".into()),
    };
    session.conn.respond(request, result);
}

/// Streams a pipe into the Debug console.
fn pipe_output(session: &Arc<Session>, mut from: impl Read + Send + 'static, category: &'static str) {
    let session = Arc::downgrade(session);
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(n) = from.read(&mut buffer) {
            if n == 0 {
                break;
            }
            let Some(session) = session.upgrade() else {
                break;
            };
            session.say(&String::from_utf8_lossy(&buffer[..n]), category);
        }
    });
}

/// `runInTerminal`: the program, started here, its output in the Debug console.
fn run_in_terminal(session: &Arc<Session>, arguments: &Value) -> Result<Value> {
    let argv: Vec<String> = arguments
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    let (program, rest) = argv.split_first().ok_or("Nothing to run.")?;
    let cwd = arguments
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|c| !c.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| session.root.clone());
    let mut command = Command::new(program);
    command
        .args(rest)
        .current_dir(cwd)
        .env("PATH", program_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    if let Some(env) = arguments.get("env").and_then(Value::as_object) {
        for (key, value) in env {
            match value.as_str() {
                Some(v) => command.env(key, v),
                None => command.env_remove(key),
            };
        }
    }
    let mut child = command.spawn().map_err(|e| format!("Could not start {program}: {e}"))?;
    if let Some(out) = child.stdout.take() {
        pipe_output(session, out, "stdout");
    }
    if let Some(err) = child.stderr.take() {
        pipe_output(session, err, "stderr");
    }
    let pid = child.id();
    lock(&session.debuggees).push(child);
    Ok(json!({ "processId": pid }))
}

/// `startDebugging`, `debugpyAttach`: a child session on a new connection to the parent's server, set up off this
/// thread.
fn start_child(debugger: &Debugger, parent: &Arc<Session>, address: SocketAddr, arguments: &Value) -> Result<Value> {
    let configuration = arguments.get("configuration").cloned().unwrap_or(json!({}));
    let request = arguments
        .get("request")
        .and_then(Value::as_str)
        .unwrap_or("launch")
        .to_owned();
    let stream = TcpStream::connect_timeout(&address, Duration::from_secs(5)).map_err(|e| e.to_string())?;
    let reader = stream.try_clone().map_err(|e| e.to_string())?;
    let socket = stream.try_clone().ok();
    let name = configuration
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Child session")
        .to_owned();
    let child = open(
        debugger,
        Opening {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: parent.project_id.clone(),
            root: parent.root.clone(),
            parent: Some(parent.id.clone()),
            name,
            adapter: parent.adapter,
            address: Some(address),
            socket,
            process: None,
            breakpoints: lock(&parent.breakpoints).clone(),
            filters: lock(&parent.filters).clone(),
            terminate: parent.terminate,
            sink: parent.sink.clone(),
            stderr: parent.stderr.clone(),
        },
        reader,
        Box::new(stream),
    );
    let debugger = debugger.clone();
    std::thread::spawn(move || {
        if let Err(e) = handshake(&child, &request, &configuration) {
            child.say(&format!("{e}\n"), "stderr");
            end(&debugger, &child, child.terminate);
        }
    });
    Ok(json!({}))
}

/// What AVA tells an adapter it can do.
fn client_capabilities(adapter: Adapter) -> Value {
    json!({
        "clientID": "ava",
        "clientName": "AVA Code",
        "adapterID": match adapter {
            Adapter::Node => "pwa-node",
            Adapter::Lldb => "lldb",
            Adapter::Python => "debugpy",
        },
        "locale": "en",
        "pathFormat": "path",
        "linesStartAt1": true,
        "columnsStartAt1": true,
        "supportsVariableType": true,
        "supportsVariablePaging": false,
        "supportsRunInTerminalRequest": true,
        "supportsStartDebuggingRequest": true,
        "supportsMemoryReferences": false,
        "supportsProgressReporting": false,
        "supportsInvalidatedEvent": false,
    })
}

/// Sends one file's breakpoints and tells the UI which the adapter took.
fn send_breakpoints(session: &Session, path: &str, list: &[&Breakpoint]) -> Result<()> {
    let file = session.root.join(path);
    let body = session.conn.request(
        "setBreakpoints",
        json!({
            "source": { "path": file.to_string_lossy(), "name": file.file_name().map(|n| n.to_string_lossy()) },
            "breakpoints": list.iter().map(|b| source_breakpoint(b)).collect::<Vec<_>>(),
            "lines": list.iter().map(|b| b.line).collect::<Vec<_>>(),
            "sourceModified": false,
        }),
        Duration::from_secs(10),
    )?;
    let answered = body
        .get("breakpoints")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let breakpoints: Vec<Value> = list
        .iter()
        .enumerate()
        .map(|(i, b)| {
            let a = answered.get(i).cloned().unwrap_or(json!({}));
            json!({
                "line": b.line,
                "id": a.get("id"),
                "verified": a.get("verified").and_then(Value::as_bool).unwrap_or(false),
                "actual": a.get("line"),
                "message": a.get("message"),
            })
        })
        .collect();
    session.emit(json!({ "kind": "breakpoints", "path": path, "breakpoints": breakpoints }));
    Ok(())
}

/// Tells the adapter which exceptions to stop on, when it has filters for them.
fn send_exception_filters(session: &Session) -> Result<()> {
    let announced = lock(&session.announced).clone();
    if announced.is_empty() {
        return Ok(());
    }
    let filters = exception_filters(&announced, lock(&session.filters).as_deref());
    session
        .conn
        .request(
            "setExceptionBreakpoints",
            json!({ "filters": filters }),
            Duration::from_secs(10),
        )
        .map(|_| ())
}

/// Sets a session up: initialize, launch (or attach), the breakpoints once the adapter is initialized,
/// configurationDone, then the launch's answer.
pub(crate) fn handshake(session: &Session, request: &str, config: &Value) -> Result<()> {
    let (tx, initialized) = mpsc::channel();
    *lock(&session.initialized) = Some(tx);
    let capabilities = session.conn.request(
        "initialize",
        client_capabilities(session.adapter),
        Duration::from_secs(15),
    )?;
    session.emit(json!({ "kind": "capabilities", "capabilities": capabilities }));
    let launched = session.conn.send(request, config.clone())?;
    // Some adapters answer the launch only after configurationDone, some before they are initialized.
    let mut answer = None;
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if initialized.recv_timeout(Duration::from_millis(25)).is_ok() {
            break;
        }
        if answer.is_none() {
            match launched.try_recv() {
                Ok(response) => {
                    outcome(&response)?;
                    answer = Some(response);
                }
                Err(mpsc::TryRecvError::Disconnected) => return Err(STOPPED.into()),
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        if session.conn.is_closed() {
            return Err(STOPPED.into());
        }
        if Instant::now() > deadline {
            return Err("The debugger did not get ready in time.".into());
        }
    }
    let breakpoints = lock(&session.breakpoints).clone();
    for (path, list) in by_file(&breakpoints) {
        if let Err(e) = send_breakpoints(session, &path, &list) {
            session.say(&format!("Breakpoints of {path}: {e}\n"), "stderr");
        }
    }
    if let Some(filters) = capabilities.get("exceptionBreakpointFilters").and_then(Value::as_array) {
        filters.clone_into(&mut lock(&session.announced));
        let _ = send_exception_filters(session);
    }
    if capabilities
        .get("supportsConfigurationDoneRequest")
        .and_then(Value::as_bool)
        == Some(true)
    {
        session
            .conn
            .request("configurationDone", json!({}), Duration::from_secs(15))?;
    }
    let response = match answer {
        Some(response) => response,
        None => wait(&launched, Duration::from_secs(120), request)?,
    };
    outcome(&response).map(|_| ())
}

// ---- Starting -----------------------------------------------------------------------------------------------------

/// A port nobody listens on, for an adapter's server.
fn free_port() -> Result<u16> {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .map_err(|e| e.to_string())
}

/// Keeps the last lines a pipe writes.
fn keep_tail(from: impl Read + Send + 'static, tail: Arc<Mutex<Vec<String>>>) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(from);
        let mut line = String::new();
        while std::io::BufRead::read_line(&mut reader, &mut line).is_ok_and(|n| n > 0) {
            let mut kept = lock(&tail);
            kept.push(line.trim_end().to_owned());
            if kept.len() > 20 {
                kept.remove(0);
            }
            line.clear();
        }
    });
}

/// A command run before launching (a preLaunchTask, a cargo build), its stderr in the Debug console; its stdout back.
fn run_step(command: &mut Command, what: &str, say: &dyn Fn(&str, &str), show_stdout: bool) -> Result<String> {
    let mut child = command
        .env("PATH", program_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {what}: {e}"))?;
    let stderr = child.stderr.take();
    let (tx, rx) = mpsc::channel::<String>();
    if let Some(mut err) = stderr {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(n) = err.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let _ = tx.send(String::from_utf8_lossy(&buffer[..n]).into_owned());
            }
        });
    }
    drop(tx);
    let mut stdout = String::new();
    let out = child.stdout.take();
    let reading = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut out) = out {
            let _ = out.read_to_string(&mut text);
        }
        text
    });
    for chunk in rx {
        say(&chunk, "console");
    }
    if let Ok(text) = reading.join() {
        stdout = text;
    }
    if show_stdout && !stdout.is_empty() {
        say(&stdout, "console");
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if status.success() {
        Ok(stdout)
    } else {
        Err(format!("{what} failed ({status})."))
    }
}

/// A line for the Debug console, before its session is there to say it.
fn output_event(id: &str, text: &str, category: &str) -> Value {
    json!({
        "kind": "event", "session": id, "event": "output",
        "body": { "category": category, "output": text },
    })
}

/// A process stopped when it is dropped.
struct Running(Option<Child>);

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            kill_tree(child);
        }
    }
}

/// What `dap_start` needs.
pub(crate) struct Start {
    pub project_id: String,
    pub root: PathBuf,
    pub config: Value,
    pub file: Option<PathBuf>,
    pub breakpoints: Vec<Breakpoint>,
    pub filters: ExceptionFilters,
    pub servers: PathBuf,
    pub sink: Sink,
}

/// Starts a configuration: variables filled, its build run, the adapter started and the session set up.
pub(crate) fn start(debugger: &Debugger, s: Start) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let sink = s.sink.clone();
    let say = |text: &str, category: &str| sink(output_event(&id, text, category));
    let mut config = s.config;
    let kind = config
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let adapter = Adapter::of(&kind).ok_or_else(|| format!("AVA cannot debug “{kind}” configurations yet."))?;
    let launcher = launcher(adapter, &s.servers, find_program("node")).ok_or_else(|| {
        format!(
            "{} is not installed: install it from the Run and Debug view.",
            adapter.name()
        )
    })?;
    let env = |key: &str| std::env::var(key).ok();
    substitute(
        &mut config,
        &crate::dap_config::Vars {
            root: &s.root,
            file: s.file.as_deref(),
            env: &env,
            home: std::env::var_os("HOME").map(PathBuf::from),
        },
    )?;
    let name = config.get("name").and_then(Value::as_str).unwrap_or("Debug").to_owned();
    let map = config.as_object_mut().ok_or("A configuration is an object.")?;
    // A task that runs on, stopped with the session (or with a start that fails).
    let mut background = Running(None);
    if let Some(label) = map.get("preLaunchTask").and_then(Value::as_str).map(str::to_owned) {
        let scripts = crate::scripts::scripts(&s.root);
        let tasks_json = std::fs::read_to_string(s.root.join(".vscode/tasks.json")).ok();
        match crate::dap_task::find(&label, tasks_json.as_deref(), &scripts) {
            Some(task) => {
                say(&format!("> {}\n", task.script.command), "console");
                if task.background.is_some() {
                    let (sink, id) = (s.sink.clone(), id.clone());
                    let say = Arc::new(move |text: &str, category: &str| sink(output_event(&id, text, category)));
                    background.0 = Some(crate::dap_task::start_background(&task, &label, &s.root, say)?);
                } else {
                    run_step(
                        &mut crate::dap_task::shell(&task.script.command, &s.root.join(&task.script.dir), &s.root),
                        &format!("The preLaunchTask “{label}”"),
                        &say,
                        true,
                    )?;
                }
            }
            None => say(
                &format!("The preLaunchTask “{label}” is not one the Run view knows: AVA skipped it.\n"),
                "console",
            ),
        }
    }
    if adapter == Adapter::Lldb
        && let Some(cargo) = map.remove("cargo")
    {
        let args = cargo_args(&cargo)?;
        let test = args.first().map(String::as_str) == Some("test");
        say(&format!("> cargo {}\n", args.join(" ")), "console");
        let program = find_program("cargo").ok_or("cargo is not on this Mac.")?;
        let messages = run_step(
            Command::new(program)
                .args(&args)
                .current_dir(match cargo.get("cwd").and_then(Value::as_str) {
                    Some(cwd) => s.root.join(cwd),
                    None => s.root.clone(),
                })
                .envs(
                    cargo
                        .get("env")
                        .and_then(Value::as_object)
                        .into_iter()
                        .flatten()
                        .filter_map(|(key, value)| Some((key, value.as_str()?))),
                ),
            "cargo",
            &say,
            false,
        )?;
        let built = cargo_program(&messages, cargo.get("filter"), test)?;
        map.insert("program".into(), json!(built.to_string_lossy()));
        if !map.contains_key("sourceLanguages") {
            map.insert("sourceLanguages".into(), json!(["rust"]));
        }
    }
    let python = (adapter == Adapter::Python).then(|| python_for(&s.root)).flatten();
    prepare(adapter, map, &s.root, python);
    let request = map
        .get("request")
        .and_then(Value::as_str)
        .unwrap_or("launch")
        .to_owned();
    let attach = request == "attach";
    if attach {
        prepare_attach(adapter, map)?;
    }
    let terminate = !attach || map.get("terminateDebuggee").and_then(Value::as_bool) == Some(true);
    // CodeLLDB reads the program's languages (Rust: “on panic”) when it starts, as its extension passes them.
    let languages = if adapter == Adapter::Lldb {
        map.remove("sourceLanguages")
    } else {
        None
    };

    let stderr = Arc::new(Mutex::new(Vec::new()));
    let opening = |address, socket, process| Opening {
        id: id.clone(),
        project_id: s.project_id.clone(),
        root: s.root.clone(),
        parent: None,
        name: name.clone(),
        adapter,
        address,
        socket,
        process,
        breakpoints: s.breakpoints.clone(),
        filters: s.filters.get(adapter.id()).cloned(),
        terminate,
        sink: s.sink.clone(),
        stderr: stderr.clone(),
    };
    // A debugpy that listens (`python -m debugpy --listen`) is an adapter already: AVA talks to it, as VS Code does.
    let server = if attach && adapter == Adapter::Python {
        crate::dap_attach::debugpy_server(map)?
    } else {
        None
    };
    let session = if let Some(address) = server {
        let stream = TcpStream::connect_timeout(&address, Duration::from_secs(5))
            .map_err(|e| format!("Could not reach debugpy at {address}: {e}"))?;
        let reader = stream.try_clone().map_err(|e| e.to_string())?;
        let socket = stream.try_clone().ok();
        open(debugger, opening(Some(address), socket, None), reader, Box::new(stream))
    } else {
        let mut command = Command::new(&launcher.program);
        command
            .current_dir(&s.root)
            .env("PATH", program_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let port = match launcher.transport {
            Transport::Tcp => Some(free_port()?),
            Transport::Stdio => None,
        };
        for arg in &launcher.args {
            command.arg(match port {
                Some(port) => arg.replace("{port}", &port.to_string()),
                None => arg.clone(),
            });
        }
        if let Some(languages) = &languages {
            command
                .arg("--settings")
                .arg(json!({ "sourceLanguages": languages }).to_string());
        }
        let mut process = command
            .spawn()
            .map_err(|e| format!("Could not start {}: {e}", adapter.name()))?;
        if let Some(err) = process.stderr.take() {
            keep_tail(err, stderr.clone());
        }
        match port {
            None => {
                let reader = process.stdout.take().ok_or("No output")?;
                let writer = process.stdin.take().ok_or("No input")?;
                open(debugger, opening(None, None, Some(process)), reader, Box::new(writer))
            }
            Some(port) => {
                if let Some(out) = process.stdout.take() {
                    keep_tail(out, stderr.clone());
                }
                let address = SocketAddr::from(([127, 0, 0, 1], port));
                let deadline = Instant::now() + Duration::from_secs(15);
                let stream = loop {
                    match TcpStream::connect_timeout(&address, Duration::from_millis(500)) {
                        Ok(stream) => break stream,
                        Err(_) if Instant::now() < deadline && process.try_wait().ok().flatten().is_none() => {
                            std::thread::sleep(Duration::from_millis(100));
                        }
                        Err(e) => {
                            kill_tree(&mut process);
                            let tail = lock(&stderr).join("\n");
                            return Err(format!("Could not reach {}: {e}. {tail}", adapter.name())
                                .trim()
                                .to_owned());
                        }
                    }
                };
                let reader = stream.try_clone().map_err(|e| e.to_string())?;
                let socket = stream.try_clone().ok();
                open(
                    debugger,
                    opening(Some(address), socket, Some(process)),
                    reader,
                    Box::new(stream),
                )
            }
        }
    };
    if let Some(task) = background.0.take() {
        lock(&session.debuggees).push(task);
    }
    if let Err(e) = handshake(&session, &request, &config) {
        // A moment for the adapter's last words.
        std::thread::sleep(Duration::from_millis(100));
        let tail = lock(&stderr).join("\n");
        end(debugger, &session, terminate);
        let detail = if tail.trim().is_empty() {
            String::new()
        } else {
            format!("\n{}", tail.trim())
        };
        return Err(format!("{e}{detail}"));
    }
    Ok(id)
}

// ---- Commands -----------------------------------------------------------------------------------------------------

/// Starts debugging a configuration (as launch.json writes it); the sessions' events go to `on_event`.
#[tauri::command]
pub async fn dap_start(
    store: State<'_, Store>,
    debugger: State<'_, Debugger>,
    project_id: String,
    config: Value,
    file: Option<String>,
    on_event: Channel<Value>,
) -> Result<String> {
    let root = crate::files::root(&store, &project_id)?;
    let file = match file {
        Some(f) => Some(crate::files::inside(&root, &f)?),
        None => None,
    };
    let (breakpoints, filters) = store.read(|d| {
        (
            d.breakpoints.get(&project_id).cloned().unwrap_or_default(),
            d.exception_breakpoints.get(&project_id).cloned().unwrap_or_default(),
        )
    });
    let servers = servers_dir(&store.dir());
    let debugger = debugger.inner().clone();
    let sink: Sink = Arc::new(move |value| {
        let _ = on_event.send(value);
    });
    crate::github::blocking(move || {
        start(
            &debugger,
            Start {
                project_id,
                root,
                config,
                file,
                breakpoints,
                filters,
                servers,
                sink,
            },
        )
    })
    .await
}

/// A request to a session's adapter (`threads`, `stackTrace`, `evaluate`…): its response's body.
#[tauri::command]
pub async fn dap_request(
    debugger: State<'_, Debugger>,
    session: String,
    command: String,
    arguments: Value,
) -> Result<Value> {
    let session = debugger.get(&session).ok_or(STOPPED)?;
    let timeout = Duration::from_secs(if command == "evaluate" { 60 } else { 30 });
    crate::github::blocking(move || session.ask(&command, arguments, timeout)).await
}

/// The text of a frame's source outside the project: what the adapter holds (Node's internals, code made at run time),
/// or the file, when a stack of the session named it.
#[tauri::command]
pub async fn debug_source(debugger: State<'_, Debugger>, session: String, source: Value) -> Result<String> {
    let session = debugger.get(&session).ok_or(STOPPED)?;
    crate::github::blocking(move || session.source(&source)).await
}

/// Stops the session's whole family, the program with it unless AVA only attached to it.
#[tauri::command]
pub async fn dap_stop(debugger: State<'_, Debugger>, session: String) -> Result<()> {
    let debugger = debugger.inner().clone();
    crate::github::blocking(move || {
        if let Some(root) = debugger.root_of(&session) {
            end(&debugger, &root, root.terminate);
        }
        Ok(())
    })
    .await
}

/// Saves a file's breakpoints and sends them to the project's sessions.
#[tauri::command]
pub async fn debug_set_breakpoints(
    store: State<'_, Store>,
    debugger: State<'_, Debugger>,
    project_id: String,
    path: String,
    breakpoints: Vec<Breakpoint>,
) -> Result<Vec<Breakpoint>> {
    let all = save_breakpoints(&store, &project_id, &path, breakpoints)?;
    let sessions = debugger.of_project(&project_id);
    let sent = all.clone();
    crate::github::blocking(move || {
        let mine: Vec<&Breakpoint> = sent.iter().filter(|b| b.path == path && b.enabled).collect();
        for session in sessions {
            *lock(&session.breakpoints) = sent.clone();
            // js-debug's parent hosts no program: its children take them.
            if session.had_children.load(Ordering::SeqCst) {
                continue;
            }
            if let Err(e) = send_breakpoints(&session, &path, &mine) {
                session.say(&format!("Breakpoints of {path}: {e}\n"), "stderr");
            }
        }
        Ok(())
    })
    .await?;
    Ok(all)
}

/// Saves the exceptions an adapter stops on in a project, and tells its sessions.
#[tauri::command]
pub async fn debug_set_exception_filters(
    store: State<'_, Store>,
    debugger: State<'_, Debugger>,
    project_id: String,
    adapter: String,
    filters: Vec<String>,
) -> Result<ExceptionFilters> {
    let saved = store.write(|d| {
        let project = d.exception_breakpoints.entry(project_id.clone()).or_default();
        project.insert(adapter.clone(), filters.clone());
        Ok(project.clone())
    })?;
    let sessions = debugger.of_project(&project_id);
    crate::github::blocking(move || {
        for session in sessions.iter().filter(|s| s.adapter.id() == adapter) {
            *lock(&session.filters) = Some(filters.clone());
            if let Err(e) = send_exception_filters(session) {
                session.say(&format!("Exception breakpoints: {e}\n"), "stderr");
            }
        }
        Ok(())
    })
    .await?;
    Ok(saved)
}

#[cfg(test)]
#[path = "dap_real.rs"]
mod real;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_and_reads_messages() {
        let mut bytes = frame(r#"{"seq":1}"#).into_bytes();
        bytes.extend(frame("{\"é\":2}").into_bytes());
        let mut reader = BufReader::new(bytes.as_slice());
        assert_eq!(read_message(&mut reader).as_deref(), Some(r#"{"seq":1}"#));
        // Content-Length counts bytes, not characters.
        assert_eq!(read_message(&mut reader).as_deref(), Some("{\"é\":2}"));
        assert_eq!(read_message(&mut reader), None);
    }

    #[test]
    fn reads_outcomes() {
        assert_eq!(
            outcome(&json!({ "success": true, "body": { "a": 1 } })),
            Ok(json!({ "a": 1 }))
        );
        assert_eq!(outcome(&json!({ "success": true })), Ok(Value::Null));
        let error = json!({ "success": false, "message": "evaluate",
            "body": { "error": { "id": 1, "format": "Cannot read {name} of {what}", "variables": { "name": "x", "what": "undefined" } } } });
        assert_eq!(outcome(&error), Err("Cannot read x of undefined".into()));
        assert_eq!(
            outcome(&json!({ "success": false, "message": "nope" })),
            Err("nope".into())
        );
    }

    /// A tiny adapter on a TCP port: it answers as debugpy does (the launch's answer after configurationDone), stops
    /// at the breakpoint, runs a program through `runInTerminal`, and starts a child session as js-debug does.
    fn fake_adapter(log: Arc<Mutex<Vec<String>>>) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let log = log.clone();
                std::thread::spawn(move || serve(stream, &log));
            }
        });
        address
    }

    fn serve(stream: TcpStream, log: &Mutex<Vec<String>>) {
        let mut writer = stream.try_clone().unwrap();
        let mut reader = BufReader::new(stream);
        let mut seq = 1000;
        let mut send = |message: Value| {
            seq += 1;
            let mut message = message;
            message["seq"] = json!(seq);
            writer.write_all(frame(&message.to_string()).as_bytes()).unwrap();
        };
        let mut launch: Option<Value> = None;
        let mut child = false;
        while let Some(text) = read_message(&mut reader) {
            let message: Value = serde_json::from_str(&text).unwrap();
            let ok = |body: Value| json!({ "type": "response", "request_seq": message["seq"], "command": message["command"], "success": true, "body": body });
            if message["type"] == "response" {
                lock(log).push(format!(
                    "response {} {}{}",
                    message["command"].as_str().unwrap(),
                    message["body"],
                    message["message"]
                        .as_str()
                        .map(|m| format!(" ({m})"))
                        .unwrap_or_default()
                ));
                continue;
            }
            let command = message["command"].as_str().unwrap().to_owned();
            lock(log).push(if child {
                format!("child {command}")
            } else {
                command.clone()
            });
            match command.as_str() {
                "initialize" => send(ok(json!({
                    "supportsConfigurationDoneRequest": true,
                    "exceptionBreakpointFilters": [
                        { "filter": "uncaught", "label": "Uncaught", "default": true },
                        { "filter": "all", "label": "All" },
                    ],
                }))),
                "launch" => {
                    child = message["arguments"].get("__pendingTargetId").is_some();
                    launch = Some(message.clone());
                    send(json!({ "type": "event", "event": "initialized" }));
                }
                "setBreakpoints" => {
                    let lines: Vec<Value> = message["arguments"]["breakpoints"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|b| json!({ "id": 7, "verified": true, "line": b["line"] }))
                        .collect();
                    send(ok(json!({ "breakpoints": lines })));
                }
                "setExceptionBreakpoints" => {
                    lock(log).push(format!("filters {}", message["arguments"]["filters"]));
                    send(ok(json!({})));
                }
                "configurationDone" => {
                    send(ok(json!({})));
                    let l = launch.take().unwrap();
                    send(json!({ "type": "response", "request_seq": l["seq"], "command": "launch", "success": true }));
                    if child {
                        send(
                            json!({ "type": "event", "event": "stopped", "body": { "reason": "breakpoint", "threadId": 1 } }),
                        );
                    } else {
                        send(json!({ "type": "request", "command": "runInTerminal",
                            "arguments": { "kind": "integrated", "cwd": "/", "args": ["sh", "-c", "echo hello from the program"] } }));
                        send(json!({ "type": "request", "command": "startDebugging",
                            "arguments": { "request": "launch", "configuration": { "name": "child", "type": "pwa-node", "__pendingTargetId": "t1" } } }));
                    }
                }
                "threads" => send(ok(json!({ "threads": [{ "id": 1, "name": "main" }] }))),
                "evaluate" => send(
                    json!({ "type": "response", "request_seq": message["seq"], "command": "evaluate", "success": false,
                    "body": { "error": { "id": 2, "format": "{e} is not defined", "variables": { "e": message["arguments"]["expression"] } } } }),
                ),
                "disconnect" => {
                    send(ok(json!({})));
                    return;
                }
                _ => send(ok(json!({}))),
            }
        }
    }

    fn wait_for(events: &Mutex<Vec<Value>>, what: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(found) = lock(events).iter().find(|e| what(e)) {
                return found.clone();
            }
            assert!(Instant::now() < deadline, "not seen; events: {:#?}", lock(events));
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn round_trip_with_a_fake_adapter() {
        // Read once from the login shell, which can take longer than `wait_for` on a busy machine.
        program_path();
        let log = Arc::new(Mutex::new(vec![]));
        let address = fake_adapter(log.clone());
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let sink: Sink = {
            let events = events.clone();
            Arc::new(move |v| lock(&events).push(v))
        };
        let debugger = Debugger::default();
        let stream = TcpStream::connect(address).unwrap();
        let reader = stream.try_clone().unwrap();
        let breakpoint = Breakpoint {
            path: "src/pay.ts".into(),
            line: 20,
            condition: Some("total > 0".into()),
            hit_condition: None,
            log_message: None,
            enabled: true,
        };
        let session = open(
            &debugger,
            Opening {
                id: "root".into(),
                project_id: "p".into(),
                root: PathBuf::from("/w"),
                parent: None,
                name: "Server".into(),
                adapter: Adapter::Node,
                address: Some(address),
                socket: stream.try_clone().ok(),
                process: None,
                breakpoints: vec![breakpoint],
                filters: None,
                terminate: true,
                sink,
                stderr: Arc::default(),
            },
            reader,
            Box::new(stream),
        );
        handshake(&session, "launch", &json!({ "type": "pwa-node", "program": "/w/a.js" })).unwrap();
        let order: Vec<String> = lock(&log).iter().take(6).cloned().collect();
        assert_eq!(
            order,
            [
                "initialize",
                "launch",
                "setBreakpoints",
                "setExceptionBreakpoints",
                "filters [\"uncaught\"]",
                "configurationDone"
            ]
        );
        let verified = wait_for(&events, |e| e["kind"] == "breakpoints");
        assert_eq!(verified["path"], "src/pay.ts");
        assert_eq!(verified["breakpoints"][0]["verified"], true);
        assert!(
            wait_for(&events, |e| e["kind"] == "capabilities")["capabilities"]["supportsConfigurationDoneRequest"]
                == true
        );

        // runInTerminal: the program's output reaches the console.
        let output = wait_for(&events, |e| {
            e["event"] == "output"
                && e["body"]["output"]
                    .as_str()
                    .is_some_and(|o| o.contains("hello from the program"))
        });
        assert_eq!(output["body"]["category"], "stdout");
        assert_eq!(output["session"], "root");

        // startDebugging: a child session, set up on its own connection, stops at the breakpoint.
        let child = wait_for(&events, |e| e["kind"] == "session" && e["parent"] == "root");
        let child_id = child["session"].as_str().unwrap().to_owned();
        assert_eq!(child["name"], "child");
        let stopped = wait_for(&events, |e| e["event"] == "stopped");
        assert_eq!(stopped["session"], child_id.as_str());
        assert!(lock(&log).iter().any(|l| l == "child configurationDone"));
        assert!(
            lock(&log)
                .iter()
                .any(|l| l.starts_with("response runInTerminal") && l.contains("processId"))
        );
        assert!(lock(&log).iter().any(|l| l == "response startDebugging {}"));

        // Requests and their errors.
        let child_session = debugger.get(&child_id).unwrap();
        let threads = child_session
            .conn
            .request("threads", json!({}), Duration::from_secs(2))
            .unwrap();
        assert_eq!(threads["threads"][0]["name"], "main");
        let error = child_session
            .conn
            .request("evaluate", json!({ "expression": "totl" }), Duration::from_secs(2))
            .unwrap_err();
        assert_eq!(error, "totl is not defined");

        // Stopping the root ends the family, children first.
        end(&debugger, &debugger.root_of(&child_id).unwrap(), true);
        wait_for(&events, |e| e["kind"] == "ended" && e["session"] == "root");
        wait_for(&events, |e| e["kind"] == "ended" && e["session"] == child_id.as_str());
        assert!(lock(&debugger.0).is_empty());
        assert!(lock(&log).iter().filter(|l| l.ends_with("disconnect")).count() == 2);
        assert_eq!(
            session.conn.request("threads", json!({}), Duration::from_secs(1)),
            Err(STOPPED.into())
        );
    }

    #[test]
    fn a_launch_error_comes_back() {
        // An adapter that refuses the launch at once.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut writer = stream.try_clone().unwrap();
            let mut reader = BufReader::new(stream);
            while let Some(text) = read_message(&mut reader) {
                let m: Value = serde_json::from_str(&text).unwrap();
                let success = m["command"] != "launch";
                let reply = json!({ "type": "response", "seq": 1, "request_seq": m["seq"], "command": m["command"],
                    "success": success, "message": "Cannot find module '/w/nope.js'", "body": {} });
                writer.write_all(frame(&reply.to_string()).as_bytes()).unwrap();
            }
        });
        let stream = TcpStream::connect(address).unwrap();
        let debugger = Debugger::default();
        let session = open(
            &debugger,
            Opening {
                id: "s".into(),
                project_id: "p".into(),
                root: PathBuf::from("/w"),
                parent: None,
                name: "x".into(),
                adapter: Adapter::Node,
                address: None,
                socket: stream.try_clone().ok(),
                process: None,
                breakpoints: vec![],
                filters: None,
                terminate: true,
                sink: Arc::new(|_| {}),
                stderr: Arc::default(),
            },
            stream.try_clone().unwrap(),
            Box::new(stream),
        );
        let error = handshake(&session, "launch", &json!({})).unwrap_err();
        assert_eq!(error, "Cannot find module '/w/nope.js'");
    }
}
