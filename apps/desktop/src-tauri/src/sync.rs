//! Shared projects: a project's board kept in step with AVA's sync server (`apps/sync-server`), for a small team whose
//! agents coordinate through one board.
//!
//! The server is the authority. One thread per shared project listens to its changes (server-sent events); one sync
//! thread applies them and pushes the board's local changes, field by field. A "mirror" holds each task as the server
//! last said it is: a local task that differs from its mirror has changes to send, and a change from the server only
//! overwrites the fields the user has not changed since (a three-way merge), so nobody loses an edit. Offline, or for a
//! viewer, the shared board is read-only.
//!
//! Identity is the person's GitHub account, but their GitHub token never leaves this Mac: AVA signs in to each sync
//! server with GitHub's device flow through AVA Code's OAuth App (`read:org` only), and the server answers a session
//! of its own, which every request carries. Sessions are kept per server in `sync-sessions.json` (readable by the
//! user alone); a server that answers 401 shows its boards as waiting for a sign-in. Comments and activity get real
//! authors: "you" becomes the GitHub login, "agent" the login's agent, any other name AVA writes ("GitHub", a bot's)
//! one of the login's (`real_authors`).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::store::{Data, Project, Store};
use crate::tasks::Task;

type Result<T> = std::result::Result<T, String>;

/// What the sync needs from the app: the store, events to the UI and the server setting. The app's handle in AVA, a
/// plain store in the tests.
pub(crate) trait Host: Clone + Send + 'static {
    fn store(&self) -> &Store;
    fn emit_json(&self, event: &str, payload: Value);
    /// The server new shared projects go to: settings.json, else `DEFAULT_SYNC_SERVER`.
    fn server(&self) -> String;
}

impl Host for AppHandle {
    fn store(&self) -> &Store {
        self.state::<Store>().inner()
    }

    fn emit_json(&self, event: &str, payload: Value) {
        let _ = self.emit(event, payload);
    }

    fn server(&self) -> String {
        let path = self.state::<crate::user_settings::SettingsPath>();
        crate::user_settings::value(&path.0, SERVER_KEY)
            .and_then(|v| v.as_str().map(str::to_owned))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_SYNC_SERVER.to_owned())
            .trim_end_matches('/')
            .to_owned()
    }
}

/// settings.json: the sync server new shared projects go to.
const SERVER_KEY: &str = "sharing.server";
pub const DEFAULT_SYNC_SERVER: &str = "http://127.0.0.1:9140";
/// AVA renews its agents' claims this often; the server frees a claim after 15 minutes without.
const HEARTBEAT: Duration = Duration::from_secs(5 * 60);
/// How often a pending request to join is checked.
const JOIN_POLL: Duration = Duration::from_secs(30);
/// How long a project the server does not know waits before it is asked for again.
const GONE_RETRY: Duration = Duration::from_secs(5 * 60);

/// Where a shared project lives: its server and the id the server gave it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedLink {
    pub server: String,
    pub id: String,
}

impl SharedLink {
    /// The link to send teammates: the server shows how to join with it.
    pub fn url(&self) -> String {
        format!("{}/join/{}", self.server.trim_end_matches('/'), self.id)
    }
}

/// A request to join a shared project that the owners have not answered yet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingJoin {
    pub server: String,
    pub id: String,
    pub at: u64,
}

/// What the UI shows of a shared project.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedState {
    /// Got its first snapshot since AVA started: until then the board is connecting, not offline.
    pub synced: bool,
    pub online: bool,
    pub error: Option<String>,
    pub login: Option<String>,
    pub role: Option<String>,
    pub auto_accept: bool,
    pub members: Vec<Value>,
    pub requests: Vec<Value>,
    pub claims: Vec<Value>,
    pub link: String,
    /// Why the joined project has no folder, when git could not make one.
    pub warning: Option<String>,
    /// The server to sign in to: it refused the session, or AVA has none for it yet.
    pub sign_in: Option<String>,
    /// The changes the server refuses, each with why.
    pub refused: Vec<RefusedChange>,
    /// The server keeps its projects' agent usage (numbers only), so AVA reports it. Older servers do not say: no.
    pub collects_usage: bool,
}

/// A task's change the sync server refused for good.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefusedChange {
    pub task_id: String,
    pub title: String,
    /// The fields that were sent.
    pub fields: Vec<String>,
    /// The server's message.
    pub why: String,
}

#[derive(Default)]
struct Live {
    state: SharedState,
    /// Each task as the server last said it is, normalised through `Task`.
    mirror: HashMap<String, Value>,
    order: Vec<String>,
    /// The project's events are listened to.
    listening: bool,
    /// Got its first snapshot since AVA started.
    synced: bool,
    /// After a failed push, when to try again; the board stays online meanwhile.
    push_retry: Option<(Instant, Duration)>,
    /// Changes the server refused for good (a 4xx), by task: not sent again until the task changes, and why. In memory
    /// only: everything is tried again at launch.
    refused: BTreeMap<String, (Map<String, Value>, RefusedChange)>,
    /// The server no longer knows the project: listen again only after this.
    gone_until: Option<Instant>,
    /// The store's generation the last whole push saw, while nothing came from the server since: the board then has
    /// nothing to send until the store changes, and an idle pass skips the diff.
    pushed: Option<u64>,
}

enum Msg {
    Snapshot(String, Value),
    Event(String, Value),
    Offline(String, String),
    /// The server no longer knows the project: offline, with why.
    Gone(String, String),
    /// The user is no longer a member (removed, or left elsewhere): the project goes, its folder stays.
    Removed(String),
    /// The server wants a sign-in (no session, or it ended): offline until then, with its address.
    SignIn(String, String),
}

static LIVE: OnceLock<Mutex<HashMap<String, Live>>> = OnceLock::new();
/// The sessions on each sync server, by its address; `SESSIONS_FILE` keeps them between launches.
static SESSIONS: Mutex<Option<HashMap<String, SyncSession>>> = Mutex::new(None);
static SESSIONS_FILE: OnceLock<std::path::PathBuf> = OnceLock::new();
/// A token for servers AVA has no session on: tests, and trying two people on one Mac against a server with
/// development tokens (`AVA_SYNC_TOKEN`). In memory only.
static TOKEN_OVERRIDE: Mutex<Option<String>> = Mutex::new(None);

#[cfg(test)]
pub(crate) fn set_token_override(token: Option<&str>) {
    *TOKEN_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()) = token.map(str::to_owned);
}

fn live() -> std::sync::MutexGuard<'static, HashMap<String, Live>> {
    LIVE.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

const SIGN_IN: &str = "Sign in to the sync server to use its shared boards.";

/// A session on a sync server: what AVA sends it instead of a GitHub token.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncSession {
    pub token: String,
    /// The GitHub account it is for.
    pub login: String,
}

/// A server's address as sessions are kept by: no trailing slash.
fn server_key(server: &str) -> String {
    server.trim().trim_end_matches('/').to_owned()
}

/// Runs `f` on the sessions, read from `sync-sessions.json` the first time.
fn with_sessions<T>(f: impl FnOnce(&mut HashMap<String, SyncSession>) -> T) -> T {
    let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    let sessions = sessions.get_or_insert_with(|| {
        SESSIONS_FILE
            .get()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    });
    f(sessions)
}

/// Writes the sessions to `sync-sessions.json`, readable by the user alone. Without a file (the tests), they stay in
/// memory.
fn save_sessions(sessions: &HashMap<String, SyncSession>) {
    if let Some(path) = SESSIONS_FILE.get()
        && let Err(e) = write_private(path, &serde_json::to_vec_pretty(sessions).unwrap_or_default())
    {
        eprintln!("ava sync: could not save {}: {e}", path.display());
    }
}

/// Writes a file only its owner reads (0600): a temporary one, then renamed over, so a crash never leaves half a file.
fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    #[cfg(unix)]
    use std::os::unix::fs::OpenOptionsExt;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&tmp, path)
}

/// The session on `server`, if AVA has one.
fn session_of(server: &str) -> Option<SyncSession> {
    with_sessions(|sessions| sessions.get(&server_key(server)).cloned())
}

fn remember_session(server: &str, session: SyncSession) {
    with_sessions(|sessions| {
        sessions.insert(server_key(server), session);
        save_sessions(sessions);
    });
}

/// Forgets the session on `server`; with `token`, only while it is still that one (the server refused it, and a new
/// sign-in may have replaced it meanwhile).
fn forget_session(server: &str, token: Option<&str>) {
    with_sessions(|sessions| {
        let key = server_key(server);
        if sessions.get(&key).is_some_and(|s| token.is_none_or(|t| s.token == t)) {
            sessions.remove(&key);
            save_sessions(sessions);
        }
    });
}

/// What to send `server`: AVA's session on it. Never the person's GitHub token.
fn token(server: &str) -> Result<String> {
    if let Some(session) = session_of(server) {
        return Ok(session.token);
    }
    if let Some(token) = TOKEN_OVERRIDE.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        return Ok(token);
    }
    // Development builds only: a release never reads it.
    #[cfg(debug_assertions)]
    if let Ok(token) = std::env::var("AVA_SYNC_TOKEN")
        && !token.trim().is_empty()
    {
        return Ok(token.trim().to_owned());
    }
    Err(SIGN_IN.to_owned())
}

struct HttpError {
    status: u16,
    body: Value,
}

impl HttpError {
    /// The server is closed to this account (not on its allowlist): not the same as leaving the project.
    fn not_allowed(&self) -> bool {
        self.status == 403 && self.body["code"] == "not-allowed"
    }

    fn message(&self) -> String {
        match self.body["error"].as_str() {
            Some(error) => error.to_owned(),
            None if self.status == 401 => SIGN_IN.to_owned(),
            None if self.status == 0 => "The sync server is out of reach.".to_owned(),
            None => format!("The sync server answered {}.", self.status),
        }
    }
}

fn client(timeout: Option<Duration>) -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent("AVA-Code")
        .connect_timeout(Duration::from_secs(5))
        .timeout(timeout)
        .build()
        .unwrap_or_default()
}

fn http(
    method: reqwest::Method,
    server: &str,
    path: &str,
    body: Option<Value>,
) -> std::result::Result<Value, HttpError> {
    let token = token(server).map_err(|e| HttpError {
        status: 401,
        body: json!({ "error": e }),
    })?;
    let url = format!("{}{path}", server.trim_end_matches('/'));
    let mut request = client(Some(Duration::from_secs(20)))
        .request(method, url)
        .bearer_auth(&token);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().map_err(|_| HttpError {
        status: 0,
        body: Value::Null,
    })?;
    let status = response.status().as_u16();
    if status == 401 {
        forget_session(server, Some(&token));
    }
    let body: Value = response.json().unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        Ok(body)
    } else {
        Err(HttpError { status, body })
    }
}

/// Refuses writes to a shared board that is offline or that the user only views.
pub(crate) fn check_writable(project: &Project) -> Result<()> {
    if project.shared.is_none() {
        return Ok(());
    }
    let map = live();
    let state = map.get(&project.id).map(|l| &l.state);
    match state {
        Some(s) if s.online && s.role.as_deref() == Some("viewer") => Err(format!(
            "You view {}'s shared board: only its members change it.",
            project.name
        )),
        Some(s) if s.online => Ok(()),
        _ => Err(format!(
            "{}'s shared board is offline: it is read-only until AVA reaches its sync server again.",
            project.name
        )),
    }
}

/// Starts the sync thread.
pub fn start(app: AppHandle) {
    let _ = SESSIONS_FILE.set(app.store().dir().join("sync-sessions.json"));
    #[cfg(debug_assertions)]
    if std::env::var("AVA_SYNC_TOKEN").is_ok_and(|t| !t.trim().is_empty()) {
        eprintln!("ava sync: AVA_SYNC_TOKEN is set, the shared boards use it on servers AVA has no session on");
    }
    let (tx, rx) = mpsc::channel();
    let reporter = app.clone();
    std::thread::spawn(move || run(app, tx, rx));
    std::thread::spawn(move || report_usage(&reporter));
}

/// How often AVA sends the sync servers its agents' usage, and how many days back each report goes (resent whole: the
/// server keeps the highest figure of each day, so a report never counts twice).
const USAGE_EVERY: Duration = Duration::from_secs(3600);
const USAGE_DAYS: u32 = 35;

/// Sends each shared project's agent usage to its server, when the server collects it: at launch, then hourly.
fn report_usage(app: &AppHandle) {
    std::thread::sleep(Duration::from_secs(90));
    loop {
        send_usage(app);
        std::thread::sleep(USAGE_EVERY);
    }
}

fn send_usage(app: &AppHandle) {
    let collecting: HashSet<String> = live()
        .iter()
        .filter(|(_, l)| l.state.online && l.state.collects_usage)
        .map(|(id, _)| id.clone())
        .collect();
    if collecting.is_empty() {
        return;
    }
    let (targets, accounts) = app.store().read(|d| {
        let targets: Vec<(String, SharedLink, Vec<String>)> = d
            .projects
            .iter()
            .filter(|p| collecting.contains(&p.id))
            .filter_map(|p| {
                let link = p.shared.clone()?;
                let folders = p
                    .path
                    .iter()
                    .cloned()
                    .chain(p.services.iter().filter_map(|s| s.path.clone()))
                    .chain(p.sessions.iter().map(|s| s.path.clone()))
                    .collect();
                Some((p.id.clone(), link, folders))
            })
            .collect();
        (targets, d.settings.agent_accounts.clone())
    });
    let sources = crate::agents::usage_sources(&accounts);
    let folders: Vec<(String, Vec<String>)> = targets
        .iter()
        .map(|(id, _, folders)| (id.clone(), folders.clone()))
        .collect();
    let usage = app.state::<crate::usage::UsageState>().inner().clone();
    let mut days = usage.project_days(&sources, &folders, USAGE_DAYS);
    let device = device_id();
    for (id, link, _) in targets {
        let Some(rows) = days.remove(&id) else {
            continue;
        };
        let path = format!("/projects/{}/usage", link.id);
        let _ = http(
            reqwest::Method::PUT,
            &link.server,
            &path,
            Some(json!({ "device": device, "days": rows })),
        );
    }
}

/// This Mac, as the sync server tells its reports apart: a hash of its hardware UUID (else of its name), never the
/// UUID itself.
fn device_id() -> String {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| {
        use sha2::{Digest, Sha256};
        let uuid = std::process::Command::new("ioreg")
            .args(["-rd1", "-c", "IOPlatformExpertDevice"])
            .output()
            .ok()
            .and_then(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .find(|l| l.contains("IOPlatformUUID"))
                    .and_then(|l| l.split('"').nth(3).map(str::to_owned))
            });
        let seed = uuid.unwrap_or_else(|| {
            std::process::Command::new("hostname")
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                .unwrap_or_default()
        });
        Sha256::digest(format!("ava-device:{seed}").as_bytes())
            .iter()
            .take(12)
            .map(|b| format!("{b:02x}"))
            .collect()
    })
    .clone()
}

fn run<H: Host>(app: H, tx: Sender<Msg>, rx: Receiver<Msg>) {
    let mut last_heartbeat = Instant::now();
    let mut last_join_poll = Instant::now() - JOIN_POLL;
    loop {
        // Apply what the server said, then push what changed here.
        if let Ok(msg) = rx.recv_timeout(Duration::from_millis(700)) {
            handle(&app, msg);
            while let Ok(msg) = rx.try_recv() {
                handle(&app, msg);
            }
        }
        let shared: Vec<(String, SharedLink)> = app.store().read(|d| {
            d.projects
                .iter()
                .filter_map(|p| p.shared.clone().map(|s| (p.id.clone(), s)))
                .collect()
        });
        for (id, link) in &shared {
            let start_listening = {
                let mut map = live();
                let entry = map.entry(id.clone()).or_default();
                entry.state.link = link.url();
                if entry.mirror.is_empty() && !entry.synced {
                    // The server's tasks as last seen, so edits made before AVA quit are still sent.
                    (entry.mirror, entry.order) = load_mirror(&app.store().dir(), id);
                }
                let gone = entry.gone_until.is_some_and(|until| Instant::now() < until);
                !gone && !std::mem::replace(&mut entry.listening, true)
            };
            if start_listening {
                let (app, tx, id, link) = (app.clone(), tx.clone(), id.clone(), link.clone());
                std::thread::spawn(move || listen(app, tx, id, link));
            }
            push(&app, id, link);
        }
        live().retain(|id, _| shared.iter().any(|(s, _)| s == id));
        if last_heartbeat.elapsed() >= HEARTBEAT {
            last_heartbeat = Instant::now();
            heartbeat(&app, &shared);
        }
        if last_join_poll.elapsed() >= JOIN_POLL {
            last_join_poll = Instant::now();
            poll_joins(&app);
        }
    }
}

/// Listens to one shared project's events, fetching the whole project each time it (re)connects.
fn listen<H: Host>(app: H, tx: Sender<Msg>, id: String, link: SharedLink) {
    let mut wait = Duration::from_secs(1);
    loop {
        let still_shared = app.store().read(|d| {
            d.projects
                .iter()
                .any(|p| p.id == id && p.shared.as_ref() == Some(&link))
        });
        if !still_shared {
            break;
        }
        // Subscribe first, then fetch the project: nothing said in between is missed.
        let url = format!("{}/projects/{}/events", link.server.trim_end_matches('/'), link.id);
        let stream = token(&link.server).ok().and_then(|token| subscribe(&url, &token));
        match http(
            reqwest::Method::GET,
            &link.server,
            &format!("/projects/{}", link.id),
            None,
        ) {
            Ok(snapshot) => {
                let _ = tx.send(Msg::Snapshot(id.clone(), snapshot));
                wait = Duration::from_secs(1);
            }
            Err(e) if e.status == 403 && !e.not_allowed() => {
                let _ = tx.send(Msg::Removed(id.clone()));
                break;
            }
            // No session, or it ended: tried again as soon as a sign-in gives a new one.
            Err(e) if e.status == 401 => {
                let refused = token(&link.server).ok();
                let _ = tx.send(Msg::SignIn(id.clone(), server_key(&link.server)));
                let until = Instant::now() + Duration::from_secs(30);
                while Instant::now() < until && token(&link.server).ok() == refused {
                    std::thread::sleep(Duration::from_millis(500));
                }
                continue;
            }
            // Closed to this account, or no longer there: asked again every few minutes.
            Err(e) if e.status == 404 || e.not_allowed() => {
                let _ = tx.send(Msg::Gone(id.clone(), e.message()));
                break;
            }
            Err(e) => {
                let _ = tx.send(Msg::Offline(id.clone(), e.message()));
                std::thread::sleep(wait);
                wait = (wait * 2).min(Duration::from_secs(30));
                continue;
            }
        }
        if let Some(stream) = stream {
            read_events(stream, |event| {
                let _ = tx.send(Msg::Event(id.clone(), event));
            });
        }
        let _ = tx.send(Msg::Offline(id.clone(), "Reconnecting to the sync server…".into()));
        std::thread::sleep(Duration::from_secs(1));
    }
    if let Some(entry) = live().get_mut(&id) {
        entry.listening = false;
    }
}

/// Opens a project's event stream. Async reqwest, for a timeout on each read: the server says something at least every
/// 20 seconds, so a minute of silence is a dead connection.
fn subscribe(url: &str, token: &str) -> Option<reqwest::Response> {
    let client = reqwest::Client::builder()
        .user_agent("AVA-Code")
        .connect_timeout(Duration::from_secs(5))
        .tcp_keepalive(Duration::from_secs(30))
        .build()
        .ok()?;
    let request = client.get(url).bearer_auth(token);
    tauri::async_runtime::block_on(async move { request.send().await.ok() }).filter(|r| r.status().is_success())
}

const SILENCE: Duration = Duration::from_secs(60);

/// Reads server-sent events until the stream ends, fails or stays silent too long.
fn read_events(mut stream: reqwest::Response, mut on_event: impl FnMut(Value)) {
    let mut buffer: Vec<u8> = Vec::new();
    loop {
        let chunk = tauri::async_runtime::block_on(async { tokio::time::timeout(SILENCE, stream.chunk()).await });
        let Ok(Ok(Some(bytes))) = chunk else { return };
        buffer.extend_from_slice(&bytes);
        for event in take_events(&mut buffer) {
            on_event(event);
        }
    }
}

/// The events in the whole lines received so far; the rest waits for more bytes. Lines are decoded whole, so a
/// character split across two network chunks stays intact.
fn take_events(buffer: &mut Vec<u8>) -> Vec<Value> {
    let mut events = Vec::new();
    while let Some(end) = buffer.iter().position(|&b| b == b'\n') {
        let line: Vec<u8> = buffer.drain(..=end).collect();
        let line = String::from_utf8_lossy(&line);
        if let Some(data) = line.trim_end().strip_prefix("data:")
            && let Ok(event) = serde_json::from_str::<Value>(data.trim())
        {
            events.push(event);
        }
    }
    events
}

/// Where a project's mirror is kept between launches.
fn mirror_path(dir: &std::path::Path, project_id: &str) -> std::path::PathBuf {
    dir.join("sync-mirror").join(format!("{project_id}.json"))
}

fn load_mirror(dir: &std::path::Path, project_id: &str) -> (HashMap<String, Value>, Vec<String>) {
    let saved: Value = std::fs::read(mirror_path(dir, project_id))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let mirror = serde_json::from_value(saved["tasks"].clone()).unwrap_or_default();
    let order = serde_json::from_value(saved["order"].clone()).unwrap_or_default();
    (mirror, order)
}

/// Writes the project's mirror to disk.
fn save_mirror(app: &impl Host, project_id: &str) {
    let saved = live()
        .get(project_id)
        .map(|l| json!({ "tasks": l.mirror, "order": l.order }));
    let Some(saved) = saved else { return };
    let path = mirror_path(&app.store().dir(), project_id);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // Written whole then renamed, so a crash never leaves half a mirror.
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, saved.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn changed(app: &impl Host, project_id: &str) {
    app.emit_json("shared-changed", json!(project_id));
}

fn handle(app: &impl Host, msg: Msg) {
    // Whatever the server said may change what there is to send: the next push diffs again.
    let (Msg::Snapshot(id, _)
    | Msg::Event(id, _)
    | Msg::Offline(id, _)
    | Msg::Gone(id, _)
    | Msg::Removed(id)
    | Msg::SignIn(id, _)) = &msg;
    if let Some(entry) = live().get_mut(id) {
        entry.pushed = None;
    }
    match msg {
        Msg::Snapshot(id, snapshot) => apply_snapshot(app, &id, &snapshot),
        Msg::Event(id, event) => apply_event(app, &id, &event),
        Msg::Offline(id, error) => {
            let mut map = live();
            let entry = map.entry(id.clone()).or_default();
            entry.state.online = false;
            entry.state.error = Some(error);
            // A request went with a session and failed otherwise: the sign-in is done.
            entry.state.sign_in = None;
            drop(map);
            changed(app, &id);
        }
        Msg::Removed(id) => {
            live().remove(&id);
            let _ = std::fs::remove_file(mirror_path(&app.store().dir(), &id));
            let removed = app.store().write(|d| {
                d.projects.retain(|p| p.id != id);
                Ok(())
            });
            if removed.is_ok() {
                app.emit_json("shared-removed", json!(id));
            }
        }
        Msg::SignIn(id, server) => {
            let mut map = live();
            let entry = map.entry(id.clone()).or_default();
            entry.state.online = false;
            entry.state.error = Some(format!("Sign in to {} to sync this board.", host_of(&server)));
            entry.state.sign_in = Some(server);
            drop(map);
            changed(app, &id);
        }
        Msg::Gone(id, error) => {
            let mut map = live();
            let entry = map.entry(id.clone()).or_default();
            entry.state.online = false;
            entry.state.role = None;
            entry.state.error = Some(error);
            // Asked again every few minutes, in case the server comes back with it.
            entry.gone_until = Some(Instant::now() + GONE_RETRY);
            drop(map);
            changed(app, &id);
        }
    }
}

/// A task as `Task` reads and writes it, so two versions compare equal when they mean the same.
fn normalize(value: &Value) -> Option<Value> {
    let task: Task = serde_json::from_value(value.clone()).ok()?;
    serde_json::to_value(task).ok()
}

/// Each field: ours when we changed it since `base`, else theirs.
fn three_way(base: &Value, ours: &Value, theirs: &Value) -> Value {
    let (Some(base), Some(ours), Some(theirs)) = (base.as_object(), ours.as_object(), theirs.as_object()) else {
        return theirs.clone();
    };
    let mut out = theirs.clone();
    for (key, value) in ours {
        if base.get(key) != Some(value) {
            out.insert(key.clone(), value.clone());
        }
    }
    Value::Object(out)
}

/// The task fields each member keeps for themselves, never sent: services are each one's own, and assignees are ids
/// of this copy's people and bots (`you` is whoever reads it), which mean nothing on a teammate's AVA. Who works on a
/// shared task is its claim.
const OWN_FIELDS: [&str; 3] = ["serviceId", "serviceIds", "assignees"];

/// A merged task with the local task's own fields: the server's version never has them, so a merge alone would drop
/// them.
fn with_own(mut merged: Value, local: &Value) -> Value {
    if let Some(out) = merged.as_object_mut() {
        for key in OWN_FIELDS {
            match local.get(key) {
                Some(value) => out.insert(key.to_owned(), value.clone()),
                None => out.remove(key),
            };
        }
    }
    merged
}

/// Replaces the project's tasks, emitting the change. Services this copy does not have (another member's) are dropped.
fn write_tasks(app: &impl Host, project_id: &str, f: impl FnOnce(&mut Vec<Task>)) {
    let store = app.store();
    let project = store.write(|d| {
        let project = d.projects.iter_mut().find(|p| p.id == project_id).ok_or("gone")?;
        f(&mut project.tasks);
        let known: Vec<String> = project.services.iter().map(|s| s.id.clone()).collect();
        for task in &mut project.tasks {
            task.service_ids.retain(|id| known.contains(id));
            task.service_id = task.service_ids.first().cloned();
        }
        Ok(project.clone())
    });
    if let Ok(project) = project {
        app.emit_json("project-changed", json!(&project));
    }
}

fn to_task(value: &Value) -> Option<Task> {
    serde_json::from_value(value.clone()).ok()
}

fn apply_snapshot(app: &impl Host, id: &str, snapshot: &Value) {
    let server: Vec<Value> = snapshot["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(normalize)
        .collect();
    let order: Vec<String> = snapshot["order"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    let old_mirror = {
        let mut map = live();
        let entry = map.entry(id.to_owned()).or_default();
        show_refused(entry);
        let s = &mut entry.state;
        s.synced = true;
        s.online = true;
        s.sign_in = None;
        s.login = snapshot["login"].as_str().map(str::to_owned);
        s.role = snapshot["role"].as_str().map(str::to_owned);
        s.auto_accept = snapshot["autoAccept"].as_bool().unwrap_or(false);
        s.members = snapshot["members"].as_array().cloned().unwrap_or_default();
        s.requests = snapshot["requests"].as_array().cloned().unwrap_or_default();
        s.claims = snapshot["claims"].as_array().cloned().unwrap_or_default();
        s.collects_usage = snapshot["collectsUsage"].as_bool().unwrap_or(false);
        let old = std::mem::take(&mut entry.mirror);
        entry.mirror = server
            .iter()
            .filter_map(|t| Some((t["id"].as_str()?.to_owned(), t.clone())))
            .collect();
        entry.order = order.clone();
        entry.synced = true;
        entry.gone_until = None;
        old
    };
    write_tasks(app, id, |tasks| {
        let local: HashMap<String, Value> = tasks
            .iter()
            .filter_map(|t| Some((t.id.clone(), serde_json::to_value(t).ok()?)))
            .collect();
        let mut merged: Vec<Task> = Vec::new();
        for theirs in &server {
            let Some(task_id) = theirs["id"].as_str() else { continue };
            let value = match (old_mirror.get(task_id), local.get(task_id)) {
                (Some(base), Some(ours)) => with_own(three_way(base, ours, theirs), ours),
                (None, Some(ours)) => with_own(theirs.clone(), ours),
                // Deleted here and not sent yet: the delete goes with the next push, unless the server changed the
                // task meanwhile.
                (Some(base), None) if base == theirs => continue,
                _ => theirs.clone(),
            };
            if let Some(task) = to_task(&value) {
                merged.push(task);
            }
        }
        // Local tasks the server does not have: new here (sent next), or deleted there since the last snapshot.
        for task in tasks.iter() {
            if !server.iter().any(|t| t["id"] == json!(task.id)) && !old_mirror.contains_key(&task.id) {
                merged.push(task.clone());
            }
        }
        sort_by_order(&mut merged, &order);
        *tasks = merged;
    });
    // After the store: a crash in between then looks like edits made here, which equal the server's.
    save_mirror(app, id);
    changed(app, id);
}

fn sort_by_order(tasks: &mut [Task], order: &[String]) {
    let rank = |id: &str| order.iter().position(|o| o == id).unwrap_or(usize::MAX);
    tasks.sort_by_key(|t| rank(&t.id));
}

fn apply_event(app: &impl Host, id: &str, event: &Value) {
    match event["kind"].as_str() {
        Some("task") => {
            let Some(theirs) = normalize(&event["task"]) else {
                return;
            };
            let Some(task_id) = theirs["id"].as_str().map(str::to_owned) else {
                return;
            };
            let base = live()
                .get_mut(id)
                .and_then(|entry| entry.mirror.insert(task_id.clone(), theirs.clone()));
            write_tasks(app, id, |tasks| match tasks.iter_mut().find(|t| t.id == task_id) {
                Some(task) => {
                    let ours = serde_json::to_value(&*task).unwrap_or_default();
                    let value = base.map_or_else(|| theirs.clone(), |base| three_way(&base, &ours, &theirs));
                    if let Some(merged) = to_task(&with_own(value, &ours)) {
                        *task = merged;
                    }
                }
                None => {
                    if let Some(task) = to_task(&theirs) {
                        tasks.push(task);
                    }
                }
            });
            save_mirror(app, id);
        }
        Some("deleted") => {
            let Some(task_id) = event["id"].as_str().map(str::to_owned) else {
                return;
            };
            if let Some(entry) = live().get_mut(id) {
                entry.mirror.remove(&task_id);
            }
            write_tasks(app, id, |tasks| tasks.retain(|t| t.id != task_id));
            save_mirror(app, id);
        }
        Some("order") => {
            let order: Vec<String> = serde_json::from_value(event["order"].clone()).unwrap_or_default();
            if let Some(entry) = live().get_mut(id) {
                entry.order = order.clone();
            }
            write_tasks(app, id, |tasks| sort_by_order(tasks, &order));
            save_mirror(app, id);
        }
        Some("claims") => {
            if let Some(entry) = live().get_mut(id) {
                entry.state.claims = event["claims"].as_array().cloned().unwrap_or_default();
            }
            changed(app, id);
        }
        // Members or requests changed: fetch the whole project again.
        _ => {
            let link = app
                .store()
                .read(|d| d.projects.iter().find(|p| p.id == id).and_then(|p| p.shared.clone()));
            if let Some(link) = link {
                match http(
                    reqwest::Method::GET,
                    &link.server,
                    &format!("/projects/{}", link.id),
                    None,
                ) {
                    Ok(snapshot) => apply_snapshot(app, id, &snapshot),
                    Err(e) if e.status == 403 && !e.not_allowed() => handle(app, Msg::Removed(id.to_owned())),
                    Err(e) if e.status == 404 || e.not_allowed() => {
                        handle(app, Msg::Gone(id.to_owned(), e.message()));
                    }
                    // Unreachable: the event stream notices and reconnects.
                    Err(_) => {}
                }
            }
        }
    }
}

/// Every kind of author or actor AVA writes in a task's comments and activity, as it writes them: the user, an agent
/// on the board's MCP server (`board::actor_of`), Hermes and the bots (`board::actor`, `bots::display_name`), people
/// added from a pull request (`assignees.rs`). A new kind goes in this list: a test proves the sync server takes each
/// once `real_authors` named it.
#[cfg(test)]
const LOCAL_AUTHORS: [&str; 13] = [
    crate::tasks::YOU,
    crate::tasks::AGENT,
    "agent/claude",
    "agent/codex",
    "agent/my-agent-2",
    "Hermes",
    "GitHub",
    "Code Reviewer",
    "Developer",
    "An agent",
    "You",
    "Réviseur ✨",
    "",
];

/// The name the server knows an author of this copy by: "you" is the GitHub login, "agent" `login/agent`,
/// "agent/claude" `login/claude`, the login and its agents stay, and any other name is one of the login's
/// ("GitHub" is `login/github`, "Code Reviewer" `login/code-reviewer`). The server writes what an older AVA sends as
/// is the same way (`attributed` in `apps/sync-server/src/db.rs`).
fn real_name(who: &str, login: &str) -> String {
    let own = {
        let (who, login) = (who.to_lowercase(), login.to_lowercase());
        who == login || who.strip_prefix(&login).is_some_and(|rest| rest.starts_with('/'))
    };
    match who {
        crate::tasks::YOU => login.to_owned(),
        crate::tasks::AGENT => format!("{login}/agent"),
        _ if own => who.to_owned(),
        _ => format!("{login}/{}", slug(who.strip_prefix("agent/").unwrap_or(who))),
    }
}

/// A name as a path segment: lowercase letters, digits and dashes.
fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    if slug.is_empty() { "agent" } else { slug }.to_owned()
}

/// Names the authors of the comments and activity entries the server does not have yet (`base`, its version of the
/// task) as it knows them (`real_name`), so every member sees who did what and the server takes them. Entries it has
/// (other members' among them) stay as they are: renamed, they would be new ones. The same tests as the server's: a
/// comment by its id, an activity entry by its whole text.
fn real_authors(fields: &mut Map<String, Value>, base: Option<&Value>, login: &str) {
    let rename = |who: &mut Value| *who = json!(real_name(who.as_str().unwrap_or_default(), login));
    let known = |key: &str| -> Vec<Value> { base.and_then(|b| b[key].as_array()).cloned().unwrap_or_default() };
    let comments = known("comments");
    if let Some(Value::Array(sent)) = fields.get_mut("comments") {
        for comment in sent {
            if comments
                .iter()
                .any(|c| c.get("id").is_some() && c.get("id") == comment.get("id"))
            {
                continue;
            }
            if let Some(author) = comment.get_mut("author") {
                rename(author);
            }
        }
    }
    let activity: Vec<String> = known("activity").iter().map(Value::to_string).collect();
    if let Some(Value::Array(sent)) = fields.get_mut("activity") {
        for entry in sent {
            if activity.contains(&entry.to_string()) {
                continue;
            }
            if let Some(actor) = entry.get_mut("actor") {
                rename(actor);
            }
        }
    }
}

/// What changed in a task since the server's version: the fields that differ, and the comments removed.
fn diff(base: Option<&Value>, ours: &Value) -> Map<String, Value> {
    let Some(ours) = ours.as_object() else {
        return Map::new();
    };
    let Some(base) = base.and_then(Value::as_object) else {
        let mut all = ours.clone();
        all.retain(|k, _| !OWN_FIELDS.contains(&k.as_str()));
        return all;
    };
    let mut fields: Map<String, Value> = ours
        .iter()
        .filter(|(k, v)| base.get(*k) != Some(*v) && !OWN_FIELDS.contains(&k.as_str()))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if fields.contains_key("comments") {
        let ids = |v: Option<&Value>| -> Vec<String> {
            v.and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|c| c["id"].as_str().map(str::to_owned))
                .collect()
        };
        let now = ids(ours.get("comments"));
        let removed: Vec<String> = ids(base.get("comments"))
            .into_iter()
            .filter(|id| !now.contains(id))
            .collect();
        if !removed.is_empty() {
            fields.insert("deletedComments".into(), json!(removed));
        }
    }
    fields
}

/// The largest change sent to the sync server: its requests stop at 2 MB (axum's default body limit).
const MAX_CHANGE_BYTES: usize = 2 * 1024 * 1024 - 4096;

/// Sends the board's local changes: changed and new tasks, deleted ones, the order.
fn push(app: &impl Host, id: &str, link: &SharedLink) {
    // Read before the tasks: a save in between only means one more diff next time.
    let generation = app.store().generation();
    let (login, mirror, order, refused) = {
        let map = live();
        let Some(entry) = map.get(id) else { return };
        let s = &entry.state;
        if !entry.synced || !s.online || s.role.as_deref().is_none_or(|r| r == "viewer") {
            return;
        }
        if entry.push_retry.is_some_and(|(at, _)| Instant::now() < at) {
            return;
        }
        // Nothing changed here or came from the server since the last whole push: nothing to send.
        if entry.pushed == Some(generation) {
            return;
        }
        (
            s.login.clone().unwrap_or_default(),
            entry.mirror.clone(),
            entry.order.clone(),
            entry.refused.clone(),
        )
    };
    // Refused changes still waiting: those of tasks that did not change since.
    let mut still_refused = BTreeMap::new();
    let local: Vec<Value> = app.store().read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == id)
            .map(|p| p.tasks.iter().filter_map(|t| serde_json::to_value(t).ok()).collect())
            .unwrap_or_default()
    });
    for ours in &local {
        let Some(task_id) = ours["id"].as_str() else { continue };
        let base = mirror.get(task_id);
        let mut fields = diff(base, ours);
        if fields.is_empty() {
            continue;
        }
        real_authors(&mut fields, base, &login);
        if let Some(refusal) = refused.get(task_id).filter(|(f, _)| *f == fields) {
            still_refused.insert(task_id.to_owned(), refusal.clone());
            continue;
        }
        let path = format!("/projects/{}/tasks/{task_id}", link.id);
        let body = json!({ "fields": fields });
        // Over the server's limit, a change is refused here: sent, the server would cut the connection mid-upload,
        // which looks like an outage and would hold back every other change.
        let sent = if body.to_string().len() > MAX_CHANGE_BYTES {
            Err(HttpError {
                status: 413,
                body: json!({ "error": "This change is larger than the sync server takes (2 MB)." }),
            })
        } else {
            http(reqwest::Method::PUT, &link.server, &path, Some(body))
        };
        match sent {
            Ok(answer) => {
                let Some(theirs) = normalize(&answer["task"]) else {
                    // Deleted on the server meanwhile.
                    write_tasks(app, id, |tasks| tasks.retain(|t| t.id != task_id));
                    continue;
                };
                if let Some(entry) = live().get_mut(id) {
                    entry.mirror.insert(task_id.to_owned(), theirs.clone());
                }
                write_tasks(app, id, |tasks| {
                    if let Some(task) = tasks.iter_mut().find(|t| t.id == task_id) {
                        let now = serde_json::to_value(&*task).unwrap_or_default();
                        if let Some(merged) = to_task(&with_own(three_way(ours, &now, &theirs), &now)) {
                            *task = merged;
                        }
                    }
                });
                save_mirror(app, id);
            }
            // Refused for good (a change the server will never take): kept here, the rest still goes.
            Err(e) if matches!(e.status, 400 | 409 | 413 | 422) => {
                let change = RefusedChange {
                    task_id: task_id.to_owned(),
                    title: ours["title"].as_str().unwrap_or_default().to_owned(),
                    fields: fields.keys().cloned().collect(),
                    why: e.message(),
                };
                eprintln!(
                    "ava sync: the server refused \"{}\" ({}): {}",
                    change.title,
                    change.fields.join(", "),
                    change.why
                );
                // Kept at once too, should a later step of this push fail.
                if let Some(entry) = live().get_mut(id) {
                    entry
                        .refused
                        .insert(task_id.to_owned(), (fields.clone(), change.clone()));
                }
                still_refused.insert(task_id.to_owned(), (fields, change));
            }
            Err(e) => return failed(app, id, &e),
        }
    }
    for task_id in mirror.keys() {
        if local.iter().any(|t| t["id"].as_str() == Some(task_id)) {
            continue;
        }
        let path = format!("/projects/{}/tasks/{task_id}", link.id);
        match http(reqwest::Method::DELETE, &link.server, &path, None) {
            Ok(_) => {
                if let Some(entry) = live().get_mut(id) {
                    entry.mirror.remove(task_id);
                }
                save_mirror(app, id);
            }
            Err(e) => return failed(app, id, &e),
        }
    }
    let ids: Vec<String> = local
        .iter()
        .filter_map(|t| t["id"].as_str().map(str::to_owned))
        .collect();
    if ids != order {
        let path = format!("/projects/{}/order", link.id);
        match http(reqwest::Method::PUT, &link.server, &path, Some(json!({ "order": ids }))) {
            Ok(_) => {
                if let Some(entry) = live().get_mut(id) {
                    entry.order = ids;
                }
                save_mirror(app, id);
            }
            Err(e) => return failed(app, id, &e),
        }
    }
    // Everything went, but what the server refused: a later failure starts its backoff afresh.
    let shown = {
        let mut map = live();
        let Some(entry) = map.get_mut(id) else { return };
        entry.push_retry = None;
        entry.refused = still_refused;
        entry.pushed = Some(generation);
        show_refused(entry)
    };
    if shown {
        changed(app, id);
    }
}

/// What the board says while the server refuses some of its changes: a line, and each change in the details. Returns
/// whether it changed.
fn show_refused(entry: &mut Live) -> bool {
    let refused: Vec<RefusedChange> = entry.refused.values().map(|(_, change)| change.clone()).collect();
    let error = refused.first().map(|first| match refused.len() {
        1 => format!("A change was refused by the sync server: {}", first.why),
        n => format!("{n} changes were refused by the sync server: {}", first.why),
    });
    let changed = entry.state.error != error || entry.state.refused != refused;
    entry.state.error = error;
    entry.state.refused = refused;
    changed
}

/// A push the server refused: a 403 or 404 may mean the role changed or the user was removed, so the project is
/// fetched again. Anything else (a timeout, a 5xx) is tried again later, waiting longer each time; the board stays
/// online, since its event stream says when the server is really gone.
fn failed(app: &impl Host, id: &str, e: &HttpError) {
    if e.status == 403 || e.status == 404 {
        apply_event(app, id, &json!({ "kind": "access" }));
        return;
    }
    if let Some(entry) = live().get_mut(id) {
        let wait = entry.push_retry.map_or(Duration::from_secs(1), |(_, wait)| {
            (wait * 2).min(Duration::from_secs(30))
        });
        entry.push_retry = Some((Instant::now() + wait, wait));
        entry.state.error = Some(format!("Changes wait to be sent: {}", e.message()));
    }
    changed(app, id);
}

/// Renews the claims of the sessions whose agents still run in each project: their branches.
fn heartbeat(app: &impl Host, shared: &[(String, SharedLink)]) {
    if shared.is_empty() {
        return;
    }
    let agents = running_agents();
    for (id, link) in shared {
        let sessions = project_branches(app, id, &agents);
        if sessions.is_empty() {
            continue;
        }
        let path = format!("/projects/{}/heartbeat", link.id);
        let _ = http(
            reqwest::Method::POST,
            &link.server,
            &path,
            Some(json!({ "sessions": sessions })),
        );
    }
}

/// The git branch a folder is on.
pub(crate) fn branch_of(folder: &str) -> Option<String> {
    let out = std::process::Command::new("git")
        .args(["-C", folder, "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()?;
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (out.status.success() && !branch.is_empty() && branch != "HEAD").then_some(branch)
}

/// The repository a folder belongs to, the same for all its worktrees: its git common dir.
fn repository_of(folder: &str) -> Option<std::path::PathBuf> {
    let out = std::process::Command::new("git")
        .args(["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output()
        .ok()?;
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (out.status.success() && !dir.is_empty()).then(|| std::fs::canonicalize(&dir).unwrap_or_else(|_| dir.into()))
}

/// The running agents: their repository and branch.
fn running_agents() -> Vec<(std::path::PathBuf, String)> {
    crate::status::agent_folders()
        .iter()
        .filter_map(|cwd| Some((repository_of(cwd)?, branch_of(cwd)?)))
        .collect()
}

/// The branches running agents are on in a project's repository (its folder or any of its worktrees).
fn project_branches(app: &impl Host, project_id: &str, agents: &[(std::path::PathBuf, String)]) -> Vec<String> {
    let folder = app.store().read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| p.path.clone())
    });
    let Some(repository) = folder.as_deref().and_then(repository_of) else {
        return Vec::new();
    };
    let mut branches: Vec<String> = agents
        .iter()
        .filter(|(repo, _)| *repo == repository)
        .map(|(_, branch)| branch.clone())
        .collect();
    branches.sort();
    branches.dedup();
    branches
}

/// An agent of a shared project ended: its claims on that branch are released, unless another of the user's agents
/// still runs on it. The server would free them after 15 minutes anyway.
pub(crate) fn agent_exited(app: &impl Host, project_id: &str, branch: &str) {
    let Some(link) = app.store().read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| p.shared.clone())
    }) else {
        return;
    };
    let (app, project_id, branch) = (app.clone(), project_id.to_owned(), branch.to_owned());
    std::thread::spawn(move || {
        // Let the process go first.
        std::thread::sleep(Duration::from_secs(1));
        if project_branches(&app, &project_id, &running_agents()).contains(&branch) {
            return;
        }
        release_branch(&link, &project_id, &branch);
    });
}

/// Releases the user's claims on a branch.
fn release_branch(link: &SharedLink, project_id: &str, branch: &str) -> usize {
    let held: Vec<String> = live()
        .get(project_id)
        .map(|l| {
            let me = l.state.login.clone().unwrap_or_default();
            l.state
                .claims
                .iter()
                .filter(|c| c["login"].as_str() == Some(me.as_str()) && c["session"].as_str() == Some(branch))
                .filter_map(|c| c["taskId"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    held.iter()
        .filter(|task| {
            let path = format!("/projects/{}/tasks/{task}/claim", link.id);
            http(reqwest::Method::DELETE, &link.server, &path, None).is_ok()
        })
        .count()
}

/// Checks the requests to join that wait for an answer; an approved one becomes a project.
fn poll_joins(app: &impl Host) {
    let pending = app.store().read(|d| d.settings.pending_joins.clone());
    for join in pending {
        let link = SharedLink {
            server: join.server.clone(),
            id: join.id.clone(),
        };
        match http(
            reqwest::Method::GET,
            &join.server,
            &format!("/projects/{}", join.id),
            None,
        ) {
            Ok(snapshot) => {
                if let Ok((project, warning)) = add_joined(app, &link, &snapshot) {
                    // Approved later, with no dialog open: the board says it.
                    if warning.is_some() {
                        live().entry(project.id.clone()).or_default().state.warning = warning;
                    }
                    app.emit_json("project-changed", json!(&project));
                    app.emit_json("shared-joined", json!(&project.id));
                }
            }
            Err(e) if e.status == 404 => drop_pending(app, &link),
            Err(_) => {}
        }
    }
}

fn drop_pending(app: &impl Host, link: &SharedLink) {
    let _ = app.store().write(|d| {
        d.settings
            .pending_joins
            .retain(|j| !(j.server == link.server && j.id == link.id));
        Ok(())
    });
}

fn repo_of(project: &Project) -> Option<String> {
    project.services.iter().find_map(|s| {
        s.repo
            .as_ref()
            .filter(|r| r.host == "github.com")
            .map(|r| r.path.clone())
    })
}

/// A local project on the same repository with a folder on this Mac: joining makes a git worktree of it.
fn local_copy(data: &Data, repo: &str) -> Option<(String, String)> {
    data.projects.iter().find_map(|p| {
        let same = p.shared.is_none() && repo_of(p).is_some_and(|r| r.eq_ignore_ascii_case(repo));
        same.then(|| p.path.clone().map(|path| (p.id.clone(), path))).flatten()
    })
}

/// Makes the joined project's folder: a worktree of the local copy next to it, `<folder>-shared`, on its own branch,
/// `<folder>-shared` as a branch name git takes (claims need a branch). Says why when git cannot.
fn worktree_of(folder: &str) -> std::result::Result<String, String> {
    let base = std::path::Path::new(folder);
    let name = base
        .file_name()
        .ok_or("The local copy has no folder name.")?
        .to_string_lossy()
        .into_owned();
    let slug = branch_slug(&name);
    let mut last = String::new();
    for i in 1..20 {
        let (folder_name, branch) = if i == 1 {
            (format!("{name}-shared"), format!("{slug}-shared"))
        } else {
            (format!("{name}-shared-{i}"), format!("{slug}-shared-{i}"))
        };
        let target = base.with_file_name(&folder_name);
        if target.exists() {
            continue;
        }
        let output = std::process::Command::new("git")
            .args(["-C", folder, "worktree", "add", "-b", &branch])
            .arg(&target)
            // English messages, to tell an existing branch from another failure.
            .env("LC_ALL", "C")
            .output()
            .map_err(|e| format!("AVA could not run git: {e}"))?;
        if output.status.success() {
            return Ok(target.to_string_lossy().into_owned());
        }
        last = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        // The branch exists already (an earlier join): the next name is tried.
        if !last.contains("exists") {
            break;
        }
    }
    Err(format!("AVA could not make the shared project's folder: {last}"))
}

/// A folder name as a branch name git takes: `My Project` → `my-project`.
fn branch_slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    if slug.is_empty() {
        "project".into()
    } else {
        slug.to_owned()
    }
}

/// Adds the shared project once its owners let us in; its tasks come with the first snapshot. Also says why it has no
/// folder, when git could not make one.
fn add_joined(app: &impl Host, link: &SharedLink, snapshot: &Value) -> Result<(Project, Option<String>)> {
    let store = app.store();
    if let Some(existing) = store.read(|d| d.projects.iter().find(|p| p.shared.as_ref() == Some(link)).cloned()) {
        drop_pending(app, link);
        return Ok((existing, None));
    }
    let name = snapshot["name"].as_str().unwrap_or("Shared project").to_owned();
    let repo = snapshot["repo"].as_str().map(str::to_owned);
    let (folder, warning) = match repo.as_deref().and_then(|repo| store.read(|d| local_copy(d, repo))) {
        Some((_, path)) => match worktree_of(&path) {
            Ok(folder) => (Some(folder), None),
            Err(why) => (None, Some(why)),
        },
        None => (None, None),
    };
    let mut project = crate::projects::new_project(store, name, folder)?;
    project = store.write(|d| {
        d.settings
            .pending_joins
            .retain(|j| !(j.server == link.server && j.id == link.id));
        let p = crate::projects::find(d, &project.id)?;
        p.shared = Some(link.clone());
        if let Some(repo) = &repo
            && let Ok(parsed) = crate::repo::parse(&format!("https://github.com/{repo}"))
        {
            p.services.push(crate::store::Service {
                extra: Default::default(),
                id: uuid::Uuid::new_v4().to_string(),
                name: repo.rsplit('/').next().unwrap_or(repo).to_owned(),
                repo: Some(parsed),
                created_at: crate::projects::now(),
                parent_id: None,
                path: None,
                manifest: None,
                workspace: None,
                inspected_at: None,
                icon: None,
                folder: None,
            });
        }
        Ok(p.clone())
    })?;
    Ok((project, warning))
}

/// Parses a share link, `https://server/join/<id>`.
fn parse_link(link: &str) -> Result<SharedLink> {
    let link = link.trim();
    let (server, id) = link
        .rsplit_once("/join/")
        .ok_or("Paste the link a teammate shared: it ends with /join/ and the project's id.")?;
    let id = id.trim_matches('/').to_owned();
    if !(server.starts_with("http://") || server.starts_with("https://")) || id.is_empty() {
        return Err("This is not a shared project's link.".into());
    }
    Ok(SharedLink {
        server: server.to_owned(),
        id,
    })
}

// --- Commands ---

/// The UI's view of a shared project.
#[tauri::command]
pub fn shared_state(store: State<'_, Store>, project_id: String) -> Option<SharedState> {
    let link = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| p.shared.clone())
    })?;
    let state = live().get(&project_id).map(|l| l.state.clone());
    // Not synced yet: connecting.
    Some(state.unwrap_or_else(|| SharedState {
        link: link.url(),
        ..Default::default()
    }))
}

/// The server new shared projects go to.
#[tauri::command]
pub fn sharing_server(app: AppHandle) -> String {
    app.server()
}

/// `https://sync.example.com/` → `sync.example.com`.
fn host_of(server: &str) -> String {
    let rest = server.split_once("://").map_or(server, |(_, rest)| rest);
    rest.split('/').next().unwrap_or(rest).to_owned()
}

/// A sign-in to a sync server under way: the code to enter on GitHub, where, and the server's handle to follow it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDevice {
    pub handle: String,
    pub user_code: String,
    pub verification_uri: String,
    /// Seconds between two polls.
    pub interval: u64,
}

/// A call to a server's sign-in routes, which take no session.
fn auth_call(server: &str, path: &str, body: Value) -> Result<Value> {
    let response = client(Some(Duration::from_secs(20)))
        .post(format!("{}{path}", server_key(server)))
        .json(&body)
        .send()
        .map_err(|_| "The sync server is out of reach.".to_owned())?;
    let status = response.status().as_u16();
    let body: Value = response.json().unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(body);
    }
    Err(HttpError { status, body }.message())
}

/// Starts signing in to `server`: GitHub's device flow, through the server.
pub(crate) fn begin_sign_in(server: &str) -> Result<SyncDevice> {
    let answer = auth_call(server, "/auth/device", json!({}))?;
    serde_json::from_value(answer).map_err(|_| {
        "This sync server cannot sign you in: it may be older than this AVA, ask whoever runs it to update it."
            .to_owned()
    })
}

/// Asks `server` how the sign-in went: the login once done (the session is kept), `None` while GitHub waits.
pub(crate) fn poll_sign_in(server: &str, handle: &str) -> Result<Option<String>> {
    let answer = auth_call(server, "/auth/poll", json!({ "handle": handle }))?;
    if answer["status"] != "done" {
        return Ok(None);
    }
    let (Some(token), Some(login)) = (answer["token"].as_str(), answer["login"].as_str()) else {
        return Err("The sync server answered no session.".to_owned());
    };
    remember_session(
        server,
        SyncSession {
            token: token.to_owned(),
            login: login.to_owned(),
        },
    );
    Ok(Some(login.to_owned()))
}

#[tauri::command]
pub async fn sync_sign_in(server: String) -> Result<SyncDevice> {
    tauri::async_runtime::spawn_blocking(move || begin_sign_in(&server))
        .await
        .map_err(|e| e.to_string())?
}

/// One poll of a sign-in: the login once GitHub approved, `null` while it waits. The boards waiting for this server
/// reconnect at once.
#[tauri::command]
pub async fn sync_sign_in_poll(server: String, handle: String) -> Result<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || poll_sign_in(&server, &handle))
        .await
        .map_err(|e| e.to_string())?
}

/// The GitHub account AVA is signed in to `server` as, if any.
#[tauri::command]
pub fn sync_session(server: String) -> Option<String> {
    session_of(&server).map(|s| s.login)
}

/// Signs out of `server`: the server ends the session, and AVA forgets it either way.
#[tauri::command]
pub async fn sync_sign_out(server: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        if session_of(&server).is_some() {
            let _ = http(reqwest::Method::POST, &server, "/auth/signout", None);
        }
        forget_session(&server, None);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Shares a local project: its board moves to the sync server, with the user as its owner.
#[tauri::command]
pub async fn share_project(app: AppHandle, project_id: String, server: Option<String>) -> Result<Project> {
    tauri::async_runtime::spawn_blocking(move || share(&app, project_id, server))
        .await
        .map_err(|e| e.to_string())?
}

/// Shares a project on `server`, or on the one in the settings.
pub(crate) fn share(app: &impl Host, project_id: String, server: Option<String>) -> Result<Project> {
    let store = app.store();
    let project = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned());
    let project = project.ok_or("This project is gone.")?;
    if project.shared.is_some() {
        return Ok(project);
    }
    let server = server
        .map(|s| s.trim().trim_end_matches('/').to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| app.server());
    if !server.starts_with("http://") && !server.starts_with("https://") {
        return Err("The sync server's address starts with https://.".into());
    }
    let login = http(reqwest::Method::GET, &server, "/projects?repo=-", None).map_err(|e| e.message())?["login"]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let tasks: Vec<Value> = project
        .tasks
        .iter()
        .filter_map(|t| {
            let mut fields = serde_json::to_value(t).ok()?.as_object()?.clone();
            fields.retain(|k, _| !OWN_FIELDS.contains(&k.as_str()));
            real_authors(&mut fields, None, &login);
            Some(Value::Object(fields))
        })
        .collect();
    let order: Vec<&str> = project.tasks.iter().map(|t| t.id.as_str()).collect();
    let created = http(
        reqwest::Method::POST,
        &server,
        "/projects",
        Some(json!({ "name": project.name, "repo": repo_of(&project), "tasks": tasks, "order": order })),
    )
    .map_err(|e| e.message())?;
    let id = created["id"]
        .as_str()
        .ok_or("The sync server did not create the project.")?;
    let project = store.write(|d| {
        let p = crate::projects::find(d, &project_id)?;
        p.shared = Some(SharedLink {
            server: server.clone(),
            id: id.to_owned(),
        });
        Ok(p.clone())
    })?;
    app.emit_json("project-changed", json!(&project));
    Ok(project)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinResult {
    /// `joined`, or `requested` while the owners decide.
    access: String,
    project: Option<Project>,
    /// A local project on the same repository, whose open tasks may be copied to the shared board.
    local_copy: Option<LocalCopy>,
    /// Why the project came without a folder, when git could not make one.
    warning: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCopy {
    project_id: String,
    name: String,
    open_tasks: usize,
}

/// Joins a shared project from its link: at once when already a member (or auto-accepted), else the request waits for
/// the owners and AVA checks on it.
#[tauri::command]
pub async fn join_shared(app: AppHandle, link: String) -> Result<JoinResult> {
    tauri::async_runtime::spawn_blocking(move || join(&app, link))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn join(app: &impl Host, link: String) -> Result<JoinResult> {
    let link = parse_link(&link)?;
    let path = format!("/projects/{}", link.id);
    let snapshot = match http(reqwest::Method::GET, &link.server, &path, None) {
        Ok(snapshot) => Some(snapshot),
        Err(e) if e.status == 403 => {
            let asked = http(reqwest::Method::POST, &link.server, &format!("{path}/requests"), None)
                .map_err(|e| e.message())?;
            if asked["access"] == "requested" {
                None
            } else {
                Some(http(reqwest::Method::GET, &link.server, &path, None).map_err(|e| e.message())?)
            }
        }
        Err(e) => return Err(e.message()),
    };
    let store = app.store();
    let Some(snapshot) = snapshot else {
        store.write(|d| {
            let pending = &mut d.settings.pending_joins;
            if !pending.iter().any(|j| j.server == link.server && j.id == link.id) {
                pending.push(PendingJoin {
                    server: link.server.clone(),
                    id: link.id.clone(),
                    at: crate::projects::now(),
                });
            }
            Ok(())
        })?;
        return Ok(JoinResult {
            access: "requested".into(),
            project: None,
            local_copy: None,
            warning: None,
        });
    };
    let local_copy = snapshot["repo"].as_str().and_then(|repo| {
        store.read(|d| {
            let (id, _) = local_copy(d, repo)?;
            let p = d.projects.iter().find(|p| p.id == id)?;
            Some(LocalCopy {
                project_id: p.id.clone(),
                name: p.name.clone(),
                open_tasks: p.tasks.iter().filter(|t| is_open(t)).count(),
            })
        })
    });
    let (project, warning) = add_joined(app, &link, &snapshot)?;
    app.emit_json("project-changed", json!(&project));
    Ok(JoinResult {
        access: "joined".into(),
        project: Some(project),
        local_copy: local_copy.filter(|c| c.open_tasks > 0),
        warning,
    })
}

fn is_open(task: &Task) -> bool {
    !task.archived && task.status != crate::tasks::Status::Done
}

/// Copies a local project's open tasks to a shared board, with new ids (sub-tasks keep their parent).
#[tauri::command]
pub async fn copy_open_tasks(app: AppHandle, from: String, to: String) -> Result<Project> {
    tauri::async_runtime::spawn_blocking(move || copy_tasks(&app, &from, &to))
        .await
        .map_err(|e| e.to_string())?
}

/// Copies a local project's open tasks to a shared board, once it is online (just joined, it may still be connecting).
fn copy_tasks(app: &impl Host, from: &str, to: &str) -> Result<Project> {
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until && !live().get(to).is_some_and(|l| l.synced && l.state.online) {
        std::thread::sleep(Duration::from_millis(200));
    }
    let store = app.store();
    let project = store.write(|d| {
        let source: Vec<Task> = d
            .projects
            .iter()
            .find(|p| p.id == from)
            .ok_or("The local project is gone.")?
            .tasks
            .iter()
            .filter(|t| is_open(t))
            .cloned()
            .collect();
        let ids: HashMap<String, String> = source
            .iter()
            .map(|t| (t.id.clone(), uuid::Uuid::new_v4().to_string()))
            .collect();
        let target = crate::projects::find(d, to)?;
        check_writable(target)?;
        for mut task in source {
            task.id = ids[&task.id].clone();
            task.parent_id = task.parent_id.and_then(|p| ids.get(&p).cloned());
            // Services are each member's own: the copy keeps none.
            task.service_id = None;
            task.service_ids.clear();
            target.tasks.push(task);
        }
        Ok(target.clone())
    })?;
    app.emit_json("project-changed", json!(&project));
    Ok(project)
}

/// The requests to join that wait for an answer.
#[tauri::command]
pub fn pending_joins(store: State<'_, Store>) -> Vec<PendingJoin> {
    store.read(|d| d.settings.pending_joins.clone())
}

#[tauri::command]
pub fn cancel_join(store: State<'_, Store>, server: String, id: String) -> Result<()> {
    store.write(|d| {
        d.settings.pending_joins.retain(|j| !(j.server == server && j.id == id));
        Ok(())
    })
}

/// The shared projects of a local project's repository on the sync server, to offer joining them.
#[tauri::command]
pub async fn shared_for_repo(app: AppHandle, project_id: String) -> Result<Vec<Value>> {
    tauri::async_runtime::spawn_blocking(move || {
        let repo = app
            .state::<Store>()
            .read(|d| d.projects.iter().find(|p| p.id == project_id).and_then(repo_of));
        let Some(repo) = repo else { return Ok(Vec::new()) };
        let server = app.server();
        let found =
            http(reqwest::Method::GET, &server, &format!("/projects?repo={repo}"), None).map_err(|e| e.message())?;
        Ok(found["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| {
                let mut p = p.clone();
                p["link"] = json!(
                    SharedLink {
                        server: server.clone(),
                        id: p["id"].as_str().unwrap_or_default().to_owned()
                    }
                    .url()
                );
                p
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn link_of(app: &AppHandle, project_id: &str) -> Result<SharedLink> {
    app.store()
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.shared.clone())
        })
        .ok_or_else(|| "This project is not shared.".to_owned())
}

async fn owner_call(
    app: AppHandle,
    project_id: String,
    method: reqwest::Method,
    path: String,
    body: Option<Value>,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let link = link_of(&app, &project_id)?;
        http(method, &link.server, &format!("/projects/{}{path}", link.id), body).map_err(|e| e.message())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Approves a request or changes a member's role (owners only); `role: None` removes the member.
#[tauri::command]
pub async fn set_shared_member(app: AppHandle, project_id: String, login: String, role: Option<String>) -> Result<()> {
    match role {
        Some(role) => {
            owner_call(
                app,
                project_id,
                reqwest::Method::PUT,
                format!("/members/{login}"),
                Some(json!({ "role": role })),
            )
            .await
        }
        None => {
            owner_call(
                app,
                project_id,
                reqwest::Method::DELETE,
                format!("/members/{login}"),
                None,
            )
            .await
        }
    }
}

#[tauri::command]
pub async fn decline_shared_request(app: AppHandle, project_id: String, login: String) -> Result<()> {
    owner_call(
        app,
        project_id,
        reqwest::Method::DELETE,
        format!("/requests/{login}"),
        None,
    )
    .await
}

#[tauri::command]
pub async fn set_shared_auto_accept(app: AppHandle, project_id: String, on: bool) -> Result<()> {
    owner_call(
        app,
        project_id,
        reqwest::Method::PUT,
        "/settings".into(),
        Some(json!({ "autoAccept": on })),
    )
    .await
}

/// Frees a task an agent holds: a person taking over.
#[tauri::command]
pub async fn force_release(app: AppHandle, project_id: String, task_id: String) -> Result<()> {
    owner_call(
        app,
        project_id,
        reqwest::Method::DELETE,
        format!("/tasks/{task_id}/claim?force=true"),
        None,
    )
    .await
}

/// Leaves a shared project: it goes from AVA; its folder stays on disk.
#[tauri::command]
pub async fn leave_shared(app: AppHandle, project_id: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let link = link_of(&app, &project_id)?;
        let login = live().get(&project_id).and_then(|l| l.state.login.clone());
        if let Some(login) = login {
            let path = format!("/projects/{}/members/{login}", link.id);
            // Not a member any more, or the project is gone: nothing to leave. Closed to us: we are still a member,
            // so say so rather than leave only here.
            if let Err(e) = http(reqwest::Method::DELETE, &link.server, &path, None)
                && (e.status != 403 || e.not_allowed())
                && e.status != 404
            {
                return Err(e.message());
            }
        }
        app.store().write(|d| {
            d.projects.retain(|p| p.id != project_id);
            Ok(())
        })?;
        live().remove(&project_id);
        app.emit_json("shared-removed", json!(project_id));
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// For the board MCP: claims a task of a shared project for the calling agent's session.
pub(crate) fn claim(project: &Project, task_id: &str, agent: &str, session: &str) -> Result<String> {
    let link = project
        .shared
        .clone()
        .ok_or("Claims are for shared projects; this board is not shared, so just set the task in progress.")?;
    let path = format!("/projects/{}/tasks/{task_id}/claim", link.id);
    match http(
        reqwest::Method::POST,
        &link.server,
        &path,
        Some(json!({ "agent": agent, "session": session })),
    ) {
        Ok(_) => Ok(format!(
            "Claimed: the task is yours in {session}. Release it when you are done."
        )),
        Err(e) if e.status == 409 => {
            let c = &e.body["claim"];
            let who = c["login"].as_str().unwrap_or("someone");
            let holder = match c["agent"].as_str().filter(|a| !a.is_empty()) {
                Some(agent) => format!("{agent} · {who}"),
                None => who.to_owned(),
            };
            let session = c["session"].as_str().unwrap_or("?");
            Err(format!(
                "Already claimed by {holder} on {session}. Pick another task, or ask in the task's comments."
            ))
        }
        Err(e) => Err(e.message()),
    }
}

pub(crate) fn release(project: &Project, task_id: &str) -> Result<String> {
    let link = project
        .shared
        .clone()
        .ok_or("This board is not shared: there is no claim to release.")?;
    let path = format!("/projects/{}/tasks/{task_id}/claim", link.id);
    let answer = http(reqwest::Method::DELETE, &link.server, &path, None).map_err(|e| e.message())?;
    Ok(if answer["released"] == json!(true) {
        "Released.".into()
    } else {
        "You held no claim on this task.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_three_ways() {
        let base = json!({ "title": "A", "status": "todo", "priority": null });
        let ours = json!({ "title": "A2", "status": "todo", "priority": null });
        let theirs = json!({ "title": "A", "status": "done", "priority": "high" });
        let merged = three_way(&base, &ours, &theirs);
        assert_eq!(merged, json!({ "title": "A2", "status": "done", "priority": "high" }));
    }

    #[test]
    fn diffs_fields_and_removed_comments() {
        let base = json!({ "id": "t", "title": "A", "comments": [{ "id": "c1" }, { "id": "c2" }] });
        let ours = json!({ "id": "t", "title": "B", "comments": [{ "id": "c2" }] });
        let fields = diff(Some(&base), &ours);
        assert_eq!(fields["title"], "B");
        assert_eq!(fields["deletedComments"], json!(["c1"]));
        assert!(!fields.contains_key("id"));
        assert_eq!(diff(None, &ours).len(), 3, "a new task sends everything");
    }

    #[test]
    fn names_real_authors() {
        let base = json!({
            "comments": [{ "id": "c2", "author": "bob" }],
            "activity": [{ "at": 1, "actor": "GitHub" }],
        });
        let mut fields = json!({
            "comments": [{ "id": "c1", "author": "you" }, { "id": "c2", "author": "bob" }, { "id": "c3", "author": "Hermes" }],
            "activity": [
                { "at": 1, "actor": "GitHub" },
                { "at": 2, "actor": "agent" },
                { "at": 3, "actor": "agent/codex" },
                { "at": 4, "actor": "GitHub" },
                { "at": 5, "actor": "Code Reviewer" },
                { "at": 6, "actor": "Alice/claude" },
            ],
        })
        .as_object()
        .cloned()
        .unwrap();
        real_authors(&mut fields, Some(&base), "alice");
        let names = |key: &str, field: &str| -> Vec<String> {
            fields[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|e| e[field].as_str().unwrap().to_owned())
                .collect()
        };
        assert_eq!(
            names("comments", "author"),
            ["alice", "bob", "alice/hermes"],
            "the server's comment stays"
        );
        assert_eq!(
            names("activity", "actor"),
            [
                "GitHub",
                "alice/agent",
                "alice/codex",
                "alice/github",
                "alice/code-reviewer",
                "Alice/claude"
            ],
            "the server's entry stays"
        );
    }

    /// The guard: every kind of author AVA writes, once named, is one the sync server takes from its login (its own
    /// rule, `is_own`); and the names the server gives an older AVA's are the same as this one's.
    #[test]
    fn the_server_takes_every_local_author() {
        for who in LOCAL_AUTHORS {
            let named = real_name(who, "theo");
            assert!(ava_sync::db::is_own(&named, "theo"), "{who:?} is sent as {named:?}");
            if who != crate::tasks::YOU && who != crate::tasks::AGENT && !who.starts_with("agent/") {
                assert_eq!(named, ava_sync::db::attributed(who, "theo"), "{who:?}");
            }
        }
        assert_eq!(real_name("GitHub", "theo"), "theo/github");
        assert_eq!(real_name("Code Reviewer", "theo"), "theo/code-reviewer");
        assert_eq!(real_name("Hermes", "theo"), "theo/hermes");
        assert_eq!(real_name("Theo/Codex", "theo"), "Theo/Codex");
    }

    #[test]
    fn reads_share_links() {
        let link = parse_link(" https://sync.example.com/join/abc-123/ ").unwrap();
        assert_eq!(link.server, "https://sync.example.com");
        assert_eq!(link.id, "abc-123");
        assert_eq!(link.url(), "https://sync.example.com/join/abc-123");
        assert!(parse_link("abc").is_err());
        assert!(parse_link("ftp://x/join/1").is_err());
    }

    #[test]
    fn events_split_inside_a_character_stay_intact() {
        let line = "data: {\"kind\":\"task\",\"title\":\"Été\"}\n".as_bytes();
        // Cut inside the two bytes of "É".
        let cut = line.iter().position(|&b| b == 0xC3).unwrap() + 1;
        let mut buffer = line[..cut].to_vec();
        assert!(take_events(&mut buffer).is_empty(), "half a line waits");
        buffer.extend_from_slice(&line[cut..]);
        let events = take_events(&mut buffer);
        assert_eq!(events[0]["title"], "Été");
        assert!(buffer.is_empty());
    }

    #[test]
    fn merges_keep_the_local_services() {
        let base = json!({ "id": "t", "title": "A" });
        let ours =
            json!({ "id": "t", "title": "A", "serviceIds": ["mine"], "serviceId": "mine", "assignees": ["you"] });
        let theirs = json!({ "id": "t", "title": "B" });
        let merged = with_own(three_way(&base, &ours, &theirs), &ours);
        assert_eq!(merged["title"], "B");
        assert_eq!(merged["serviceIds"], json!(["mine"]));
        assert_eq!(merged["serviceId"], "mine");
        assert_eq!(merged["assignees"], json!(["you"]));
        assert!(
            !diff(Some(&base), &ours).contains_key("assignees"),
            "assignees are never sent"
        );
    }

    #[test]
    fn a_joined_folder_gets_its_own_branch() {
        let root = std::env::temp_dir().join(format!("ava-worktree-{}", uuid::Uuid::new_v4()));
        let repo = root.join("My Store");
        std::fs::create_dir_all(&repo).unwrap();
        let git = |args: &[&str]| {
            let ok = std::process::Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args(args)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        git(&["init", "-q"]);
        git(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "init",
        ]);
        // An earlier join's branch, and one named like a folder of branches.
        git(&["branch", "my-store-shared"]);
        git(&["branch", "shared"]);
        let folder = worktree_of(&repo.to_string_lossy()).unwrap();
        assert!(
            folder.ends_with("My Store-shared-2"),
            "numbered with its branch: {folder}"
        );
        let branch = std::process::Command::new("git")
            .args(["-C", &folder, "branch", "--show-current"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&branch.stdout).trim(), "my-store-shared-2");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn branch_names_git_takes() {
        assert_eq!(branch_slug("My Project"), "my-project");
        assert_eq!(branch_slug("store.v2 (old)"), "store-v2-old");
        assert_eq!(branch_slug("..."), "project");
    }
}

/// The shared boards against the real sync server, in-process: AVA here is "theo" (token `t1`), and a teammate,
/// "bob" (`t2`), talks to the server directly.
#[cfg(test)]
mod shared_tests {
    use std::collections::HashMap;
    use std::sync::Arc;

    use super::*;
    use crate::store::Store;

    #[derive(Clone)]
    struct TestHost {
        store: Arc<Store>,
        server: String,
    }

    impl Host for TestHost {
        fn store(&self) -> &Store {
            &self.store
        }

        fn emit_json(&self, _: &str, _: Value) {}

        fn server(&self) -> String {
            self.server.clone()
        }
    }

    /// A sync server on a free port of this Mac, with fixed tokens.
    fn server() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(async move {
                let tokens = HashMap::from([("t1".into(), "theo".into()), ("t2".into(), "bob".into())]);
                let state = ava_sync::AppState::new(
                    ava_sync::db::Db::open(":memory:").unwrap(),
                    ava_sync::Verifier::Fixed(tokens),
                );
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, ava_sync::router(state)).await.unwrap();
            });
        });
        format!("http://{addr}")
    }

    fn host(server: &str) -> TestHost {
        set_token_override(Some("t1"));
        let dir = std::env::temp_dir().join(format!("ava-sync-test-{}", uuid::Uuid::new_v4()));
        TestHost {
            store: Arc::new(Store::open(dir.join("ava.json")).unwrap()),
            server: server.to_owned(),
        }
    }

    /// Bob, calling the server himself.
    fn bob(server: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Value {
        let mut request = client(Some(Duration::from_secs(5)))
            .request(method, format!("{server}{path}"))
            .bearer_auth("t2");
        if let Some(body) = body {
            request = request.json(&body);
        }
        request.send().unwrap().json().unwrap_or(Value::Null)
    }

    fn project_with_task(host: &TestHost) -> String {
        let project = crate::projects::new_project(host.store(), "Store".into(), None).unwrap();
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &project.id)?;
                crate::tasks::create(
                    p,
                    crate::tasks::NewTask {
                        title: "Cart".into(),
                        ..Default::default()
                    },
                    1,
                    crate::tasks::YOU,
                )
            })
            .unwrap();
        project.id
    }

    /// Starts following a shared project and applies what comes until `done` holds (or 3 seconds pass).
    fn follow(host: &TestHost, id: &str) -> Receiver<Msg> {
        let link = host
            .store()
            .read(|d| d.projects.iter().find(|p| p.id == id).unwrap().shared.clone().unwrap());
        let (tx, rx) = mpsc::channel();
        let (h, id) = (host.clone(), id.to_owned());
        std::thread::spawn(move || listen(h, tx, id, link));
        rx
    }

    fn pump(host: &TestHost, rx: &Receiver<Msg>, done: impl Fn() -> bool) -> bool {
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if let Ok(msg) = rx.recv_timeout(Duration::from_millis(50)) {
                handle(host, msg);
            }
            if done() {
                return true;
            }
        }
        false
    }

    fn task(host: &TestHost, id: &str) -> Option<Task> {
        host.store().read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .and_then(|p| p.tasks.first().cloned())
        })
    }

    fn synced(id: &str) -> bool {
        live().get(id).is_some_and(|l| l.synced && l.state.online)
    }

    /// Shares the project and lets bob in as a member.
    fn share_with_bob(host: &TestHost, id: &str) -> SharedLink {
        let link = share(host, id.to_owned(), None).unwrap().shared.unwrap();
        bob(
            &link.server,
            reqwest::Method::POST,
            &format!("/projects/{}/requests", link.id),
            None,
        );
        http(
            reqwest::Method::PUT,
            &link.server,
            &format!("/projects/{}/members/bob", link.id),
            Some(json!({ "role": "member" })),
        )
        .ok()
        .unwrap();
        link
    }

    #[test]
    fn a_change_on_the_server_reaches_the_cache() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let task_id = task(&host, &id).unwrap().id;
        let started = Instant::now();
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "status": "done" } })),
        );
        assert!(pump(&host, &rx, || task(&host, &id).unwrap().status
            == crate::tasks::Status::Done));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn a_local_edit_survives_a_remote_one_on_another_field() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let task_id = task(&host, &id).unwrap().id;
        // Theo renames the task here while bob, there, starts it.
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                p.tasks[0].title = "Cart, with saved items".into();
                Ok(())
            })
            .unwrap();
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "status": "inProgress" } })),
        );
        assert!(pump(&host, &rx, || task(&host, &id).unwrap().status
            == crate::tasks::Status::InProgress));
        assert_eq!(
            task(&host, &id).unwrap().title,
            "Cart, with saved items",
            "the rename is kept"
        );
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["tasks"][0]["title"], "Cart, with saved items");
        assert_eq!(snapshot["tasks"][0]["status"], "inProgress");
        assert_eq!(
            snapshot["tasks"][0]["activity"][0]["actor"], "theo",
            "the server knows who created it"
        );
    }

    #[test]
    fn offline_writes_are_refused() {
        let host = host("http://127.0.0.1:1");
        let id = project_with_task(&host);
        let before = host.store().read(|d| d.projects[0].tasks.clone());
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.shared = Some(SharedLink {
                    server: "http://127.0.0.1:1".into(),
                    id: "gone".into(),
                });
                Ok(())
            })
            .unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || live()
            .get(&id)
            .is_some_and(|l| l.state.error.is_some())));
        let project = host.store().read(|d| d.projects[0].clone());
        let refused = check_writable(&project).unwrap_err();
        assert!(refused.contains("read-only"), "{refused}");
        assert_eq!(host.store().read(|d| d.projects[0].tasks.len()), before.len());
    }

    #[test]
    fn a_removed_member_loses_the_project_not_the_folder() {
        let server = server();
        let host = host(&server);
        let created = bob(
            &server,
            reqwest::Method::POST,
            "/projects",
            Some(
                json!({ "name": "Atlas", "repo": "halden/atlas", "tasks": [{ "id": "a1", "title": "Search", "createdAt": 1 }] }),
            ),
        );
        let remote = created["id"].as_str().unwrap().to_owned();
        let joined = join(&host, format!("{server}/join/{remote}")).unwrap();
        assert_eq!(joined.access, "requested");
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{remote}/members/theo"),
            Some(json!({ "role": "member" })),
        );
        poll_joins(&host);
        let id = host.store().read(|d| d.projects[0].id.clone());
        let folder = std::env::temp_dir().join(format!("ava-sync-folder-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.path = Some(folder.to_string_lossy().into_owned());
                Ok(())
            })
            .unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(task(&host, &id).unwrap().title, "Search");
        bob(
            &server,
            reqwest::Method::DELETE,
            &format!("/projects/{remote}/members/theo"),
            None,
        );
        assert!(pump(&host, &rx, || host.store().read(|d| d.projects.is_empty())));
        assert!(folder.exists(), "the folder stays on disk");
    }

    /// A sync server bob owns: theo is not on its allowlist.
    fn closed_server() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(async move {
                let tokens = HashMap::from([("t1".into(), "theo".into()), ("t2".into(), "bob".into())]);
                let access = ava_sync::Access {
                    open: false,
                    ..Default::default()
                };
                let db = ava_sync::db::Db::open(":memory:").unwrap();
                db.claim_server("bob", 1).unwrap();
                let state = ava_sync::AppState::with_access(db, ava_sync::Verifier::Fixed(tokens), access);
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, ava_sync::router(state)).await.unwrap();
            });
        });
        format!("http://{addr}")
    }

    #[test]
    fn a_server_closed_to_us_keeps_the_project() {
        let server = closed_server();
        let host = host(&server);
        let created = bob(
            &server,
            reqwest::Method::POST,
            "/projects",
            Some(json!({ "name": "Atlas", "tasks": [] })),
        );
        let remote = created["id"].as_str().unwrap().to_owned();
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{remote}/members/theo"),
            Some(json!({ "role": "member" })),
        );
        let id = project_with_task(&host);
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.shared = Some(SharedLink {
                    server: server.clone(),
                    id: remote.clone(),
                });
                Ok(())
            })
            .unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || live()
            .get(&id)
            .is_some_and(|l| l.state.error.is_some())));
        assert_eq!(
            host.store().read(|d| d.projects.len()),
            1,
            "not removed: the admin may let us in"
        );
        let error = live()[&id].state.error.clone().unwrap();
        assert!(error.contains("private"), "{error}");
        let refused = join(&host, format!("{server}/join/{remote}")).err().unwrap();
        assert!(refused.contains("private"), "{refused}");
    }

    #[test]
    fn a_missing_project_only_goes_offline() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.shared = Some(SharedLink {
                    server: server.clone(),
                    id: "missing".into(),
                });
                Ok(())
            })
            .unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || live()
            .get(&id)
            .is_some_and(|l| l.state.error.is_some())));
        assert_eq!(host.store().read(|d| d.projects.len()), 1, "the project stays");
        assert!(!live()[&id].state.online);
    }

    #[test]
    fn an_exited_agent_frees_its_claims() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share(&host, id.clone(), None).unwrap().shared.unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let project = host.store().read(|d| d.projects[0].clone());
        let task_id = project.tasks[0].id.clone();
        claim(&project, &task_id, "claude", "feat/cart").unwrap();
        assert!(pump(&host, &rx, || live()[&id].state.claims.len() == 1));
        assert_eq!(release_branch(&link, &id, "feat/cart"), 1);
        assert!(pump(&host, &rx, || live()[&id].state.claims.is_empty()));
    }

    #[test]
    fn a_failed_push_keeps_the_board_online_and_waits() {
        let host = host("http://127.0.0.1:1");
        let id = project_with_task(&host);
        {
            let mut map = live();
            let entry = map.entry(id.clone()).or_default();
            entry.state.online = true;
            entry.synced = true;
        }
        let unreachable = HttpError {
            status: 0,
            body: Value::Null,
        };
        failed(&host, &id, &unreachable);
        failed(&host, &id, &unreachable);
        let map = live();
        let entry = &map[&id];
        assert!(entry.state.online, "a failed push is not offline");
        assert_eq!(
            entry.push_retry.map(|(_, wait)| wait),
            Some(Duration::from_secs(2)),
            "it waits longer each time"
        );
        assert!(
            entry
                .state
                .error
                .as_deref()
                .is_some_and(|e| e.starts_with("Changes wait"))
        );
    }

    #[test]
    fn the_mirror_outlives_a_restart() {
        let host = host("http://127.0.0.1:1");
        let id = project_with_task(&host);
        {
            let mut map = live();
            let entry = map.entry(id.clone()).or_default();
            entry.mirror.insert("t1".into(), json!({ "id": "t1", "title": "Cart" }));
            entry.order = vec!["t1".into()];
        }
        save_mirror(&host, &id);
        let (mirror, order) = load_mirror(&host.store().dir(), &id);
        assert_eq!(mirror["t1"]["title"], "Cart");
        assert_eq!(order, ["t1"]);
    }

    #[test]
    fn other_members_services_stay_theirs() {
        let host = host("http://127.0.0.1:1");
        let id = project_with_task(&host);
        write_tasks(&host, &id, |tasks| {
            tasks[0].service_ids = vec!["bobs-service".into()];
            tasks[0].service_id = Some("bobs-service".into());
        });
        let task = task(&host, &id).unwrap();
        assert!(
            task.service_ids.is_empty() && task.service_id.is_none(),
            "an unknown service is dropped"
        );
        let ours = json!({ "id": "t", "title": "A", "serviceIds": ["mine"], "serviceId": "mine" });
        let base = json!({ "id": "t", "title": "B", "serviceIds": [], "serviceId": null });
        let fields = diff(Some(&base), &ours);
        assert!(
            !fields.contains_key("serviceIds") && !fields.contains_key("serviceId"),
            "services are never sent"
        );
        assert_eq!(fields["title"], "A");
    }

    #[test]
    fn own_services_survive_snapshots_and_edits() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                p.services.push(crate::store::Service {
                    extra: Default::default(),
                    id: "web".into(),
                    name: "web".into(),
                    repo: None,
                    created_at: 1,
                    parent_id: None,
                    path: None,
                    manifest: None,
                    workspace: None,
                    inspected_at: None,
                    icon: None,
                    folder: None,
                });
                p.tasks[0].service_ids = vec!["web".into()];
                p.tasks[0].service_id = Some("web".into());
                Ok(())
            })
            .unwrap();
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(
            task(&host, &id).unwrap().service_ids,
            ["web"],
            "the first snapshot keeps them"
        );
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.tasks[0].title = "Cart, again".into();
                Ok(())
            })
            .unwrap();
        push(&host, &id, &link);
        let task = task(&host, &id).unwrap();
        assert_eq!(task.title, "Cart, again");
        assert_eq!(task.service_ids, ["web"], "an edit keeps them");
    }

    #[test]
    fn an_unsent_delete_is_not_undone() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        write_tasks(&host, &id, Vec::clear);
        // A reconnect before the delete was sent.
        let snapshot = http(reqwest::Method::GET, &server, &format!("/projects/{}", link.id), None)
            .ok()
            .unwrap();
        apply_snapshot(&host, &id, &snapshot);
        assert!(task(&host, &id).is_none(), "still deleted here");
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["tasks"], json!([]), "and then on the server");
    }

    #[test]
    fn a_refused_change_does_not_hold_back_the_others() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        write_tasks(&host, &id, |tasks| {
            let mut other = tasks[0].clone();
            other.id = "second".into();
            other.title = "Search".into();
            tasks.push(other);
        });
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                // Larger than the server takes: refused for good.
                p.tasks[0].description = "x".repeat(3 << 20);
                p.tasks[1].title = "Search, faster".into();
                Ok(())
            })
            .unwrap();
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        let second = snapshot["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "second")
            .unwrap();
        assert_eq!(second["title"], "Search, faster", "the other change went");
        let map = live();
        let entry = &map[&id];
        assert!(entry.push_retry.is_none(), "no retry loop");
        assert_eq!(entry.refused.len(), 1);
        assert!(entry.state.error.as_deref().is_some_and(|e| e.contains("refused")));
        let details = &entry.state.refused[0];
        assert_eq!(details.title, "Cart", "the details name the task");
        assert_eq!(details.fields, ["description"]);
        assert!(!details.why.is_empty());
    }

    /// What an older AVA had refused (activity by "GitHub" and a bot, a comment by Hermes) goes once named, next to a
    /// teammate's comment that stays theirs, and then nothing is left to send.
    #[test]
    fn refused_authors_go_through_once_named() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let task_id = task(&host, &id).unwrap().id;
        let path = format!("/projects/{}/tasks/{task_id}", link.id);
        let bobs = json!({ "id": "b1", "author": "bob", "body": "On it", "createdAt": 3 });
        bob(
            &server,
            reqwest::Method::PUT,
            &path,
            Some(json!({ "fields": { "comments": [bobs] } })),
        );
        assert!(pump(&host, &rx, || task(&host, &id).is_some_and(|t| !t.comments.is_empty())));
        host.store()
            .write(|d| {
                let t = &mut crate::projects::find(d, &id)?.tasks[0];
                crate::tasks::log(t, "GitHub", "assignees", None, Some("you".into()));
                crate::tasks::log(t, "Code Reviewer", "status", None, Some("inReview".into()));
                t.comments.push(crate::tasks::Comment {
                    id: "c1".into(),
                    author: "Hermes".into(),
                    body: "Looks good".into(),
                    created_at: 4,
                });
                Ok(())
            })
            .unwrap();
        // As an older AVA left it: these fields, sent as they were, refused.
        let local = serde_json::to_value(task(&host, &id).unwrap()).unwrap();
        let old = diff(live()[&id].mirror.get(&task_id), &local);
        let change = RefusedChange {
            task_id: task_id.clone(),
            title: "Cart".into(),
            fields: old.keys().cloned().collect(),
            why: "New comments and activity are by theo or theo/<agent>, not by GitHub.".into(),
        };
        live()
            .get_mut(&id)
            .unwrap()
            .refused
            .insert(task_id.clone(), (old, change));
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        let theirs = &snapshot["tasks"][0];
        let authors: Vec<&str> = theirs["comments"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["author"].as_str())
            .collect();
        assert_eq!(authors, ["bob", "theo/hermes"], "Bob's comment stays his");
        let actors: Vec<&str> = theirs["activity"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["actor"].as_str())
            .collect();
        assert!(
            actors.contains(&"theo/github") && actors.contains(&"theo/code-reviewer"),
            "{actors:?}"
        );
        assert!(
            !actors.iter().any(|a| *a == "GitHub" || *a == "Code Reviewer"),
            "{actors:?}"
        );
        let map = live();
        let entry = &map[&id];
        assert!(entry.refused.is_empty() && entry.state.refused.is_empty());
        assert_eq!(entry.state.error, None);
        let local = serde_json::to_value(task(&host, &id).unwrap()).unwrap();
        assert!(
            diff(entry.mirror.get(&task_id), &local).is_empty(),
            "the board settles: a second push sends nothing"
        );
        assert!(local["activity"].to_string().contains("theo/github"));
    }

    #[test]
    fn a_held_claim_names_its_holder() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let project = host.store().read(|d| d.projects[0].clone());
        let task_id = project.tasks[0].id.clone();
        bob(
            &server,
            reqwest::Method::POST,
            &format!("/projects/{}/tasks/{task_id}/claim", link.id),
            Some(json!({ "agent": "codex", "session": "feat/x" })),
        );
        let refused = claim(&project, &task_id, "claude", "feat/y").unwrap_err();
        assert!(
            refused.starts_with("Already claimed by codex · bob on feat/x"),
            "{refused}"
        );
    }

    /// A sync server whose GitHub is a stand-in: every device sign-in comes back as carol's GitHub token, which only
    /// the server sees. theo's development token (`t1`, the tests' override) is not one it knows.
    fn signing_server() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            runtime.block_on(async move {
                use axum::routing::post;
                let github = axum::Router::new()
                    .route(
                        "/login/device/code",
                        post(|| async {
                            axum::Json(json!({
                                "device_code": "dc", "user_code": "WDJB-MJHT",
                                "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 0
                            }))
                        }),
                    )
                    .route(
                        "/login/oauth/access_token",
                        post(|| async { axum::Json(json!({ "access_token": "gh-carol" })) }),
                    );
                let github_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let github_web = format!("http://{}", github_listener.local_addr().unwrap());
                tokio::spawn(async move { axum::serve(github_listener, github).await.unwrap() });
                let tokens = HashMap::from([("gh-carol".into(), "carol".into())]);
                let access = ava_sync::Access {
                    client_id: "test-client".into(),
                    github_web,
                    ..Default::default()
                };
                let db = ava_sync::db::Db::open(":memory:").unwrap();
                let state = ava_sync::AppState::with_access(db, ava_sync::Verifier::Fixed(tokens), access);
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, ava_sync::router(state)).await.unwrap();
            });
        });
        format!("http://{addr}")
    }

    /// Signs in to the server as the stand-in GitHub's carol: the session's token.
    fn sign_in(server: &str) -> String {
        let device = begin_sign_in(server).unwrap();
        assert_eq!(device.user_code, "WDJB-MJHT");
        assert_eq!(poll_sign_in(server, &device.handle).unwrap().as_deref(), Some("carol"));
        let session = session_of(server).unwrap();
        assert!(
            session.token.starts_with("avs_"),
            "the server's own token, not GitHub's"
        );
        assert_eq!(sync_session(format!("{server}/")).as_deref(), Some("carol"));
        session.token
    }

    #[test]
    fn a_signed_in_board_syncs_with_its_session() {
        let server = signing_server();
        let host = host(&server);
        let id = project_with_task(&host);
        // Without a session the server refuses AVA (here, the tests' development token it does not know).
        assert!(share(&host, id.clone(), None).is_err());
        sign_in(&server);
        let link = share(&host, id.clone(), None).unwrap().shared.unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(live()[&id].state.login.as_deref(), Some("carol"));
        let snapshot = http(reqwest::Method::GET, &server, &format!("/projects/{}", link.id), None).ok();
        assert_eq!(snapshot.unwrap()["members"][0]["login"], "carol");
    }

    #[test]
    fn an_ended_session_asks_for_a_sign_in_and_resumes() {
        let server = signing_server();
        let host = host(&server);
        let id = project_with_task(&host);
        let first = sign_in(&server);
        share(&host, id.clone(), None).unwrap();
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        // The server ends the session (signed out elsewhere, expired): the board waits for a sign-in.
        client(None)
            .post(format!("{server}/auth/signout"))
            .bearer_auth(&first)
            .send()
            .unwrap();
        assert!(pump(&host, &rx, || live()[&id].state.sign_in.as_deref()
            == Some(server.as_str())));
        assert!(!live()[&id].state.online);
        assert!(session_of(&server).is_none(), "the refused session is forgotten");
        sign_in(&server);
        assert!(pump(&host, &rx, || live()[&id].state.online));
        assert_eq!(live()[&id].state.sign_in, None);
    }

    #[test]
    fn sessions_are_kept_for_the_user_alone() {
        let dir = std::env::temp_dir().join(format!("ava-sessions-{}", uuid::Uuid::new_v4()));
        let path = dir.join("sync-sessions.json");
        write_private(&path, b"{}").unwrap();
        write_private(&path, b"{\"a\":1}").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\":1}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_idle_pass_skips_the_diff() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        push(&host, &id, &link);
        let task_id = task(&host, &id).unwrap().id;
        let stale = |title: &str| {
            live().get_mut(&id).unwrap().mirror.get_mut(&task_id).unwrap()["title"] = json!(title);
        };
        let mirrored = || live()[&id].mirror[&task_id]["title"].clone();
        // A mirror off from the board would be sent, were the board diffed: it is not, nothing changed here.
        stale("Stale");
        push(&host, &id, &link);
        assert_eq!(mirrored(), "Stale", "an idle pass sends nothing");
        // A save makes the next pass diff again.
        host.store().write(|_| Ok(())).unwrap();
        push(&host, &id, &link);
        assert_eq!(mirrored(), "Cart", "the server's answer");
    }
}
