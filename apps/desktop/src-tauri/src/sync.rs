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
//!
//! # The state of a shared board
//!
//! Each shared project's sync state lives in two places that survive a restart and one that does not:
//!
//! - **The store** (`ava.json`): the board as the user sees it, `Project::tasks`, with the edits not sent yet, and the
//!   project's `shared` link. Written by the UI and the agents (board MCP), and here by `write_tasks` alone.
//! - **The mirror** (`sync-mirror/<project>.json`, `Mirror`): one document holding what the server last said (each
//!   task, the order, for which link), the changes it refused for good (a digest of each, not the change itself) and
//!   the conflicts waiting for the user. The base of every diff and three-way merge. Written by `commit` alone, which changes the copy in memory and writes the file
//!   (temporary file, fsync, rename) in one step, in the order the changes were made.
//! - **`Live`** (memory): the mirror's copy, read from disk the first time the project is seen (`entry_of`), and what
//!   only holds while AVA runs: online, role, members, claims, the push's backoff and its idle skip. None of it needs to
//!   outlive AVA; what the UI shows is derived from it and the mirror (`Live::view`).
//!
//! What has to be sent is never stored: it is `diff(mirror, store)` for each task, the mirror's tasks the store lost
//! (deletes), and the store's order when it is not the mirror's. The transitions, all on the sync thread:
//!
//! - **Share**: the mirror ← the board as sent, so edits made before the first snapshot are edits.
//! - **Snapshot** (each connection): store ← merge(old mirror, store, server); then the mirror ← the server's.
//! - **Event** (`task`, `deleted`, `order`): the same, for one task or the order.
//! - **Order**: what is pending is the moves since the mirror's order (`rebase_order`: the local tasks out of the
//!   longest run kept in the mirror's order, and the ones it lacks). A snapshot or an `order` event replays them on the
//!   server's order, each after the task it follows here, so a teammate's insert meanwhile stays; the push then sends
//!   the result.
//! - **Push**, for each task with a diff: sent; the answer merged into the store (with edits made meanwhile), then the
//!   mirror's task ← the answer. A refusal for good (400, 409, 413, 422): the mirror's refused ← its digest at once.
//!   Then the deletes, each committed once the server took it, and the order. At the end, the refusals still held
//!   are those whose task has the same diff.
//!
//! The invariants, which the tests at the end of this file hold the module to:
//!
//! 1. The store is written before the mirror, never after: the mirror is never ahead of the store. A crash in between
//!    leaves the server's values in the store over an older base, where they look like edits equal to the server's;
//!    the next snapshot's merge settles them, so no edit is lost and nothing is sent twice.
//! 2. After each `commit`, the mirror on disk is the one in memory: a restart goes on from there, refusals included.
//! 3. A local change is pending exactly while its task's diff is not empty. A refusal holds back only the change it
//!    refused (same digest): any later edit of the task is sent again.
//! 4. A task in the mirror and not in the store is a delete to send, unless the server changed it since; a task in the
//!    store and not in the mirror is new, unless a snapshot says the server deleted it (in the old mirror, not in the
//!    snapshot).
//! 5. Nothing is pushed before the first snapshot since launch, offline, or by a viewer (`check_writable` refuses
//!    their edits too); and a pass with no new store generation and no word from the server since is skipped.
//! 6. Without a usable mirror nothing local is dropped (below).
//!
//! # Without a base
//!
//! The mirror may be unusable: no file (deleted, or the project's `ava.json` came from another Mac), an unreadable one
//! (corrupt, or a shape this AVA cannot read), one kept for another link of the project, or one set aside because
//! `ava.json` came back from a daily backup at launch (`set_mirrors_aside`: the store is then older than the mirror,
//! whose tasks would be sent as deletes and its values as edits). The next snapshot then merges two ways
//! (`merge_task`), and logs what it found:
//!
//! - A task on both sides: comments and activity are both lists together (the server merges them the same way), and
//!   every other field that differs keeps the local value and is a conflict (`Mirror::conflicts`): shown on the board
//!   with the server's value, never sent until the user picks a side (`resolve`: keep mine, or take the server's).
//!   Editing one of its fields is an answer too: the edit goes. The server keeps no per-field stamps in what it sends,
//!   so no field can be proven newer on one side: both stay visible instead.
//! - A local task the server lacks is kept and sent as new (a task the server deleted stays deleted: its answer
//!   removes it here, as for any edit of a deleted task). A server task the store lacks is added, never deleted there.
//! - The order is the server's, with the local tasks it lacks after the task they follow here.
//!
//! A task the mirror lacks on both sides (AVA quit between a push and its commit) merges the same way.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::properties::{self, Property};
use crate::sprints::Sprints;
use crate::store::{Data, Project, Store};
use crate::tasks::Task;
use crate::workflow::{self, Column};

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
    /// The changes the server refuses, each with why: filled from the mirror by `Live::view`.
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
    /// The fields that were sent, or that conflict.
    pub fields: Vec<String>,
    /// The server's message, or what the server has for a conflict.
    pub why: String,
    /// Not a refusal: fields changed both here and on the server while AVA had no base to tell them apart. Kept here
    /// and not sent until the user picks a side (`resolve`).
    pub conflict: bool,
}

/// What a shared project's sync keeps between launches, as one document (`sync-mirror/<project>.json`): what the
/// server last said, and what it refused. Changed by `commit` alone.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Mirror {
    /// Each task as the server last said it is, normalised through `Task`.
    tasks: BTreeMap<String, Value>,
    /// The tasks' order as the server last said it is.
    order: Vec<String>,
    /// Changes the server refused for good (a 4xx), by task: not sent again until the task changes.
    refused: BTreeMap<String, Refusal>,
    /// Fields kept here against the server's, by task, from a merge without a base: not sent until the user picks.
    conflicts: BTreeMap<String, Conflict>,
    /// The shared project this mirror is for. A mirror of another link (the project shared again) is no base. Older
    /// files have none, and are taken as this project's.
    link: Option<SharedLink>,
    /// The board's columns as the server last said them (empty: the default ones). `None` until a server that keeps
    /// workflows answered: an older one is never sent the local workflow.
    workflow: Option<Vec<Column>>,
    /// The project's properties as the server last said them (empty: none), `None` until a server that keeps them
    /// answered, as `workflow`.
    properties: Option<Vec<Property>>,
    /// The project's sprints as the server last said them, `None` until a server that keeps them answered, as
    /// `workflow`.
    sprints: Option<Sprints>,
}

/// Fields a merge without a base found changed on both sides: the local values are kept in the store and held back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Conflict {
    /// `held` of the local values when the conflict was found: an edit of these fields since is the user's answer.
    digest: String,
    title: String,
    fields: Vec<String>,
}

/// A change the server refused for good, as the mirror keeps it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Refusal {
    /// The change's `fingerprint`: the same change is not sent again. The change itself may be megabytes.
    digest: String,
    title: String,
    /// The fields that were sent.
    fields: Vec<String>,
    /// The server's message.
    why: String,
}

/// The values of `fields` in a task, as `Conflict::digest` keeps them.
fn held(task: &Value, fields: &[String]) -> String {
    let values: Map<String, Value> = fields
        .iter()
        .map(|f| (f.clone(), task.get(f).cloned().unwrap_or(Value::Null)))
        .collect();
    fingerprint(&values)
}

/// A change as `Refusal::digest` keeps it: a hash of its fields, in a fixed order.
fn fingerprint(fields: &Map<String, Value>) -> String {
    use sha2::{Digest, Sha256};
    let sorted: BTreeMap<&String, &Value> = fields.iter().collect();
    Sha256::digest(serde_json::to_vec(&sorted).unwrap_or_default())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Default)]
struct Live {
    /// What only holds while AVA runs. Its `refused` stays empty: `view` fills it.
    state: SharedState,
    /// The mirror, as on disk.
    mirror: Mirror,
    /// The mirror was read from a file (or written since): a base for three-way merges. Without one (no file, an
    /// unreadable one, set aside after a restored `ava.json`), the next snapshot merges two ways, losing nothing.
    has_base: bool,
    /// The project's events are listened to.
    listening: bool,
    /// After a failed push, when to try again; the board stays online meanwhile.
    push_retry: Option<(Instant, Duration)>,
    /// The server no longer knows the project: listen again only after this.
    gone_until: Option<Instant>,
    /// The store's generation the last whole push saw, while nothing came from the server since: the board then has
    /// nothing to send until the store changes, and an idle pass skips the diff.
    pushed: Option<u64>,
}

impl Live {
    /// What the UI shows: the state with the refused changes, and a line about them unless something else is wrong.
    fn view(&self) -> SharedState {
        let mut state = self.state.clone();
        let conflicts = self.mirror.conflicts.iter().map(|(task_id, c)| {
            let theirs = self.mirror.tasks.get(task_id);
            let values: Vec<String> = c
                .fields
                .iter()
                .map(|f| format!("{f}: {}", preview(theirs.and_then(|t| t.get(f)))))
                .collect();
            RefusedChange {
                task_id: task_id.clone(),
                title: c.title.clone(),
                fields: c.fields.clone(),
                why: format!(
                    "Changed here and on the server while AVA had lost track of what it sent: yours is kept here, not \
                     sent. The server has {}.",
                    values.join("; ")
                ),
                conflict: true,
            }
        });
        let refused = self.mirror.refused.iter().map(|(task_id, r)| RefusedChange {
            task_id: task_id.clone(),
            title: r.title.clone(),
            fields: r.fields.clone(),
            why: r.why.clone(),
            conflict: false,
        });
        state.refused = conflicts.chain(refused).collect();
        if state.error.is_none() {
            let conflicts = self.mirror.conflicts.len();
            state.error = if conflicts > 0 {
                Some(match conflicts {
                    1 => "A task was changed here and on the server: pick which to keep.".to_owned(),
                    n => format!("{n} tasks were changed here and on the server: pick which to keep."),
                })
            } else {
                state.refused.first().map(|first| match state.refused.len() {
                    1 => format!("A change was refused by the sync server: {}", first.why),
                    n => format!("{n} changes were refused by the sync server: {}", first.why),
                })
            };
        }
        state
    }
}

/// A field's value in a line of text: what a conflict shows of the server's side.
fn preview(value: Option<&Value>) -> String {
    let text = match value {
        None | Some(Value::Null) => return "nothing".to_owned(),
        Some(Value::String(s)) if s.is_empty() => return "nothing".to_owned(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    };
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > 60 {
        format!("“{}…”", line.chars().take(60).collect::<String>())
    } else {
        format!("“{line}”")
    }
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

/// A project's live entry, made the first time from its mirror on disk: what the server said and refused before AVA
/// quit, so the edits made since are still sent and the refusals still shown.
fn entry_of<'a>(map: &'a mut HashMap<String, Live>, dir: &std::path::Path, id: &str) -> &'a mut Live {
    map.entry(id.to_owned()).or_insert_with(|| {
        let mirror = read_mirror(dir, id);
        Live {
            has_base: mirror.is_some(),
            mirror: mirror.unwrap_or_default(),
            ..Default::default()
        }
    })
}

/// Taken by whoever writes or removes a mirror file, before `live()`: the files follow the order of the changes.
static SAVING: Mutex<()> = Mutex::new(());

/// The only writer of a project's mirror: changes it in memory and on disk together, the file atomically. Called once
/// the store has what goes with the change, never before (the module's first invariant). A project no longer followed
/// is left alone.
fn commit(app: &impl Host, project_id: &str, f: impl FnOnce(&mut Mirror)) {
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = {
        let mut map = live();
        let Some(entry) = map.get_mut(project_id) else { return };
        f(&mut entry.mirror);
        serde_json::to_vec(&entry.mirror).unwrap_or_default()
    };
    let path = mirror_path(&app.store().dir(), project_id);
    if let Err(e) = write_private(&path, &bytes) {
        eprintln!("ava sync: could not save {}: {e}", path.display());
    }
}

/// Stops following a project for good (removed from it, or left): its live entry and its mirror go.
fn forget(app: &impl Host, project_id: &str) {
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    live().remove(project_id);
    let _ = std::fs::remove_file(mirror_path(&app.store().dir(), project_id));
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
    std::fs::rename(&tmp, path)?;
    // The rename itself, on disk.
    if let Some(dir) = path.parent()
        && let Ok(dir) = std::fs::File::open(dir)
    {
        let _ = dir.sync_all();
    }
    Ok(())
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

/// Tells the sync server this AVA reads a board's own columns (`workflow.rs`): it sends the tasks as they are. An older
/// AVA, without it, hears each task in the default column of the same kind.
fn columns_header() -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert("x-ava-columns", reqwest::header::HeaderValue::from_static("1"));
    headers
}

fn client(timeout: Option<Duration>) -> reqwest::blocking::Client {
    reqwest::blocking::Client::builder()
        .user_agent("AVA-Code")
        .default_headers(columns_header())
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

/// Refuses to change the columns of a shared board whose sync server keeps none (an older one): its members would
/// get tasks in columns they lack, and older AVAs among them would drop those tasks.
pub(crate) fn check_columns(project: &Project) -> Result<()> {
    if project.shared.is_none() {
        return Ok(());
    }
    let carried = live()
        .get(&project.id)
        .is_some_and(|entry| entry.mirror.workflow.is_some());
    if carried {
        Ok(())
    } else {
        Err(format!(
            "{}'s sync server can't carry a board's own columns yet: update it to change them.",
            project.name
        ))
    }
}

/// Refuses to change the properties of a shared board whose sync server keeps none (an older one): its members would
/// get values they cannot read.
pub(crate) fn check_properties(project: &Project) -> Result<()> {
    if project.shared.is_none() {
        return Ok(());
    }
    let carried = live()
        .get(&project.id)
        .is_some_and(|entry| entry.mirror.properties.is_some());
    if carried {
        Ok(())
    } else {
        Err(format!(
            "{}'s sync server can't carry properties yet: update it to change them.",
            project.name
        ))
    }
}

/// Refuses to change the sprints of a shared board whose sync server keeps none (an older one): its members would get
/// tasks planned into sprints they cannot see.
pub(crate) fn check_sprints(project: &Project) -> Result<()> {
    if project.shared.is_none() {
        return Ok(());
    }
    let carried = live()
        .get(&project.id)
        .is_some_and(|entry| entry.mirror.sprints.is_some());
    if carried {
        Ok(())
    } else {
        Err(format!(
            "{}'s sync server can't carry sprints yet: update it to use them.",
            project.name
        ))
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
    set_mirrors_aside(&app);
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
                    .chain(p.session_groups.iter().map(|g| g.path.clone()))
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
        let uuid = crate::wsl::Command::new("ioreg")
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
            crate::wsl::Command::new("hostname")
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
        let dir = app.store().dir();
        for (id, link) in &shared {
            let start_listening = {
                let mut map = live();
                let entry = entry_of(&mut map, &dir, id);
                entry.state.link = link.url();
                let gone = entry.gone_until.is_some_and(|until| Instant::now() < until);
                !gone && !std::mem::replace(&mut entry.listening, true)
            };
            if start_listening {
                let (app, tx, id, link) = (app.clone(), tx.clone(), id.clone(), link.clone());
                std::thread::spawn(move || listen(app, tx, id, link));
            }
            push(&app, id, link);
        }
        // Memory only: the mirror file stays, should the project come back (`forget` is for good).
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
        .default_headers(columns_header())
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

/// A project's mirror as last committed; an older AVA's file (tasks and order) too. None yet, or unreadable: none,
/// and the next snapshot merges without a base.
fn read_mirror(dir: &std::path::Path, project_id: &str) -> Option<Mirror> {
    let path = mirror_path(dir, project_id);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            eprintln!("ava sync: could not read {}: {e}", path.display());
            return None;
        }
    };
    serde_json::from_slice(&bytes)
        .inspect_err(|e| eprintln!("ava sync: {} could not be read: {e}", path.display()))
        .ok()
}

/// A project's mirror as last committed, empty when there is none.
#[cfg(test)]
fn load_mirror(dir: &std::path::Path, project_id: &str) -> Mirror {
    read_mirror(dir, project_id).unwrap_or_default()
}

/// After `ava.json` came back from a backup, the mirrors are newer than the store: their tasks the store lost would
/// be sent as deletes, their values as edits. They are set aside (kept, renamed), so every shared board merges with
/// the server's without a base at its next snapshot, losing nothing.
fn set_mirrors_aside(app: &impl Host) {
    if !app.store().restored() {
        return;
    }
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let dir = app.store().dir().join("sync-mirror");
    let aside = dir.with_file_name(format!(
        "sync-mirror.before-restore-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    match std::fs::rename(&dir, &aside) {
        Ok(()) => eprintln!(
            "ava sync: ava.json came back from a backup, the shared boards' mirrors are set aside in {}",
            aside.display()
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => eprintln!("ava sync: could not set {} aside: {e}", dir.display()),
    }
    let ids: Vec<String> = app.store().read(|d| d.projects.iter().map(|p| p.id.clone()).collect());
    let mut map = live();
    for id in ids {
        map.remove(&id);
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
            let entry = entry_of(&mut map, &app.store().dir(), &id);
            entry.state.online = false;
            entry.state.error = Some(error);
            // A request went with a session and failed otherwise: the sign-in is done.
            entry.state.sign_in = None;
            drop(map);
            changed(app, &id);
        }
        Msg::Removed(id) => {
            forget(app, &id);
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
            let entry = entry_of(&mut map, &app.store().dir(), &id);
            entry.state.online = false;
            entry.state.error = Some(format!("Sign in to {} to sync this board.", host_of(&server)));
            entry.state.sign_in = Some(server);
            drop(map);
            changed(app, &id);
        }
        Msg::Gone(id, error) => {
            let mut map = live();
            let entry = entry_of(&mut map, &app.store().dir(), &id);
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
    let task = crate::tasks::from_value(value)?;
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

/// A task as both sides have it. With `base` (the server's version the store last merged), three ways: `three_way`.
/// Without (no usable mirror, or a task the mirror lacks), two ways, and nothing is dropped: comments and activity are
/// both lists together, as the server merges them, and any other field that differs keeps the local value and is
/// returned as a conflict, held back until the user picks a side. The local task's own fields stay either way.
fn merge_task(base: Option<&Value>, ours: &Value, theirs: &Value, login: &str) -> (Value, Vec<String>) {
    if let Some(base) = base {
        return (with_own(three_way(base, ours, theirs), ours), Vec::new());
    }
    let (Some(o), Some(t)) = (ours.as_object(), theirs.as_object()) else {
        return (with_own(theirs.clone(), ours), Vec::new());
    };
    // Ours named as the server would name them, so an entry it already has under its real author is not doubled.
    let mut lists: Map<String, Value> = ["comments", "activity"]
        .into_iter()
        .filter_map(|k| Some((k.to_owned(), o.get(k)?.clone())))
        .collect();
    real_authors(&mut lists, Some(theirs), login);
    let mut out = t.clone();
    let mut conflicts = Vec::new();
    let keys: std::collections::BTreeSet<&String> = o.keys().chain(t.keys()).collect();
    for key in keys {
        if key == "id" || OWN_FIELDS.contains(&key.as_str()) || o.get(key) == t.get(key) {
            continue;
        }
        match key.as_str() {
            "comments" => {
                let merged = union(
                    t.get(key),
                    lists.get(key),
                    |c| c.get("id").map(Value::to_string),
                    "createdAt",
                );
                out.insert(key.clone(), merged);
            }
            "activity" => {
                let merged = union(t.get(key), lists.get(key), |a| Some(a.to_string()), "at");
                out.insert(key.clone(), merged);
            }
            _ => {
                match o.get(key) {
                    Some(value) => out.insert(key.clone(), value.clone()),
                    None => out.remove(key),
                };
                conflicts.push(key.clone());
            }
        }
    }
    (with_own(Value::Object(out), ours), conflicts)
}

/// Every item of both lists once, by `key`, theirs first and sorted by the `by` field: the server's own merge.
fn union(theirs: Option<&Value>, ours: Option<&Value>, key: impl Fn(&Value) -> Option<String>, by: &str) -> Value {
    let mut items: Vec<Value> = theirs.and_then(Value::as_array).cloned().unwrap_or_default();
    for item in ours.and_then(Value::as_array).into_iter().flatten() {
        let k = key(item);
        if k.is_some() && !items.iter().any(|i| key(i) == k) {
            items.push(item.clone());
        }
    }
    items.sort_by_key(|i| i.get(by).and_then(Value::as_u64).unwrap_or(0));
    Value::Array(items)
}

/// The order to keep when the server's (`server`) comes while the local one (`local`) may have moves not sent yet.
/// The moves are what changed since `base`, the server's order the store last took: the local tasks outside the
/// longest run kept in `base`'s order, and the local tasks `base` does not have. Each is put back after the task it
/// follows here, on the server's order, so a teammate's insert or move meanwhile stays too. Without a base, only the
/// tasks the server does not have are moves: the rest takes the server's order.
fn rebase_order(base: Option<&[String]>, local: &[String], server: &[String]) -> Vec<String> {
    let moved: HashSet<&String> = match base {
        Some(base) => {
            let rank: HashMap<&String, usize> = base.iter().enumerate().map(|(i, id)| (id, i)).collect();
            let kept = longest_increasing(local, |id| rank.get(id).copied());
            local.iter().filter(|id| !kept.contains(id)).collect()
        }
        None => local.iter().filter(|id| !server.contains(id)).collect(),
    };
    let mut out: Vec<String> = server.iter().filter(|id| !moved.contains(id)).cloned().collect();
    for (i, id) in local.iter().enumerate() {
        if !moved.contains(id) {
            continue;
        }
        let after = local[..i]
            .iter()
            .rev()
            .find_map(|prev| out.iter().position(|o| o == prev));
        out.insert(after.map_or(0, |at| at + 1), id.clone());
    }
    out
}

/// The items of `items` in the longest run whose `rank` grows (items without one are left out): patience sorting.
fn longest_increasing(items: &[String], rank: impl Fn(&String) -> Option<usize>) -> HashSet<&String> {
    let ranked: Vec<(usize, &String)> = items.iter().filter_map(|id| Some((rank(id)?, id))).collect();
    // `tails[k]`: the index in `ranked` of the smallest last rank of a run of k + 1; `prev`: each one's predecessor.
    let mut tails: Vec<usize> = Vec::new();
    let mut prev: Vec<Option<usize>> = vec![None; ranked.len()];
    for (i, (r, _)) in ranked.iter().enumerate() {
        let at = tails.partition_point(|&t| ranked[t].0 < *r);
        prev[i] = at.checked_sub(1).map(|k| tails[k]);
        if at == tails.len() {
            tails.push(i);
        } else {
            tails[at] = i;
        }
    }
    let mut kept = HashSet::new();
    let mut at = tails.last().copied();
    while let Some(i) = at {
        kept.insert(ranked[i].1);
        at = prev[i];
    }
    kept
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

/// The board's columns a snapshot or a `workflow` event carries; `None` from a server that keeps none. A list this AVA
/// would refuse (a kind missing, two columns of one id) is taken as the default columns.
fn workflow_in(value: &Value) -> Option<Vec<Column>> {
    let columns: Vec<Column> = serde_json::from_value(value.get("workflow")?.clone()).ok()?;
    if columns.is_empty() {
        return Some(columns);
    }
    Some(workflow::cleaned(columns).unwrap_or_default())
}

/// The server's columns, unless the ones here changed since the server last said them (`base`): those are sent with
/// the next push instead, the latest write winning as a whole. Without a base, the server's win over the default ones.
fn take_workflow(app: &impl Host, project_id: &str, base: Option<&[Column]>, theirs: &[Column]) {
    let store = app.store();
    let project = store.write(|d| {
        let project = d.projects.iter_mut().find(|p| p.id == project_id).ok_or("gone")?;
        let unchanged = match base {
            Some(base) => project.workflow == base,
            None => project.workflow.is_empty(),
        };
        if !unchanged || project.workflow == theirs {
            return Err("nothing to take".to_owned());
        }
        project.workflow = theirs.to_vec();
        Ok(project.clone())
    });
    if let Ok(project) = project {
        app.emit_json("project-changed", json!(&project));
    }
}

/// The project's properties a snapshot or a `properties` event carries; `None` from a server that keeps none. A list
/// this AVA would refuse is taken as none.
fn properties_in(value: &Value) -> Option<Vec<Property>> {
    let list: Vec<Property> = serde_json::from_value(value.get("properties")?.clone()).ok()?;
    Some(properties::cleaned(list))
}

/// The server's properties, unless the ones here changed since the server last said them (`base`): those are sent
/// with the next push instead, the latest write winning as a whole. Without a base, the server's win over none.
fn take_properties(app: &impl Host, project_id: &str, base: Option<&[Property]>, theirs: &[Property]) {
    let store = app.store();
    let project = store.write(|d| {
        let project = d.projects.iter_mut().find(|p| p.id == project_id).ok_or("gone")?;
        let unchanged = match base {
            Some(base) => project.properties == base,
            None => project.properties.is_empty(),
        };
        if !unchanged || project.properties == theirs {
            return Err("nothing to take".to_owned());
        }
        // The values a removed property or option leaves are kept: the AVA that removed it drops them from the
        // tasks, as edits of its own, and every reader ignores them meanwhile.
        project.properties = theirs.to_vec();
        Ok(project.clone())
    });
    if let Ok(project) = project {
        app.emit_json("project-changed", json!(&project));
    }
}

/// The project's sprints a snapshot or a `sprints` event carries; `None` from a server that keeps none. What this AVA
/// cannot read counts as none.
fn sprints_in(value: &Value) -> Option<Sprints> {
    let sprints = value.get("sprints")?;
    Some(
        serde_json::from_value::<Sprints>(sprints.clone())
            .unwrap_or_default()
            .shared(),
    )
}

/// The server's sprints, unless the ones here changed since the server last said them (`base`): those are sent with
/// the next push instead, the latest write winning as a whole. Without a base, the server's win over none. Each
/// copy's own (capacity, a closed sprint's members' loads: `Sprints::shared`) is never sent and stays.
fn take_sprints(app: &impl Host, project_id: &str, base: Option<&Sprints>, theirs: &Sprints) {
    let store = app.store();
    let project = store.write(|d| {
        let project = d.projects.iter_mut().find(|p| p.id == project_id).ok_or("gone")?;
        let mine = project.sprints.shared();
        let unchanged = match base {
            Some(base) => mine == base.shared(),
            None => project.sprints.is_unused(),
        };
        if !unchanged || mine == theirs.shared() {
            return Err("nothing to take".to_owned());
        }
        project.sprints = crate::sprints::with_own(project, theirs);
        Ok(project.clone())
    });
    if let Ok(project) = project {
        app.emit_json("project-changed", json!(&project));
    }
}

fn to_task(value: &Value) -> Option<Task> {
    crate::tasks::from_value(value)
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
    let link = app
        .store()
        .read(|d| d.projects.iter().find(|p| p.id == id).and_then(|p| p.shared.clone()));
    let (old_mirror, login, no_base) = {
        let mut map = live();
        let entry = entry_of(&mut map, &app.store().dir(), id);
        let s = &mut entry.state;
        s.synced = true;
        s.online = true;
        s.error = None;
        s.sign_in = None;
        s.login = snapshot["login"].as_str().map(str::to_owned);
        s.role = snapshot["role"].as_str().map(str::to_owned);
        s.auto_accept = snapshot["autoAccept"].as_bool().unwrap_or(false);
        s.members = snapshot["members"].as_array().cloned().unwrap_or_default();
        s.requests = snapshot["requests"].as_array().cloned().unwrap_or_default();
        s.claims = snapshot["claims"].as_array().cloned().unwrap_or_default();
        s.collects_usage = snapshot["collectsUsage"].as_bool().unwrap_or(false);
        entry.gone_until = None;
        let login = s.login.clone().unwrap_or_default();
        // Why there is no base to merge against, if there is none.
        let no_base = if !entry.has_base {
            Some("no mirror, or an unreadable one")
        } else if entry.mirror.link.as_ref().is_some_and(|l| Some(l) != link.as_ref()) {
            Some("a mirror of another link")
        } else {
            None
        };
        (no_base.is_none().then(|| entry.mirror.clone()), login, no_base)
    };
    let mut found: Vec<(String, Conflict)> = Vec::new();
    write_tasks(app, id, |tasks| {
        let local: HashMap<String, Value> = tasks
            .iter()
            .filter_map(|t| Some((t.id.clone(), serde_json::to_value(t).ok()?)))
            .collect();
        let local_order: Vec<String> = tasks.iter().map(|t| t.id.clone()).collect();
        let mut merged: Vec<Task> = Vec::new();
        for theirs in &server {
            let Some(task_id) = theirs["id"].as_str() else { continue };
            let base = old_mirror.as_ref().and_then(|m| m.tasks.get(task_id));
            let value = match (base, local.get(task_id)) {
                (base, Some(ours)) => {
                    let (value, fields) = merge_task(base, ours, theirs, &login);
                    if !fields.is_empty() {
                        let conflict = Conflict {
                            digest: held(&value, &fields),
                            title: value["title"].as_str().unwrap_or_default().to_owned(),
                            fields,
                        };
                        found.push((task_id.to_owned(), conflict));
                    }
                    value
                }
                // Deleted here and not sent yet: the delete goes with the next push, unless the server changed the
                // task meanwhile.
                (Some(base), None) if base == theirs => continue,
                _ => theirs.clone(),
            };
            if let Some(task) = to_task(&value) {
                merged.push(task);
            }
        }
        // Local tasks the server does not have: new here (sent next), or deleted there since the last snapshot. Without
        // a base nothing tells the two apart: they are kept, and sent as new.
        for task in tasks.iter() {
            let known = old_mirror.as_ref().is_some_and(|m| m.tasks.contains_key(&task.id));
            if !server.iter().any(|t| t["id"] == json!(task.id)) && !known {
                merged.push(task.clone());
            }
        }
        let base_order = old_mirror.as_ref().map(|m| m.order.as_slice());
        sort_by_order(&mut merged, &rebase_order(base_order, &local_order, &order));
        *tasks = merged;
    });
    let their_workflow = workflow_in(snapshot);
    if let Some(theirs) = &their_workflow {
        let base = old_mirror.as_ref().and_then(|m| m.workflow.clone());
        take_workflow(app, id, base.as_deref(), theirs);
    }
    let their_properties = properties_in(snapshot);
    if let Some(theirs) = &their_properties {
        let base = old_mirror.as_ref().and_then(|m| m.properties.clone());
        take_properties(app, id, base.as_deref(), theirs);
    }
    let their_sprints = sprints_in(snapshot);
    if let Some(theirs) = &their_sprints {
        let base = old_mirror.as_ref().and_then(|m| m.sprints.clone());
        take_sprints(app, id, base.as_ref(), theirs);
    }
    if let Some(why) = no_base {
        let titles: Vec<&str> = found.iter().map(|(_, c)| c.title.as_str()).collect();
        eprintln!(
            "ava sync: {id} had {why}: merged with the server's board without dropping anything; {} task(s) changed on \
             both sides kept here and held until the user picks: {}",
            found.len(),
            titles.join(", ")
        );
    }
    let server: BTreeMap<String, Value> = server
        .into_iter()
        .filter_map(|t| Some((t["id"].as_str()?.to_owned(), t)))
        .collect();
    commit(app, id, |m| {
        if no_base.is_some() {
            *m = Mirror::default();
        }
        m.tasks = server;
        m.order = order;
        m.link = link;
        m.workflow = their_workflow;
        m.properties = their_properties;
        m.sprints = their_sprints;
        m.conflicts.extend(found);
    });
    if let Some(entry) = live().get_mut(id) {
        entry.has_base = true;
    }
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
            let (base, login) = live().get(id).map_or((None, String::new()), |entry| {
                (
                    entry.mirror.tasks.get(&task_id).cloned(),
                    entry.state.login.clone().unwrap_or_default(),
                )
            });
            let mut found = None;
            write_tasks(app, id, |tasks| match tasks.iter_mut().find(|t| t.id == task_id) {
                Some(task) => {
                    let ours = serde_json::to_value(&*task).unwrap_or_default();
                    let (value, fields) = merge_task(base.as_ref(), &ours, &theirs, &login);
                    if !fields.is_empty() {
                        found = Some(Conflict {
                            digest: held(&value, &fields),
                            title: value["title"].as_str().unwrap_or_default().to_owned(),
                            fields,
                        });
                    }
                    if let Some(merged) = to_task(&value) {
                        *task = merged;
                    }
                }
                None => {
                    if let Some(task) = to_task(&theirs) {
                        tasks.push(task);
                    }
                }
            });
            commit(app, id, |m| {
                if let Some(conflict) = found {
                    m.conflicts.insert(task_id.clone(), conflict);
                }
                m.tasks.insert(task_id, theirs);
            });
        }
        Some("deleted") => {
            let Some(task_id) = event["id"].as_str().map(str::to_owned) else {
                return;
            };
            write_tasks(app, id, |tasks| tasks.retain(|t| t.id != task_id));
            commit(app, id, |m| {
                m.tasks.remove(&task_id);
            });
        }
        Some("order") => {
            let order: Vec<String> = serde_json::from_value(event["order"].clone()).unwrap_or_default();
            let base = live()
                .get(id)
                .map(|entry| entry.mirror.order.clone())
                .unwrap_or_default();
            // Moves made here and not sent yet are played again on the new order.
            write_tasks(app, id, |tasks| {
                let local: Vec<String> = tasks.iter().map(|t| t.id.clone()).collect();
                sort_by_order(tasks, &rebase_order(Some(&base), &local, &order));
            });
            commit(app, id, |m| m.order = order);
        }
        Some("workflow") => {
            let Some(theirs) = workflow_in(event) else { return };
            let base = live().get(id).and_then(|entry| entry.mirror.workflow.clone());
            take_workflow(app, id, base.as_deref(), &theirs);
            commit(app, id, |m| m.workflow = Some(theirs));
        }
        Some("properties") => {
            let Some(theirs) = properties_in(event) else { return };
            let base = live().get(id).and_then(|entry| entry.mirror.properties.clone());
            take_properties(app, id, base.as_deref(), &theirs);
            commit(app, id, |m| m.properties = Some(theirs));
        }
        Some("sprints") => {
            let Some(theirs) = sprints_in(event) else { return };
            let base = live().get(id).and_then(|entry| entry.mirror.sprints.clone());
            take_sprints(app, id, base.as_ref(), &theirs);
            commit(app, id, |m| m.sprints = Some(theirs));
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
/// on the board's MCP server (`board::actor_of`), the lead and the bots (`board::actor`, `bots::display_name`), people
/// added from a pull request (`assignees.rs`). A new kind goes in this list: a test proves the sync server takes each
/// once `real_authors` named it.
#[cfg(test)]
const LOCAL_AUTHORS: [&str; 15] = [
    crate::tasks::YOU,
    crate::tasks::AGENT,
    "agent/claude",
    "agent/codex",
    "agent/my-agent-2",
    "Lead",
    // Hermes, the lead before it was removed (2026-12-12): its old comments and activity still sync.
    "Hermes",
    "GitHub",
    // A workflow rule's changes (automations.rs `ACTOR`).
    "Automation",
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
    // A field this AVA always writes but the server's task lacks (written by an older AVA) is no change while empty:
    // an upgrade does not send every task of the board again.
    let unchanged = |k: &str, v: &Value| match base.get(k) {
        Some(b) => b == v,
        None => (k == "properties" && v.as_object().is_some_and(Map::is_empty)) || (k == "sprintId" && v.is_null()),
    };
    let mut fields: Map<String, Value> = ours
        .iter()
        .filter(|(k, v)| !unchanged(k, v) && !OWN_FIELDS.contains(&k.as_str()))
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
    let (login, base) = {
        let map = live();
        let Some(entry) = map.get(id) else { return };
        let s = &entry.state;
        if !s.synced || !s.online || s.role.as_deref().is_none_or(|r| r == "viewer") {
            return;
        }
        if entry.push_retry.is_some_and(|(at, _)| Instant::now() < at) {
            return;
        }
        // Nothing changed here or came from the server since the last whole push: nothing to send.
        if entry.pushed == Some(generation) {
            return;
        }
        (s.login.clone().unwrap_or_default(), entry.mirror.clone())
    };
    let Mirror {
        tasks: mirror,
        order,
        refused,
        conflicts,
        link: _,
        workflow: their_workflow,
        properties: their_properties,
        sprints: their_sprints,
    } = base;
    // The columns first, so the tasks moved out of a removed one land in columns the others already have.
    if let Some(theirs) = their_workflow {
        let ours = app.store().read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .map(|p| p.workflow.clone())
                .unwrap_or_default()
        });
        if ours != theirs {
            let path = format!("/projects/{}/workflow", link.id);
            match http(
                reqwest::Method::PUT,
                &link.server,
                &path,
                Some(json!({ "workflow": ours })),
            ) {
                Ok(_) => commit(app, id, |m| m.workflow = Some(ours)),
                Err(e) => return failed(app, id, &e),
            }
        }
    }
    // The properties before the tasks too, so the values the tasks get are of properties the others have.
    if let Some(theirs) = their_properties {
        let ours = app.store().read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .map(|p| p.properties.clone())
                .unwrap_or_default()
        });
        if ours != theirs {
            let path = format!("/projects/{}/properties", link.id);
            match http(
                reqwest::Method::PUT,
                &link.server,
                &path,
                Some(json!({ "properties": ours })),
            ) {
                Ok(_) => commit(app, id, |m| m.properties = Some(ours)),
                Err(e) => return failed(app, id, &e),
            }
        }
    }
    // The sprints before the tasks too, so the sprints the tasks are planned into are ones the others have.
    if let Some(theirs) = their_sprints {
        let ours = app.store().read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .map(|p| p.sprints.shared())
                .unwrap_or_default()
        });
        if ours != theirs.shared() {
            let path = format!("/projects/{}/sprints", link.id);
            match http(
                reqwest::Method::PUT,
                &link.server,
                &path,
                Some(json!({ "sprints": ours })),
            ) {
                Ok(_) => commit(app, id, |m| m.sprints = Some(ours)),
                Err(e) => return failed(app, id, &e),
            }
        }
    }
    // Refused changes still waiting: those of tasks that did not change since. Conflicts still held: those whose
    // fields were not edited since.
    let mut still_refused = BTreeMap::new();
    let mut still_conflicted = BTreeMap::new();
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
        // Fields held in a conflict: not sent, and kept here whatever the server answers.
        let mut kept: Vec<String> = Vec::new();
        if let Some(conflict) = conflicts.get(task_id).filter(|c| held(ours, &c.fields) == c.digest) {
            for field in &conflict.fields {
                fields.remove(field);
            }
            kept.clone_from(&conflict.fields);
            still_conflicted.insert(task_id.to_owned(), conflict.clone());
        }
        if fields.is_empty() {
            continue;
        }
        real_authors(&mut fields, base, &login);
        let digest = fingerprint(&fields);
        if let Some(refusal) = refused.get(task_id).filter(|r| r.digest == digest) {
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
                    // Deleted on the server meanwhile: here too, and not a delete to send.
                    write_tasks(app, id, |tasks| tasks.retain(|t| t.id != task_id));
                    commit(app, id, |m| {
                        m.tasks.remove(task_id);
                    });
                    continue;
                };
                write_tasks(app, id, |tasks| {
                    if let Some(task) = tasks.iter_mut().find(|t| t.id == task_id) {
                        let now = serde_json::to_value(&*task).unwrap_or_default();
                        let mut merged = with_own(three_way(ours, &now, &theirs), &now);
                        if let Some(out) = merged.as_object_mut() {
                            for field in &kept {
                                match now.get(field) {
                                    Some(value) => out.insert(field.clone(), value.clone()),
                                    None => out.remove(field),
                                };
                            }
                        }
                        if let Some(merged) = to_task(&merged) {
                            *task = merged;
                        }
                    }
                });
                commit(app, id, |m| {
                    m.tasks.insert(task_id.to_owned(), theirs);
                });
            }
            // Refused for good (a change the server will never take): kept here, the rest still goes.
            Err(e) if matches!(e.status, 400 | 409 | 413 | 422) => {
                let refusal = Refusal {
                    digest,
                    title: ours["title"].as_str().unwrap_or_default().to_owned(),
                    fields: fields.keys().cloned().collect(),
                    why: e.message(),
                };
                eprintln!(
                    "ava sync: the server refused \"{}\" ({}): {}",
                    refusal.title,
                    refusal.fields.join(", "),
                    refusal.why
                );
                // Kept at once too, should a later step of this push fail or AVA quit.
                let kept = refusal.clone();
                commit(app, id, |m| {
                    m.refused.insert(task_id.to_owned(), kept);
                });
                still_refused.insert(task_id.to_owned(), refusal);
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
            Ok(_) => commit(app, id, |m| {
                m.tasks.remove(task_id);
            }),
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
            Ok(_) => commit(app, id, |m| m.order = ids),
            Err(e) => return failed(app, id, &e),
        }
    }
    // Everything went, but what the server refused and the conflicts: the refusals of tasks changed since go, the
    // conflicts whose fields were edited since (the user's answer) too, and a later failure starts its backoff afresh.
    let refusals_changed = live()
        .get(id)
        .is_some_and(|e| e.mirror.refused != still_refused || e.mirror.conflicts != still_conflicted);
    if refusals_changed {
        commit(app, id, |m| {
            m.refused = still_refused;
            m.conflicts = still_conflicted;
        });
    }
    let error_cleared = {
        let mut map = live();
        let Some(entry) = map.get_mut(id) else { return };
        entry.push_retry = None;
        entry.pushed = Some(generation);
        entry.state.error.take().is_some()
    };
    if refusals_changed || error_cleared {
        changed(app, id);
    }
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
    let out = crate::wsl::Command::new("git")
        .args(["-C", folder, "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .ok()?;
    let branch = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (out.status.success() && !branch.is_empty() && branch != "HEAD").then_some(branch)
}

/// The repository a folder belongs to, the same for all its worktrees: its git common dir.
fn repository_of(folder: &str) -> Option<std::path::PathBuf> {
    let out = crate::wsl::Command::new("git")
        .args(["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"])
        .output()
        .ok()?;
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    // Windows: git printed the Linux path, in WSL.
    let dir = crate::wsl::native_path(&dir);
    (out.status.success() && !dir.as_os_str().is_empty()).then(|| std::fs::canonicalize(&dir).unwrap_or(dir))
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
    // Agents at a multi-repo session's folder (no repository there) hold its branch.
    let groups: Vec<(String, String)> = app.store().read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| {
                p.session_groups
                    .iter()
                    .map(|g| (g.path.clone(), g.branch.clone()))
                    .collect()
            })
            .unwrap_or_default()
    });
    let mut branches: Vec<String> = if groups.is_empty() {
        Vec::new()
    } else {
        crate::status::agent_folders()
            .iter()
            .filter_map(|cwd| {
                groups
                    .iter()
                    .find(|(path, _)| std::path::Path::new(cwd).starts_with(path))
                    .map(|(_, branch)| branch.clone())
            })
            .collect()
    };
    let Some(repository) = folder.as_deref().and_then(repository_of) else {
        branches.sort();
        branches.dedup();
        return branches;
    };
    branches.extend(
        agents
            .iter()
            .filter(|(repo, _)| *repo == repository)
            .map(|(_, branch)| branch.clone()),
    );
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
                        entry_of(&mut live(), &app.store().dir(), &project.id).state.warning = warning;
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
        let output = crate::wsl::Command::new("git")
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
                properties: Default::default(),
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
                place: None,
                remote: None,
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
    state_of(store.inner(), &project_id)
}

/// A shared project's view, read from its mirror on disk if the sync has not seen it yet: not synced (connecting), and
/// the changes refused before AVA quit.
fn state_of(store: &Store, project_id: &str) -> Option<SharedState> {
    let link = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| p.shared.clone())
    })?;
    let mut map = live();
    let entry = entry_of(&mut map, &store.dir(), project_id);
    entry.state.link = link.url();
    Some(entry.view())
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

/// A sign-in to a sync server under way: the code to enter on GitHub (or GitLab), where, and the server's handle to
/// follow it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncDevice {
    pub handle: String,
    pub user_code: String,
    pub verification_uri: String,
    /// Seconds between two polls.
    pub interval: u64,
    /// `github` or `gitlab`; an older server says nothing: GitHub.
    #[serde(default = "github_provider")]
    pub provider: String,
}

fn github_provider() -> String {
    "github".to_owned()
}

/// What a sync server signs people in with: GitHub, and a GitLab instance (its host) when it has an application there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProviders {
    pub github: bool,
    pub gitlab: Option<String>,
}

/// The server's sign-ins; an older server, which cannot say, signs in with GitHub only.
fn providers_of(server: &str) -> SyncProviders {
    let answer = client(Some(Duration::from_secs(10)))
        .get(format!("{}/auth/providers", server_key(server)))
        .send()
        .ok()
        .filter(|r| r.status().is_success())
        .and_then(|r| r.json::<SyncProviders>().ok());
    answer.unwrap_or(SyncProviders {
        github: true,
        gitlab: None,
    })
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

/// Starts signing in to `server`: GitHub's device flow (or GitLab's, `provider` "gitlab"), through the server.
pub(crate) fn begin_sign_in(server: &str, provider: Option<&str>) -> Result<SyncDevice> {
    let body = match provider {
        Some("gitlab") => json!({ "provider": "gitlab" }),
        _ => json!({}),
    };
    let answer = auth_call(server, "/auth/device", body)?;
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
pub async fn sync_sign_in(server: String, provider: Option<String>) -> Result<SyncDevice> {
    tauri::async_runtime::spawn_blocking(move || begin_sign_in(&server, provider.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// What `server` signs people in with: GitHub, and GitLab when it has an application there.
#[tauri::command]
pub async fn sync_sign_in_providers(server: String) -> Result<SyncProviders> {
    tauri::async_runtime::spawn_blocking(move || Ok(providers_of(&server)))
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
    let link = SharedLink {
        server: server.clone(),
        id: id.to_owned(),
    };
    let project = store.write(|d| {
        let p = crate::projects::find(d, &project_id)?;
        p.shared = Some(link.clone());
        Ok(p.clone())
    })?;
    // The base of the first merge: the board as it was sent. An edit made before the first snapshot is then an edit,
    // sent, not a conflict.
    let tasks = project
        .tasks
        .iter()
        .filter_map(|t| {
            let mut value = serde_json::to_value(t).ok()?;
            value.as_object_mut()?.retain(|k, _| !OWN_FIELDS.contains(&k.as_str()));
            let value = normalize(&value)?;
            Some((t.id.clone(), value))
        })
        .collect();
    set_base(
        app,
        &project_id,
        Mirror {
            tasks,
            order: project.tasks.iter().map(|t| t.id.clone()).collect(),
            link: Some(link),
            ..Default::default()
        },
    );
    app.emit_json("project-changed", json!(&project));
    Ok(project)
}

/// Writes a project's first mirror, unless a snapshot already gave it one.
fn set_base(app: &impl Host, project_id: &str, mirror: Mirror) {
    let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = {
        let mut map = live();
        let entry = entry_of(&mut map, &app.store().dir(), project_id);
        if entry.has_base {
            return;
        }
        entry.mirror = mirror;
        entry.has_base = true;
        serde_json::to_vec(&entry.mirror).unwrap_or_default()
    };
    let path = mirror_path(&app.store().dir(), project_id);
    if let Err(e) = write_private(&path, &bytes) {
        eprintln!("ava sync: could not save {}: {e}", path.display());
    }
}

/// Settles conflicts (one task's, or all): `keep_mine` lets the local values go to the server at the next push; else
/// the server's values replace them here.
#[tauri::command]
pub async fn resolve_shared_conflict(
    app: AppHandle,
    project_id: String,
    task_id: Option<String>,
    keep_mine: bool,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || resolve(&app, &project_id, task_id.as_deref(), keep_mine))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn resolve(app: &impl Host, project_id: &str, task_id: Option<&str>, keep_mine: bool) -> Result<()> {
    let (settled, server) = {
        let map = live();
        let entry = map.get(project_id).ok_or("This board is not followed.")?;
        // Each task's conflicting fields.
        let settled: Vec<(String, Vec<String>)> = entry
            .mirror
            .conflicts
            .iter()
            .filter(|(id, _)| task_id.is_none_or(|t| t == id.as_str()))
            .map(|(id, c)| (id.clone(), c.fields.clone()))
            .collect();
        (settled, entry.mirror.tasks.clone())
    };
    if !keep_mine {
        write_tasks(app, project_id, |tasks| {
            for (id, fields) in &settled {
                let (Some(task), Some(theirs)) = (tasks.iter_mut().find(|t| &t.id == id), server.get(id)) else {
                    continue;
                };
                let mut value = serde_json::to_value(&*task).unwrap_or_default();
                if let Some(out) = value.as_object_mut() {
                    for field in fields {
                        match theirs.get(field) {
                            Some(v) => out.insert(field.clone(), v.clone()),
                            None => out.remove(field),
                        };
                    }
                }
                if let Some(theirs) = to_task(&value) {
                    *task = theirs;
                }
            }
        });
    }
    commit(app, project_id, |m| {
        for (id, _) in &settled {
            m.conflicts.remove(id);
        }
    });
    if let Some(entry) = live().get_mut(project_id) {
        entry.pushed = None;
    }
    changed(app, project_id);
    Ok(())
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
                open_tasks: p.tasks.iter().filter(|t| is_open(p, t)).count(),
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

fn is_open(project: &Project, task: &Task) -> bool {
    !task.archived && !workflow::is_done(project, &task.status)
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
    while Instant::now() < until && !live().get(to).is_some_and(|l| l.state.synced && l.state.online) {
        std::thread::sleep(Duration::from_millis(200));
    }
    let store = app.store();
    let project = store.write(|d| {
        let from = d
            .projects
            .iter()
            .find(|p| p.id == from)
            .ok_or("The local project is gone.")?;
        let source: Vec<(Task, workflow::Category)> = from
            .tasks
            .iter()
            .filter(|t| is_open(from, t))
            .map(|t| (t.clone(), workflow::category(from, &t.status)))
            .collect();
        let ids: HashMap<String, String> = source
            .iter()
            .map(|(t, _)| (t.id.clone(), uuid::Uuid::new_v4().to_string()))
            .collect();
        let from_properties = from.clone();
        let target = crate::projects::find(d, to)?;
        check_writable(target)?;
        for (mut task, category) in source {
            // The values of the properties both have, by name.
            task.properties = properties::carried(&from_properties, target, &task.properties);
            // Sprints are each board's own.
            task.sprint_id = None;
            // The shared board may have columns of its own: a column it lacks becomes its first of the same kind.
            if workflow::column(target, &task.status).is_none() {
                task.status = workflow::first(target, category);
            }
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
        forget(&app, &project_id);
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
        // A task an older AVA wrote has no properties: none here is no change, a value is one.
        let ours = json!({ "id": "t", "title": "A", "comments": [{ "id": "c1" }, { "id": "c2" }], "properties": {} });
        assert!(diff(Some(&base), &ours).is_empty());
        let ours = json!({ "id": "t", "title": "A", "comments": [{ "id": "c1" }, { "id": "c2" }], "properties": { "p": ["o"] } });
        assert_eq!(diff(Some(&base), &ours)["properties"], json!({ "p": ["o"] }));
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
            let ok = crate::wsl::Command::new("git")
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
        let branch = crate::wsl::Command::new("git")
            .args(["-C", &folder, "branch", "--show-current"])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&branch.stdout).trim(), "my-store-shared-2");
        let _ = std::fs::remove_dir_all(&root);
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn unsent_moves_replay_on_the_servers_order() {
        let order = |base: Option<&[&str]>, local: &[&str], server: &[&str]| {
            let base = base.map(ids);
            rebase_order(base.as_deref(), &ids(local), &ids(server))
        };
        // Nothing moved here: the server's order.
        assert_eq!(order(Some(&["a", "b"]), &["a", "b"], &["b", "a"]), ["b", "a"]);
        // c to the top here, x inserted there.
        assert_eq!(
            order(Some(&["a", "b", "c"]), &["c", "a", "b"], &["a", "x", "b", "c"]),
            ["c", "a", "x", "b"]
        );
        // a to the end here, b moved first there.
        assert_eq!(
            order(Some(&["a", "b", "c"]), &["b", "c", "a"], &["b", "a", "c"]),
            ["b", "c", "a"]
        );
        // A new task here, after b; c deleted there.
        assert_eq!(
            order(Some(&["a", "b", "c"]), &["a", "b", "n", "c"], &["a", "b"]),
            ["a", "b", "n"]
        );
        // Without a base: the server's order, the tasks it lacks after the one they follow here.
        assert_eq!(order(None, &["b", "n", "a"], &["a", "b"]), ["a", "b", "n"]);
    }

    #[test]
    fn a_merge_without_a_base_drops_nothing() {
        let ours = json!({
            "id": "t", "title": "Mine", "status": "todo", "serviceIds": ["web"],
            "comments": [{ "id": "c1", "author": "theo", "body": "a", "createdAt": 1 },
                         { "id": "c2", "author": "you", "body": "b", "createdAt": 3 }],
            "activity": [{ "at": 1, "actor": "you", "action": "created" }],
        });
        let theirs = json!({
            "id": "t", "title": "Theirs", "status": "todo", "serviceIds": [],
            "comments": [{ "id": "c1", "author": "theo", "body": "a", "createdAt": 1 },
                         { "id": "c3", "author": "bob", "body": "c", "createdAt": 2 }],
            "activity": [{ "at": 1, "actor": "theo", "action": "created" }],
        });
        let (merged, conflicts) = merge_task(None, &ours, &theirs, "theo");
        assert_eq!(conflicts, ["title"]);
        assert_eq!(merged["title"], "Mine");
        assert_eq!(merged["serviceIds"], json!(["web"]), "own fields stay");
        let comments: Vec<&str> = merged["comments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect();
        assert_eq!(comments, ["c1", "c3", "c2"], "both sides' comments");
        assert_eq!(
            merged["comments"][2]["author"], "theo",
            "named as the server names them"
        );
        assert_eq!(
            merged["activity"],
            json!([{ "at": 1, "actor": "theo", "action": "created" }]),
            "the same entry once"
        );
        // With a base, three ways and no conflict.
        let (merged, conflicts) = merge_task(Some(&theirs), &ours, &theirs, "theo");
        assert!(conflicts.is_empty());
        assert_eq!(merged["title"], "Mine");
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
        live().get(id).is_some_and(|l| l.state.synced && l.state.online)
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
            == crate::tasks::Status::DONE));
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
            == crate::tasks::Status::IN_PROGRESS));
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
    fn the_columns_travel_with_the_board() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let project = |host: &TestHost| {
            host.store()
                .read(|d| d.projects.iter().find(|p| p.id == id).unwrap().clone())
        };
        // Not synced yet: the server may keep no columns, so none change.
        assert!(check_columns(&project(&host)).is_err());
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert!(check_columns(&project(&host)).is_ok(), "this server keeps them");
        let workflow = |host: &TestHost| {
            host.store()
                .read(|d| d.projects.iter().find(|p| p.id == id).unwrap().workflow.clone())
        };
        // Theo adds a column here: it goes to the server with the next push.
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                let mut columns = workflow::default_columns().to_vec();
                columns.insert(
                    7,
                    Column {
                        id: String::new(),
                        name: "Testing in staging".into(),
                        colour: Some("warning".into()),
                        category: workflow::Category::Review,
                        hidden: false,
                    },
                );
                workflow::apply(p, columns, &HashMap::new(), crate::tasks::YOU).map(|_| ())
            })
            .unwrap();
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["workflow"][7]["id"], "testingInStaging");
        // Bob renames it there: the change reaches this board.
        let mut theirs: Vec<Value> = snapshot["workflow"].as_array().unwrap().clone();
        theirs[7]["name"] = json!("Staging");
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/workflow", link.id),
            Some(json!({ "workflow": theirs })),
        );
        assert!(pump(&host, &rx, || workflow(&host)
            .get(7)
            .is_some_and(|c| c.name == "Staging")));
        // Nothing to send back.
        assert_eq!(
            live().get(&id).unwrap().mirror.workflow.as_ref(),
            Some(&workflow(&host))
        );
    }

    #[test]
    fn the_properties_travel_with_the_board() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let project = |host: &TestHost| {
            host.store()
                .read(|d| d.projects.iter().find(|p| p.id == id).unwrap().clone())
        };
        // Not synced yet: the server may keep no properties, so none change.
        assert!(check_properties(&project(&host)).is_err());
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert!(check_properties(&project(&host)).is_ok(), "this server keeps them");
        // Theo adds a property here and gives the task a value: both go with the next push.
        let task_id = project(&host).tasks[0].id.clone();
        host.store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                properties::apply(
                    p,
                    vec![Property {
                        id: "project".into(),
                        name: "Project".into(),
                        kind: properties::Kind::MultiSelect,
                        options: vec![properties::Choice {
                            id: "odp".into(),
                            name: "ODP".into(),
                            colour: None,
                        }],
                    }],
                )?;
                let mut fields = crate::tasks::TaskFields::of(&p.tasks[0]);
                fields.properties = Some([("project".to_owned(), vec!["odp".to_owned()])].into());
                crate::tasks::update(p, &task_id, fields, crate::tasks::YOU)
            })
            .unwrap();
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["properties"][0]["name"], "Project");
        assert_eq!(snapshot["tasks"][0]["properties"], json!({ "project": ["odp"] }));
        // Bob renames it there: the change reaches this board.
        let mut theirs: Vec<Value> = snapshot["properties"].as_array().unwrap().clone();
        theirs[0]["name"] = json!("Client");
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/properties", link.id),
            Some(json!({ "properties": theirs })),
        );
        assert!(pump(&host, &rx, || project(&host)
            .properties
            .first()
            .is_some_and(|p| p.name == "Client")));
        assert_eq!(
            live().get(&id).unwrap().mirror.properties.as_ref(),
            Some(&project(&host).properties)
        );
        // Bob clears the task's value: the cleared value reaches this board too.
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "properties": {} } })),
        );
        assert!(pump(&host, &rx, || project(&host).tasks[0].properties.is_empty()));
    }

    #[test]
    fn the_sprints_travel_with_the_board() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let project = |host: &TestHost| {
            host.store()
                .read(|d| d.projects.iter().find(|p| p.id == id).unwrap().clone())
        };
        // Not synced yet: the server may keep no sprints, so none change.
        assert!(check_sprints(&project(&host)).is_err());
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert!(check_sprints(&project(&host)).is_ok(), "this server keeps them");
        // Theo turns sprints on, adds one and plans the task into it: all go with the next push.
        let task_id = project(&host).tasks[0].id.clone();
        let sprint_id = host
            .store()
            .write(|d| {
                let p = crate::projects::find(d, &id)?;
                p.sprints.enabled = true;
                let mut sprint = crate::sprints::following(p, None, crate::sprints::today());
                sprint.capacity.insert(crate::tasks::YOU.into(), 8);
                let sprint_id = crate::sprints::save(p, sprint)?;
                let mut fields = crate::tasks::TaskFields::of(&p.tasks[0]);
                fields.sprint_id = Some(Some(sprint_id.clone()));
                crate::tasks::update(p, &task_id, fields, crate::tasks::YOU)?;
                Ok(sprint_id)
            })
            .unwrap();
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["sprints"]["enabled"], true);
        assert_eq!(snapshot["sprints"]["list"][0]["id"], json!(sprint_id));
        assert_eq!(snapshot["tasks"][0]["sprintId"], json!(sprint_id));
        // Capacity goes by this copy's ids (`you` is whoever reads it): it stays here.
        assert_eq!(snapshot["sprints"]["list"][0]["capacity"], json!({}));
        // Bob renames it there: the change reaches this board.
        let mut theirs = snapshot["sprints"].clone();
        theirs["list"][0]["name"] = json!("Launch");
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/sprints", link.id),
            Some(json!({ "sprints": theirs })),
        );
        assert!(pump(&host, &rx, || project(&host)
            .sprints
            .list
            .first()
            .is_some_and(|s| s.name == "Launch")));
        assert_eq!(project(&host).sprints.list[0].capacity.get("you"), Some(&8));
        // A change of capacity here is no change for the server: nothing is sent.
        host.store()
            .write(|d| {
                crate::projects::find(d, &id)?.sprints.list[0]
                    .capacity
                    .insert(crate::tasks::YOU.into(), 5);
                Ok::<_, String>(())
            })
            .unwrap();
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["sprints"]["list"][0]["name"], "Launch");
        assert_eq!(snapshot["sprints"]["list"][0]["capacity"], json!({}));
        // Bob takes the task out of it: the cleared sprint reaches this board too.
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "sprintId": null } })),
        );
        assert!(pump(&host, &rx, || project(&host).tasks[0].sprint_id.is_none()));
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
            entry.state.synced = true;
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
        let dir = host.store().dir();
        entry_of(&mut live(), &dir, &id);
        commit(&host, &id, |m| {
            m.tasks.insert("t1".into(), json!({ "id": "t1", "title": "Cart" }));
            m.order = vec!["t1".into()];
            m.refused.insert(
                "t1".into(),
                Refusal {
                    digest: "d".into(),
                    title: "Cart".into(),
                    fields: vec!["title".into()],
                    why: "No.".into(),
                },
            );
        });
        let mirror = load_mirror(&dir, &id);
        assert_eq!(mirror.tasks["t1"]["title"], "Cart");
        assert_eq!(mirror.order, ["t1"]);
        assert_eq!(mirror.refused["t1"].why, "No.");
        assert_eq!(mirror, live()[&id].mirror, "the file is the mirror in memory");
        assert!(
            !mirror_path(&dir, &id).with_extension("json.tmp").exists(),
            "no temporary file left"
        );
        // An older AVA's file: tasks and order only.
        std::fs::write(
            mirror_path(&dir, &id),
            json!({ "tasks": { "t1": { "id": "t1" } }, "order": ["t1"] }).to_string(),
        )
        .unwrap();
        let old = load_mirror(&dir, &id);
        assert_eq!(old.order, ["t1"]);
        assert!(old.refused.is_empty());
        forget(&host, &id);
        assert!(
            !mirror_path(&dir, &id).exists(),
            "a project left takes its mirror along"
        );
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
                    properties: Default::default(),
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
                    place: None,
                    remote: None,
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
        assert_eq!(entry.mirror.refused.len(), 1);
        let view = entry.view();
        assert!(view.error.as_deref().is_some_and(|e| e.contains("refused")));
        let details = &view.refused[0];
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
        let old = diff(live()[&id].mirror.tasks.get(&task_id), &local);
        let refusal = Refusal {
            digest: fingerprint(&old),
            title: "Cart".into(),
            fields: old.keys().cloned().collect(),
            why: "New comments and activity are by theo or theo/<agent>, not by GitHub.".into(),
        };
        commit(&host, &id, |m| {
            m.refused.insert(task_id.clone(), refusal);
        });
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
        assert!(entry.mirror.refused.is_empty() && entry.view().refused.is_empty());
        assert_eq!(entry.view().error, None);
        let local = serde_json::to_value(task(&host, &id).unwrap()).unwrap();
        assert!(
            diff(entry.mirror.tasks.get(&task_id), &local).is_empty(),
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
        let device = begin_sign_in(server, None).unwrap();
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
            live().get_mut(&id).unwrap().mirror.tasks.get_mut(&task_id).unwrap()["title"] = json!(title);
        };
        let mirrored = || live()[&id].mirror.tasks[&task_id]["title"].clone();
        // A mirror off from the board would be sent, were the board diffed: it is not, nothing changed here.
        stale("Stale");
        push(&host, &id, &link);
        assert_eq!(mirrored(), "Stale", "an idle pass sends nothing");
        // A save makes the next pass diff again.
        host.store().write(|_| Ok(())).unwrap();
        push(&host, &id, &link);
        assert_eq!(mirrored(), "Cart", "the server's answer");
    }

    /// AVA quits and starts again: what it held in memory goes, `ava.json` and the mirror files stay.
    fn restart(host: &TestHost, id: &str) -> TestHost {
        live().remove(id);
        TestHost {
            store: Arc::new(Store::open(host.store().dir().join("ava.json")).unwrap()),
            server: host.server.clone(),
        }
    }

    /// Whether a push has nothing to send: pointed at no server, any request would fail and start a backoff.
    fn sends_nothing(host: &TestHost, id: &str, link: &SharedLink) -> bool {
        let nowhere = SharedLink {
            server: "http://127.0.0.1:1".into(),
            id: link.id.clone(),
        };
        push(host, id, &nowhere);
        live()[id].push_retry.is_none()
    }

    /// The second invariant: the mirror on disk is the one in memory.
    fn saved(host: &TestHost, id: &str) -> bool {
        load_mirror(&host.store().dir(), id) == live()[id].mirror
    }

    fn edit(host: &TestHost, id: &str, f: impl FnOnce(&mut Vec<Task>)) {
        host.store()
            .write(|d| {
                f(&mut crate::projects::find(d, id)?.tasks);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn refused_changes_outlive_a_restart() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        // Larger than the server takes: refused for good.
        edit(&host, &id, |tasks| tasks[0].description = "x".repeat(3 << 20));
        push(&host, &id, &link);
        assert_eq!(live()[&id].mirror.refused.len(), 1);
        assert!(saved(&host, &id));
        drop(rx);
        let host = restart(&host, &id);
        // Reopened, before the server is reached: the board still says what it refused.
        let state = state_of(host.store(), &id).unwrap();
        assert!(!state.synced, "connecting");
        assert_eq!(state.refused.len(), 1);
        assert_eq!(state.refused[0].title, "Cart");
        assert_eq!(state.refused[0].fields, ["description"]);
        assert!(state.error.as_deref().is_some_and(|e| e.contains("refused")));
        let size = std::fs::metadata(mirror_path(&host.store().dir(), &id)).unwrap().len();
        assert!(
            size < 1 << 20,
            "the mirror keeps a digest of the change, not the change: {size} bytes"
        );
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(
            state_of(host.store(), &id).unwrap().refused.len(),
            1,
            "a snapshot keeps it"
        );
        assert!(sends_nothing(&host, &id, &link), "the refused change is not sent again");
        // A new edit of the task is a new change: sent, and the refusal goes, on disk too.
        edit(&host, &id, |tasks| tasks[0].description = "Short".into());
        push(&host, &id, &link);
        let state = state_of(host.store(), &id).unwrap();
        assert!(state.refused.is_empty() && state.error.is_none(), "{state:?}");
        assert!(saved(&host, &id) && live()[&id].mirror.refused.is_empty());
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["tasks"][0]["description"], "Short");
    }

    #[test]
    fn a_restart_loses_no_edit_and_sends_nothing_twice() {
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
        let task_id = task(&host, &id).unwrap().id;
        // Sent before AVA quits.
        edit(&host, &id, |tasks| tasks[0].title = "Cart, sent".into());
        push(&host, &id, &link);
        assert!(saved(&host, &id));
        // Not sent before AVA quits: a rename and a delete. Bob starts the task meanwhile.
        edit(&host, &id, |tasks| {
            tasks[0].title = "Cart, unsent".into();
            tasks.retain(|t| t.id != "second");
        });
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "status": "inProgress" } })),
        );
        drop(rx);
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let tasks = host.store().read(|d| d.projects[0].tasks.clone());
        assert_eq!(tasks.len(), 1, "the delete is not undone");
        assert_eq!(tasks[0].title, "Cart, unsent", "the rename is kept");
        assert_eq!(
            tasks[0].status,
            crate::tasks::Status::IN_PROGRESS,
            "and bob's change comes"
        );
        assert!(saved(&host, &id));
        push(&host, &id, &link);
        let snapshot = bob(&server, reqwest::Method::GET, &format!("/projects/{}", link.id), None);
        assert_eq!(snapshot["tasks"].as_array().unwrap().len(), 1, "the delete went");
        assert_eq!(snapshot["tasks"][0]["title"], "Cart, unsent");
        assert_eq!(snapshot["tasks"][0]["status"], "inProgress");
        assert!(saved(&host, &id));
        drop(rx);
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert!(sends_nothing(&host, &id, &link), "what went is not sent again");
    }

    /// The first invariant: AVA dies after the store took the server's word and before the mirror did.
    #[test]
    fn a_crash_between_the_store_and_the_mirror_loses_nothing() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let task_id = task(&host, &id).unwrap().id;
        let path = mirror_path(&host.store().dir(), &id);
        let before = std::fs::read(&path).unwrap();
        // Bob starts the task and theo's rename is sent; the mirror file then goes back to before both.
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/{task_id}", link.id),
            Some(json!({ "fields": { "status": "inProgress" } })),
        );
        assert!(pump(&host, &rx, || task(&host, &id).unwrap().status
            == crate::tasks::Status::IN_PROGRESS));
        edit(&host, &id, |tasks| tasks[0].title = "Cart, renamed".into());
        push(&host, &id, &link);
        std::fs::write(&path, &before).unwrap();
        drop(rx);
        let host = restart(&host, &id);
        // Over the older base, the server's values look like edits made here...
        let local = serde_json::to_value(task(&host, &id).unwrap()).unwrap();
        let pending = diff(load_mirror(&host.store().dir(), &id).tasks.get(&task_id), &local);
        assert!(pending.contains_key("status") && pending.contains_key("title"));
        // ...equal to the server's, so the snapshot settles them: nothing lost, nothing sent.
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let task = task(&host, &id).unwrap();
        assert_eq!(task.title, "Cart, renamed");
        assert_eq!(task.status, crate::tasks::Status::IN_PROGRESS);
        assert!(sends_nothing(&host, &id, &link));
        assert!(saved(&host, &id));
    }

    /// The fifth invariant: no push before the first snapshot, nor by a viewer.
    #[test]
    fn nothing_is_pushed_unsynced_or_by_a_viewer() {
        let server = server();
        let host = host(&server);
        let id = project_with_task(&host);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        edit(&host, &id, |tasks| tasks[0].title = "Cart, renamed".into());
        live().get_mut(&id).unwrap().state.synced = false;
        assert!(sends_nothing(&host, &id, &link), "not synced yet");
        live().get_mut(&id).unwrap().state.synced = true;
        live().get_mut(&id).unwrap().state.role = Some("viewer".into());
        assert!(sends_nothing(&host, &id, &link), "a viewer");
        live().get_mut(&id).unwrap().state.role = Some("owner".into());
        assert!(!sends_nothing(&host, &id, &link), "the owner has a change to send");
    }

    /// The tasks' ids, in the store's order.
    fn order_of(host: &TestHost, id: &str) -> Vec<String> {
        host.store().read(|d| {
            let p = d.projects.iter().find(|p| p.id == id).unwrap();
            p.tasks.iter().map(|t| t.id.clone()).collect()
        })
    }

    fn with_tasks(host: &TestHost, ids: &[&str]) -> String {
        let id = project_with_task(host);
        write_tasks(host, &id, |tasks| {
            let first = tasks[0].clone();
            tasks.clear();
            for task_id in ids {
                let mut task = first.clone();
                task.id = (*task_id).into();
                task.title = task_id.to_uppercase();
                tasks.push(task);
            }
        });
        id
    }

    fn server_tasks(server: &str, link: &SharedLink) -> Value {
        bob(server, reqwest::Method::GET, &format!("/projects/{}", link.id), None)
    }

    /// Risk 1: the mirror is lost (deleted, here) with edits not sent yet: none of them is overwritten by the server.
    #[test]
    fn a_lost_mirror_loses_no_unsent_edit() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a", "b"]);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        // Not sent before AVA quits: a rename, a comment and a new task. Bob starts `a` meanwhile.
        edit(&host, &id, |tasks| {
            tasks[0].title = "A, renamed here".into();
            tasks[1].comments.push(crate::tasks::Comment {
                id: "c-here".into(),
                author: crate::tasks::YOU.into(),
                body: "Written here".into(),
                created_at: 5,
            });
            let mut new = tasks[0].clone();
            new.id = "new".into();
            new.title = "New here".into();
            tasks.push(new);
        });
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/a", link.id),
            Some(json!({ "fields": { "status": "inProgress", "description": "Bob's notes" } })),
        );
        drop(rx);
        std::fs::remove_file(mirror_path(&host.store().dir(), &id)).unwrap();
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let tasks = host.store().read(|d| d.projects[0].tasks.clone());
        let a = tasks.iter().find(|t| t.id == "a").unwrap();
        assert_eq!(a.title, "A, renamed here", "the rename is kept");
        let b = tasks.iter().find(|t| t.id == "b").unwrap();
        assert!(b.comments.iter().any(|c| c.id == "c-here"), "the comment is kept");
        assert!(tasks.iter().any(|t| t.id == "new"), "the new task is kept");
        // What differs and cannot be told apart is a conflict the board shows: kept here, not sent.
        let state = state_of(host.store(), &id).unwrap();
        let conflict = state
            .refused
            .iter()
            .find(|r| r.task_id == "a")
            .expect("a conflict on a");
        assert!(conflict.conflict);
        assert!(conflict.fields.contains(&"title".to_owned()));
        assert!(state.refused.iter().all(|r| r.task_id == "a"), "{:?}", state.refused);
        push(&host, &id, &link);
        let snapshot = server_tasks(&server, &link);
        let on_server = |task_id: &str| {
            snapshot["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["id"] == task_id)
                .cloned()
        };
        assert_eq!(
            on_server("a").unwrap()["status"],
            "inProgress",
            "bob's change is not overwritten"
        );
        assert_eq!(on_server("a").unwrap()["title"], "A", "the conflict waits");
        assert!(on_server("new").is_some(), "the new task went");
        let comments = on_server("b").unwrap()["comments"].clone();
        assert!(
            comments.as_array().unwrap().iter().any(|c| c["id"] == "c-here"),
            "the comment went"
        );
        // The user keeps theirs: it goes.
        resolve(&host, &id, Some("a"), true).unwrap();
        push(&host, &id, &link);
        let snapshot = server_tasks(&server, &link);
        let a = snapshot["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "a")
            .unwrap()
            .clone();
        assert_eq!(a["title"], "A, renamed here");
        assert!(state_of(host.store(), &id).unwrap().refused.is_empty());
        assert!(saved(&host, &id));
    }

    /// An unreadable mirror is no base either; taking the server's side settles the conflict.
    #[test]
    fn an_unreadable_mirror_loses_no_unsent_edit() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a"]);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        edit(&host, &id, |tasks| tasks[0].title = "A, renamed here".into());
        drop(rx);
        std::fs::write(mirror_path(&host.store().dir(), &id), b"{ cut sho").unwrap();
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(task(&host, &id).unwrap().title, "A, renamed here");
        assert!(sends_nothing(&host, &id, &link), "the conflict waits for the user");
        resolve(&host, &id, Some("a"), false).unwrap();
        assert_eq!(task(&host, &id).unwrap().title, "A", "the server's");
        assert!(state_of(host.store(), &id).unwrap().refused.is_empty());
        assert!(sends_nothing(&host, &id, &link));
    }

    /// A mirror kept for another link of the project (shared again elsewhere) is no base.
    #[test]
    fn a_mirror_of_another_link_is_no_base() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a"]);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        edit(&host, &id, |tasks| tasks[0].title = "A, renamed here".into());
        drop(rx);
        let path = mirror_path(&host.store().dir(), &id);
        let mut mirror: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        // That other board's last word: the task as "A, theirs", which makes the rename look like an edit.
        mirror["link"] = json!({ "server": server, "id": "another" });
        mirror["tasks"]["a"]["title"] = json!("A, renamed here");
        std::fs::write(&path, mirror.to_string()).unwrap();
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(task(&host, &id).unwrap().title, "A, renamed here");
        assert!(state_of(host.store(), &id).unwrap().refused.iter().any(|r| r.conflict));
        assert!(sends_nothing(&host, &id, &link));
    }

    /// Edits made between sharing and the first snapshot are edits, not conflicts: sharing writes the base.
    #[test]
    fn edits_right_after_sharing_are_sent() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a"]);
        let link = share_with_bob(&host, &id);
        edit(&host, &id, |tasks| tasks[0].title = "A, renamed".into());
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(task(&host, &id).unwrap().title, "A, renamed");
        assert!(state_of(host.store(), &id).unwrap().refused.is_empty());
        push(&host, &id, &link);
        assert_eq!(server_tasks(&server, &link)["tasks"][0]["title"], "A, renamed");
    }

    /// `ava.json` came back from a daily backup: older than the mirror, its missing tasks are not deletes to send.
    #[test]
    fn a_store_restored_from_a_backup_deletes_nothing() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a"]);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        let dir = host.store().dir();
        let backups = dir.join("backups");
        let _ = std::fs::remove_dir_all(&backups);
        std::fs::create_dir_all(&backups).unwrap();
        // The newest backup, whatever today is.
        std::fs::copy(dir.join("ava.json"), backups.join("ava-9999-01-01.json")).unwrap();
        // A task made after the backup, sent; then ava.json is garbled.
        edit(&host, &id, |tasks| {
            let mut b = tasks[0].clone();
            b.id = "b".into();
            b.title = "B".into();
            tasks.push(b);
        });
        push(&host, &id, &link);
        assert_eq!(server_tasks(&server, &link)["tasks"].as_array().unwrap().len(), 2);
        drop(rx);
        std::fs::write(dir.join("ava.json"), b"{ garbled").unwrap();
        let host = restart(&host, &id);
        assert!(host.store().restored());
        set_mirrors_aside(&host);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(order_of(&host, &id), ["a", "b"], "b comes back from the server");
        push(&host, &id, &link);
        assert_eq!(
            server_tasks(&server, &link)["tasks"].as_array().unwrap().len(),
            2,
            "and is not deleted there"
        );
    }

    /// Risk 2: a reorder not sent yet survives a reconnect, next to a teammate's new task.
    #[test]
    fn an_unsent_reorder_survives_a_reconnect() {
        let server = server();
        let host = host(&server);
        let id = with_tasks(&host, &["a", "b", "c"]);
        let link = share_with_bob(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id)));
        assert_eq!(order_of(&host, &id), ["a", "b", "c"]);
        // Not sent: c to the top. Bob adds x at the top meanwhile.
        edit(&host, &id, |tasks| {
            let c = tasks.remove(2);
            tasks.insert(0, c);
        });
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/tasks/x", link.id),
            Some(json!({ "fields": { "title": "X", "createdAt": 1 } })),
        );
        bob(
            &server,
            reqwest::Method::PUT,
            &format!("/projects/{}/order", link.id),
            Some(json!({ "order": ["x", "a", "b", "c"] })),
        );
        drop(rx);
        let host = restart(&host, &id);
        let rx = follow(&host, &id);
        assert!(pump(&host, &rx, || synced(&id) && order_of(&host, &id).len() == 4));
        assert_eq!(
            order_of(&host, &id),
            ["c", "x", "a", "b"],
            "the move is replayed on the server's order"
        );
        push(&host, &id, &link);
        assert_eq!(server_tasks(&server, &link)["order"], json!(["c", "x", "a", "b"]));
        // An order event while a move waits: the move is replayed too.
        edit(&host, &id, |tasks| {
            let b = tasks.remove(3);
            tasks.insert(1, b);
        });
        apply_event(&host, &id, &json!({ "kind": "order", "order": ["x", "c", "a", "b"] }));
        assert_eq!(order_of(&host, &id), ["x", "c", "b", "a"]);
    }
}
