//! The design server: the project's dev server, run in a terminal tab of the session, whose log is read for its URL
//! (else its port is found from the session's `.env.ava` or from what listens under the folder). Frames show its pages
//! through AVA's proxy (`proxy/mod.rs`) once it answers: one per running server, dropped when it stops or exits.

use std::collections::{HashMap, VecDeque};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::proxy::{self, Proxy};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The event that tells the UI a server changed; its payload is a `ServerStatus`.
pub const EVENT: &str = "ava://design-server";
/// The event that asks the UI to open a terminal tab running the command (with `designServer` set on the terminal).
pub const DESIGN_SERVER_RUN: &str = "design-server-run";
/// How many lines of the log are kept.
const LOG_CAP: usize = 400;
/// How many lines of the log a status carries.
const STATUS_LINES: usize = 40;
/// How long a starting server has to answer.
const GIVE_UP: Duration = Duration::from_secs(180);
/// How long the log may stay silent about a URL before the folder's listening ports are tried.
const PORT_FALLBACK: Duration = Duration::from_secs(15);
/// The longest line kept while waiting for its end.
const PARTIAL_CAP: usize = 64 * 1024;
/// How many lines of the log the proxy's "isn't answering" page shows.
const EXPLAIN_LINES: usize = 12;

/// The project's setting: how its dev server starts, kept in `ava.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesignServerConfig {
    /// The shell command, e.g. `pnpm run dev`.
    pub command: String,
    /// The folder it runs in, from the session's folder; empty is the folder itself.
    #[serde(default)]
    pub dir: String,
    /// Where it answers, when the log does not say (or says wrong).
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ServerState {
    Stopped,
    Starting,
    Running,
    Exited,
}

/// What the UI shows of a server; also the payload of `ava://design-server`.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub state: ServerState,
    pub folder: String,
    pub command: String,
    pub upstream: Option<String>,
    pub proxy: Option<String>,
    pub terminal: Option<u32>,
    /// The last 40 lines of its output.
    pub log: Vec<String>,
    pub error: Option<String>,
    pub exit_code: Option<i32>,
}

/// Where the dev server answers.
#[derive(Debug, Clone, PartialEq)]
pub struct Upstream {
    pub host: String,
    pub port: u16,
}

impl Upstream {
    pub fn origin(&self) -> String {
        format!("http://{}", self.authority())
    }

    pub fn authority(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Pure parts

/// The dev command of the project at `root`: the `dev` script of its root package, else of the first package that
/// depends on a known framework; else the same for `start`.
pub fn guess(root: &Path) -> Option<DesignServerConfig> {
    let scripts = crate::scripts::scripts(root);
    let packages = |name: &str| -> Vec<&crate::scripts::Script> {
        scripts
            .iter()
            .filter(|s| s.name == name && s.source.ends_with("package.json"))
            .collect()
    };
    for name in ["dev", "start"] {
        let found = packages(name);
        let pick = found
            .iter()
            .find(|s| s.dir.is_empty())
            .or_else(|| found.iter().find(|s| uses_framework(&root.join(&s.dir))));
        if let Some(script) = pick {
            return Some(DesignServerConfig {
                command: script.command.clone(),
                dir: script.dir.clone(),
                url: None,
            });
        }
    }
    None
}

/// Dependencies that mean a package is a web app with a dev server.
const FRAMEWORKS: &[&str] = &[
    "next",
    "vite",
    "react-scripts",
    "astro",
    "@remix-run/dev",
    "nuxt",
    "@sveltejs/kit",
];

fn uses_framework(dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(dir.join("package.json")) else {
        return false;
    };
    let Ok(file) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    ["dependencies", "devDependencies"].iter().any(|key| {
        file.get(key)
            .and_then(|d| d.as_object())
            .is_some_and(|d| FRAMEWORKS.iter().any(|f| d.contains_key(*f)))
    })
}

/// The text without terminal escape sequences (colours, cursor moves, titles).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        match chars.next() {
            // CSI: parameters, then a final byte.
            Some('[') => {
                for c in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&c) {
                        break;
                    }
                }
            }
            // OSC: up to BEL or ESC \.
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\u{7}' {
                        break;
                    }
                    if c == '\u{1b}' {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// The local URL a dev server prints, as `http://host:port`: localhost, the loopback addresses, and the wildcard ones
/// (which a browser reaches as localhost). Network addresses are not what the proxy should call.
pub fn sniff_url(line: &str) -> Option<String> {
    let line = strip_ansi(line);
    let mut rest = line.as_str();
    while let Some(at) = rest.find("http://") {
        let after = &rest[at + "http://".len()..];
        let end = after
            .find(|c: char| c.is_whitespace() || "/?#\"'<>)".contains(c))
            .unwrap_or(after.len());
        if let Some(url) = local_origin(&after[..end]) {
            return Some(url);
        }
        rest = after;
    }
    None
}

fn local_origin(authority: &str) -> Option<String> {
    let (host, port) = authority.rsplit_once(':')?;
    let port: u16 = port.parse().ok()?;
    let host = match host {
        "localhost" | "127.0.0.1" | "[::1]" => host,
        "0.0.0.0" | "[::]" => "localhost",
        _ => return None,
    };
    Some(format!("http://{host}:{port}"))
}

/// An upstream from a URL or `host:port`. HTTP only: the proxy cannot terminate a dev server's own TLS.
pub fn parse_upstream(url: &str) -> std::result::Result<Upstream, String> {
    let url = url.trim();
    if url.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) {
        return Err("AVA reaches the dev server without HTTPS: use its http:// address.".into());
    }
    let rest = url
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("http://"))
        .map_or(url, |_| &url[7..]);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && !port.contains(']') => {
            let port = port.parse().map_err(|_| format!("{port:?} is not a port."))?;
            (host, port)
        }
        _ => (authority, 80),
    };
    if host.is_empty() {
        return Err("The address has no host.".into());
    }
    Ok(Upstream {
        host: host.to_owned(),
        port,
    })
}

/// Where the server answers: the setting, else the URL its log printed, else the session's `PORT`, else the lowest
/// port something listens on under the folder.
pub fn upstream_for(
    config: &DesignServerConfig,
    sniffed: Option<&str>,
    env_port: Option<u16>,
    listening: &[u16],
) -> Option<String> {
    config
        .url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .or(sniffed)
        .map(str::to_owned)
        .or_else(|| env_port.map(|p| format!("http://localhost:{p}")))
        .or_else(|| listening.iter().min().map(|p| format!("http://localhost:{p}")))
}

/// A server's output as lines: ANSI stripped, a line that redraws itself (`\r`) kept as its last state.
#[derive(Default)]
pub struct LogBuffer {
    lines: VecDeque<String>,
    partial: Vec<u8>,
}

impl LogBuffer {
    /// Adds output and answers the lines it completed.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        self.partial.extend_from_slice(bytes);
        let mut done = Vec::new();
        while let Some(end) = self.partial.iter().position(|b| *b == b'\n') {
            let raw: Vec<u8> = self.partial.drain(..=end).collect();
            let text = String::from_utf8_lossy(&raw[..end]).into_owned();
            let text = text.trim_end_matches('\r');
            let text = strip_ansi(text.rsplit('\r').next().unwrap_or(text));
            let text = text.trim_end();
            if !text.is_empty() {
                done.push(text.to_owned());
            }
        }
        if self.partial.len() > PARTIAL_CAP {
            self.partial.clear();
        }
        for line in &done {
            if self.lines.len() == LOG_CAP {
                self.lines.pop_front();
            }
            self.lines.push_back(line.clone());
        }
        done
    }

    /// The last `n` lines.
    pub fn last(&self, n: usize) -> Vec<String> {
        self.lines
            .iter()
            .skip(self.lines.len().saturating_sub(n))
            .cloned()
            .collect()
    }
}

// ---------------------------------------------------------------------------------------------------------------
// One server

struct Server {
    config: DesignServerConfig,
    state: ServerState,
    terminal: Option<u32>,
    sniffed: Option<String>,
    upstream: Option<String>,
    /// Running only; dropping it closes its port and its connections.
    proxy: Option<Proxy>,
    log: LogBuffer,
    error: Option<String>,
    exit_code: Option<i32>,
    /// Tells a probe thread that its run was replaced.
    generation: u64,
}

impl Server {
    fn new(config: &DesignServerConfig, generation: u64) -> Self {
        Self {
            config: config.clone(),
            state: ServerState::Starting,
            terminal: None,
            sniffed: None,
            upstream: None,
            proxy: None,
            log: LogBuffer::default(),
            error: None,
            exit_code: None,
            generation,
        }
    }

    /// Adds output; answers whether it completed a line.
    fn feed(&mut self, bytes: &[u8]) -> bool {
        let lines = self.log.feed(bytes);
        if self.sniffed.is_none() {
            self.sniffed = lines.iter().find_map(|l| sniff_url(l));
        }
        !lines.is_empty()
    }

    fn exit(&mut self, code: Option<u32>) {
        self.state = ServerState::Exited;
        self.exit_code = code.map(|c| c as i32);
        self.terminal = None;
        self.proxy = None;
    }

    fn status(&self, folder: &Path) -> ServerStatus {
        ServerStatus {
            state: self.state,
            folder: folder.to_string_lossy().into_owned(),
            command: self.config.command.clone(),
            upstream: self.upstream.clone(),
            proxy: self.proxy.as_ref().map(|p| proxy::origin(p.port)),
            terminal: self.terminal,
            log: self.log.last(STATUS_LINES),
            error: self.error.clone(),
            exit_code: self.exit_code,
        }
    }
}

/// The folder of the server that owns a terminal started in `cwd`: the longest one containing it.
fn owner(map: &HashMap<PathBuf, Server>, cwd: &Path) -> Option<PathBuf> {
    map.keys()
        .filter(|folder| cwd.starts_with(folder))
        .max_by_key(|folder| folder.components().count())
        .cloned()
}

// ---------------------------------------------------------------------------------------------------------------
// The registry

/// The design servers, by the folder of the session they belong to.
#[derive(Default)]
pub struct Servers(Mutex<HashMap<PathBuf, Server>>);

impl Servers {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PathBuf, Server>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Run<'a> {
    project_id: &'a str,
    folder: String,
    command: &'a str,
    dir: &'a str,
    action: &'static str,
}

fn stopped(folder: &Path) -> ServerStatus {
    ServerStatus {
        state: ServerState::Stopped,
        folder: folder.to_string_lossy().into_owned(),
        command: String::new(),
        upstream: None,
        proxy: None,
        terminal: None,
        log: Vec::new(),
        error: None,
        exit_code: None,
    }
}

/// The project's stored setting, else the guess for `folder`.
pub fn config_for(store: &Store, project_id: &str, folder: &Path) -> Option<DesignServerConfig> {
    store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.design_server.clone())
        })
        .filter(|c| !c.command.trim().is_empty())
        .or_else(|| guess(folder))
}

type Map = HashMap<PathBuf, Server>;

/// Registers a new run of `folder`. `Err` is the status of a run already starting or running; `Ok` is the new run's
/// generation, its status, and the terminal of the run it replaced (still open when that one timed out or exited).
fn begin(
    map: &mut Map,
    folder: &Path,
    config: &DesignServerConfig,
) -> std::result::Result<(u64, ServerStatus, Option<u32>), Box<ServerStatus>> {
    if let Some(server) = map.get(folder)
        && matches!(server.state, ServerState::Starting | ServerState::Running)
    {
        return Err(Box::new(server.status(folder)));
    }
    let old = map.get_mut(folder);
    let (generation, leftover) = old.map_or((1, None), |s| (s.generation + 1, s.terminal.take()));
    let server = Server::new(config, generation);
    let status = server.status(folder);
    map.insert(folder.to_path_buf(), server);
    Ok((generation, status, leftover))
}

/// A terminal opened for the server of `cwd`. `false` when the server no longer wants it (stopped in between): the
/// caller must close the terminal.
fn attach_in(map: &mut Map, cwd: &Path, terminal: u32) -> Option<ServerStatus> {
    let folder = owner(map, cwd)?;
    let server = map.get_mut(&folder)?;
    if server.state != ServerState::Starting || server.terminal.is_some() {
        return None;
    }
    server.terminal = Some(terminal);
    Some(server.status(&folder))
}

/// Output of `terminal`; ignored unless it is the server's current terminal.
fn output_in(map: &mut Map, cwd: &Path, terminal: u32, bytes: &[u8]) -> Option<ServerStatus> {
    let folder = owner(map, cwd)?;
    let server = map.get_mut(&folder)?;
    if server.terminal != Some(terminal) {
        return None;
    }
    server.feed(bytes).then(|| server.status(&folder))
}

/// `terminal` ended; ignored unless it is the server's current terminal.
fn exited_in(map: &mut Map, cwd: &Path, terminal: u32, code: Option<u32>) -> Option<ServerStatus> {
    let folder = owner(map, cwd)?;
    let server = map.get_mut(&folder)?;
    if server.terminal != Some(terminal) || matches!(server.state, ServerState::Stopped | ServerState::Exited) {
        return None;
    }
    server.exit(code);
    Some(server.status(&folder))
}

/// Marks the server stopped; answers its status and the terminal to close.
fn stop_in(map: &mut Map, folder: &Path) -> (ServerStatus, Option<u32>) {
    let Some(server) = map.get_mut(folder) else {
        return (stopped(folder), None);
    };
    let terminal = server.terminal.take();
    server.state = ServerState::Stopped;
    server.upstream = None;
    server.proxy = None;
    server.error = None;
    server.exit_code = None;
    server.generation += 1;
    (server.status(folder), terminal)
}

/// Starts the server of `folder`: the UI is asked (`design-server-run`) to open a terminal tab running the command, and
/// the server is `Starting` until its upstream answers. Already starting or running, it is left as it is.
pub fn start(app: &AppHandle, project_id: &str, folder: &Path) -> Result<ServerStatus> {
    let config = config_for(&app.state::<Store>(), project_id, folder)
        .ok_or("No dev command found for this project: set one in the design settings.")?;
    let servers = app.state::<Servers>();
    let begun = begin(&mut servers.lock(), folder, &config);
    let (generation, status, leftover) = match begun {
        Ok(run) => run,
        Err(status) => return Ok(*status),
    };
    // A run that timed out or was replaced must not keep its process (and the port).
    if let Some(id) = leftover {
        app.state::<crate::terminal::Terminals>().close(id);
    }
    std::thread::spawn({
        let (app, folder) = (app.clone(), folder.to_path_buf());
        move || probe(&app, &folder, generation)
    });
    let _ = app.emit(
        DESIGN_SERVER_RUN,
        Run {
            project_id,
            folder: folder.to_string_lossy().into_owned(),
            command: &config.command,
            dir: &config.dir,
            action: "start",
        },
    );
    let _ = app.emit(EVENT, &status);
    Ok(status)
}

/// A terminal opened for the design server started in `cwd` (`folder/dir`): the server owns it from here. `false`
/// when it does not want it (it was stopped before the terminal came up): the caller closes the terminal.
pub fn attach(app: &AppHandle, cwd: &Path, terminal: u32) -> bool {
    let servers = app.state::<Servers>();
    let Some(status) = attach_in(&mut servers.lock(), cwd, terminal) else {
        return false;
    };
    let _ = app.emit(EVENT, status);
    true
}

/// Output of the server's terminal `terminal`.
pub fn output(app: &AppHandle, cwd: &Path, terminal: u32, bytes: &[u8]) {
    let servers = app.state::<Servers>();
    let status = output_in(&mut servers.lock(), cwd, terminal, bytes);
    if let Some(status) = status {
        let _ = app.emit(EVENT, status);
    }
}

/// The server's terminal `terminal` ended. A server that was stopped on purpose, or whose terminal was replaced, is
/// not an exit.
pub fn exited(app: &AppHandle, cwd: &Path, terminal: u32, code: Option<u32>) {
    let servers = app.state::<Servers>();
    let status = exited_in(&mut servers.lock(), cwd, terminal, code);
    if let Some(status) = status {
        let _ = app.emit(EVENT, status);
    }
}

/// Stops the server: its terminal is closed (and its process with it).
pub fn stop(app: &AppHandle, folder: &Path) -> ServerStatus {
    let servers = app.state::<Servers>();
    let (status, terminal) = stop_in(&mut servers.lock(), folder);
    if let Some(id) = terminal {
        app.state::<crate::terminal::Terminals>().close(id);
    }
    let _ = app.emit(EVENT, &status);
    status
}

/// Stops every server of `folder` and below it, for good: its session is going away.
pub fn stop_folder(app: &AppHandle, folder: &Path) {
    let servers = app.state::<Servers>();
    let folders: Vec<PathBuf> = servers
        .lock()
        .keys()
        .filter(|f| f.starts_with(folder))
        .cloned()
        .collect();
    for f in folders {
        stop(app, &f);
        servers.lock().remove(&f);
    }
}

pub fn status(app: &AppHandle, folder: &Path) -> ServerStatus {
    app.state::<Servers>()
        .lock()
        .get(folder)
        .map_or_else(|| stopped(folder), |s| s.status(folder))
}

/// What the proxy's "isn't answering" page says: the server's state, its exit code, and the end of its log.
pub fn explanation(state: ServerState, exit_code: Option<i32>, error: Option<&str>, log: &[String]) -> String {
    let mut out = match (state, exit_code) {
        (ServerState::Running, _) => "The dev server is running but does not accept connections.".to_owned(),
        (ServerState::Starting, _) => "The dev server is still starting.".to_owned(),
        (ServerState::Exited, Some(code)) => format!("The dev server exited with code {code}."),
        (ServerState::Exited, None) => "The dev server exited.".to_owned(),
        (ServerState::Stopped, _) => "The dev server is stopped.".to_owned(),
    };
    if let Some(error) = error.filter(|e| !e.is_empty()) {
        out.push(' ');
        out.push_str(error);
    }
    if !log.is_empty() {
        out.push_str("\n\n");
        out.push_str(&log.join("\n"));
    }
    out
}

fn explain(app: &AppHandle, folder: &Path) -> String {
    let servers = app.state::<Servers>();
    let map = servers.lock();
    match map.get(folder) {
        Some(s) => explanation(s.state, s.exit_code, s.error.as_deref(), &s.log.last(EXPLAIN_LINES)),
        None => explanation(ServerState::Stopped, None, None, &[]),
    }
}

fn reachable(upstream: &Upstream) -> bool {
    let host = upstream.host.trim_start_matches('[').trim_end_matches(']');
    (host, upstream.port)
        .to_socket_addrs()
        .is_ok_and(|mut addrs| addrs.any(|a| TcpStream::connect_timeout(&a, Duration::from_millis(300)).is_ok()))
}

/// Waits for a starting server to answer: every second it asks where it should (setting, log, session port, and after
/// a while the ports listening under the folder) and connects there.
fn probe(app: &AppHandle, folder: &Path, generation: u64) {
    let started = Instant::now();
    let servers = app.state::<Servers>();
    let config = match servers.lock().get(folder) {
        Some(s) if s.generation == generation => s.config.clone(),
        _ => return,
    };
    let env_port = crate::isolation::env_for(&app.state::<Store>(), &folder.join(&config.dir))
        .into_iter()
        .find(|(k, _)| k == "PORT")
        .and_then(|(_, v)| v?.parse::<u16>().ok());
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let sniffed = match servers.lock().get(folder) {
            Some(s) if s.generation == generation && s.state == ServerState::Starting => s.sniffed.clone(),
            _ => return,
        };
        let elapsed = started.elapsed();
        // Nothing but the setting or the log names the server until a process under the folder listens: the session's
        // `PORT` alone could be another program's.
        let (env_port, listening) = if sniffed.is_none() && config.url.is_none() {
            let found = crate::status::listening_under(folder);
            let env = env_port.filter(|p| found.contains(p));
            (env, if elapsed >= PORT_FALLBACK { found } else { Vec::new() })
        } else {
            (env_port, Vec::new())
        };
        let outcome = match upstream_for(&config, sniffed.as_deref(), env_port, &listening) {
            Some(url) => match parse_upstream(&url) {
                Ok(upstream) if reachable(&upstream) => Some(Ok(upstream)),
                Ok(_) => None,
                Err(e) => Some(Err(e)),
            },
            None => None,
        };
        let outcome = match outcome {
            None if elapsed >= GIVE_UP => {
                let url = upstream_for(&config, sniffed.as_deref(), env_port, &listening).unwrap_or_default();
                Some(Err(format!("No answer from {url} after 3 minutes.")))
            }
            other => other,
        };
        let Some(outcome) = outcome else { continue };
        // Started outside the lock; dropped (closed) below if this run was replaced in between.
        let outcome = outcome.and_then(|upstream| {
            let explain: proxy::Explain = Arc::new({
                let (app, folder) = (app.clone(), folder.to_path_buf());
                move || explain(&app, &folder)
            });
            let origin = upstream.origin();
            proxy::start(upstream, explain).map(|p| (origin, p))
        });
        let mut leftover = None;
        let status = {
            let mut map = servers.lock();
            let Some(server) = map.get_mut(folder).filter(|s| s.generation == generation) else {
                return;
            };
            match outcome {
                Ok((origin, proxy)) => {
                    server.state = ServerState::Running;
                    server.upstream = Some(origin);
                    server.proxy = Some(proxy);
                }
                Err(message) => {
                    server.state = ServerState::Exited;
                    server.error = Some(message);
                    // Its process must not keep the port: the terminal's own end is then ignored.
                    leftover = server.terminal.take();
                }
            }
            server.status(folder)
        };
        if let Some(id) = leftover {
            app.state::<crate::terminal::Terminals>().close(id);
        }
        let _ = app.emit(EVENT, status);
        return;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn scratch(files: &[(&str, &str)]) -> PathBuf {
        let root = std::env::temp_dir().join(format!("ava-design-server-{}", uuid::Uuid::new_v4()));
        for (name, text) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        root
    }

    #[test]
    fn sniffs_the_local_url_of_common_dev_servers() {
        assert_eq!(
            sniff_url("  ➜  Local:   http://localhost:5173/").as_deref(),
            Some("http://localhost:5173")
        );
        assert_eq!(
            sniff_url("   - Local:        http://localhost:3000").as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(
            sniff_url("┃ Local    http://localhost:4321/").as_deref(),
            Some("http://localhost:4321")
        );
        assert_eq!(
            sniff_url("\u{1b}[32m  Local:\u{1b}[39m http://127.0.0.1:8080/").as_deref(),
            Some("http://127.0.0.1:8080")
        );
        assert_eq!(
            sniff_url("Server listening on http://0.0.0.0:8000").as_deref(),
            Some("http://localhost:8000")
        );
        assert_eq!(
            sniff_url("ready on http://[::]:3000").as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(sniff_url("  ➜  Network: http://192.168.1.4:5173/"), None);
        assert_eq!(sniff_url("compiled in 1.2s"), None);
    }

    #[test]
    fn parse_upstream_accepts_http_and_refuses_https() {
        assert_eq!(
            parse_upstream("localhost:3000").unwrap().origin(),
            "http://localhost:3000"
        );
        assert_eq!(
            parse_upstream("http://myapp.test:8080/app").unwrap().authority(),
            "myapp.test:8080"
        );
        assert_eq!(parse_upstream("http://localhost").unwrap().port, 80);
        assert!(
            parse_upstream("https://localhost:3000")
                .unwrap_err()
                .contains("without HTTPS")
        );
    }

    #[test]
    fn upstream_prefers_the_setting_then_the_log_then_the_session_port() {
        let mut config = DesignServerConfig {
            command: "pnpm run dev".into(),
            dir: String::new(),
            url: Some("http://localhost:9999".into()),
        };
        let log = Some("http://localhost:5173");
        assert_eq!(
            upstream_for(&config, log, Some(41000), &[3000]).as_deref(),
            Some("http://localhost:9999")
        );
        config.url = None;
        assert_eq!(
            upstream_for(&config, log, Some(41000), &[3000]).as_deref(),
            Some("http://localhost:5173")
        );
        assert_eq!(
            upstream_for(&config, None, Some(41000), &[3000]).as_deref(),
            Some("http://localhost:41000")
        );
        assert_eq!(
            upstream_for(&config, None, None, &[4000, 3000]).as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(upstream_for(&config, None, None, &[]), None);
    }

    #[test]
    fn guesses_the_dev_script_of_a_next_or_vite_app() {
        let root = scratch(&[
            (
                "package.json",
                r#"{"scripts":{"dev":"next dev"},"dependencies":{"next":"15"}}"#,
            ),
            ("pnpm-lock.yaml", ""),
        ]);
        let guessed = guess(&root).unwrap();
        let expected = crate::scripts::scripts(&root)
            .into_iter()
            .find(|s| s.name == "dev")
            .unwrap();
        assert_eq!(guessed.command, expected.command);
        assert_eq!(guessed.command, "pnpm run dev");
        assert_eq!(guessed.dir, "");

        let mono = scratch(&[
            ("package.json", r#"{"private":true,"scripts":{"build":"turbo build"}}"#),
            ("pnpm-lock.yaml", ""),
            (
                "apps/api/package.json",
                r#"{"scripts":{"dev":"tsx watch"},"dependencies":{"express":"4"}}"#,
            ),
            (
                "apps/web/package.json",
                r#"{"scripts":{"dev":"vite"},"devDependencies":{"vite":"6"}}"#,
            ),
        ]);
        let guessed = guess(&mono).unwrap();
        assert_eq!(guessed.dir, "apps/web");
        assert_eq!(guessed.command, "pnpm run dev");

        let none = scratch(&[("package.json", r#"{"scripts":{"build":"tsc"}}"#)]);
        assert_eq!(guess(&none), None);
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(mono);
        let _ = std::fs::remove_dir_all(none);
    }

    #[test]
    fn the_log_keeps_whole_lines_and_the_last_400() {
        let mut log = LogBuffer::default();
        assert_eq!(log.feed(b"a\nb"), vec!["a"]);
        assert_eq!(log.feed(b"c\n\x1b[32md\x1b[0m\n"), vec!["bc", "d"]);
        // A progress line that redraws itself keeps its last state.
        assert_eq!(log.feed(b"10%\r50%\r100%\r\n"), vec!["100%"]);
        let many: String = (0..500).map(|i| format!("line {i}\n")).collect();
        log.feed(many.as_bytes());
        let last = log.last(1000);
        assert_eq!(last.len(), 400);
        assert_eq!(last.last().unwrap(), "line 499");
        assert_eq!(log.last(2), vec!["line 498", "line 499"]);
    }

    #[test]
    fn an_exited_server_reports_its_code_and_last_lines() {
        let config = DesignServerConfig {
            command: "pnpm run dev".into(),
            dir: String::new(),
            url: None,
        };
        let mut server = Server::new(&config, 1);
        assert_eq!(server.state, ServerState::Starting);
        server.feed(b"Error: Cannot find module 'next'\n");
        server.exit(Some(1));
        let status = server.status(Path::new("/work"));
        assert_eq!(status.state, ServerState::Exited);
        assert_eq!(status.exit_code, Some(1));
        assert!(status.log.last().unwrap().contains("Cannot find module"));
        assert_eq!(status.error, None);
    }

    #[test]
    fn the_longest_folder_owns_a_terminal() {
        let config = DesignServerConfig::default();
        let mut map = HashMap::new();
        map.insert(PathBuf::from("/a"), Server::new(&config, 1));
        map.insert(PathBuf::from("/a/b"), Server::new(&config, 2));
        assert_eq!(owner(&map, Path::new("/a/b/apps/web")), Some(PathBuf::from("/a/b")));
        assert_eq!(owner(&map, Path::new("/a/c")), Some(PathBuf::from("/a")));
        assert_eq!(owner(&map, Path::new("/z")), None);
    }

    fn config() -> DesignServerConfig {
        DesignServerConfig {
            command: "pnpm run dev".into(),
            dir: String::new(),
            url: None,
        }
    }

    #[test]
    fn a_stale_terminal_neither_exits_nor_feeds_the_new_run() {
        let (folder, mut map) = (Path::new("/w"), Map::new());
        begin(&mut map, folder, &config()).unwrap();
        assert!(attach_in(&mut map, folder, 1).is_some());
        let (_, terminal) = stop_in(&mut map, folder);
        assert_eq!(terminal, Some(1));
        begin(&mut map, folder, &config()).unwrap();
        assert!(attach_in(&mut map, folder, 2).is_some());
        assert!(output_in(&mut map, folder, 1, b"old\n").is_none());
        assert!(exited_in(&mut map, folder, 1, Some(1)).is_none());
        assert_eq!(map[folder].state, ServerState::Starting);
        assert!(map[folder].log.last(5).is_empty());
        assert!(exited_in(&mut map, folder, 2, Some(0)).is_some());
    }

    #[test]
    fn starting_again_hands_back_the_terminal_of_the_run_it_replaces() {
        let (folder, mut map) = (Path::new("/w"), Map::new());
        begin(&mut map, folder, &config()).unwrap();
        attach_in(&mut map, folder, 7);
        // Running: left as it is.
        assert!(begin(&mut map, folder, &config()).is_err());
        // Timed out (Exited) with its terminal still open: the next start must close it.
        map.get_mut(folder).unwrap().state = ServerState::Exited;
        let (generation, _, leftover) = begin(&mut map, folder, &config()).unwrap();
        assert_eq!((generation, leftover), (2, Some(7)));
        assert_eq!(map[folder].terminal, None);
    }

    #[test]
    fn a_terminal_that_comes_up_after_a_stop_is_refused() {
        let (folder, mut map) = (Path::new("/w"), Map::new());
        begin(&mut map, folder, &config()).unwrap();
        stop_in(&mut map, folder);
        assert!(attach_in(&mut map, folder, 3).is_none());
    }

    fn running_with_a_proxy(map: &mut Map, folder: &Path, terminal: u32) -> u16 {
        begin(map, folder, &config()).unwrap();
        attach_in(map, folder, terminal);
        let upstream = Upstream {
            host: "127.0.0.1".into(),
            port: 1,
        };
        let proxy = proxy::start(upstream, Arc::new(String::new)).unwrap();
        let port = proxy.port;
        let server = map.get_mut(folder).unwrap();
        server.state = ServerState::Running;
        server.proxy = Some(proxy);
        assert_eq!(server.status(folder).proxy, Some(proxy::origin(port)));
        assert!(TcpStream::connect(("127.0.0.1", port)).is_ok());
        port
    }

    #[test]
    fn stopping_or_exiting_closes_the_proxy() {
        let (folder, mut map) = (Path::new("/w"), Map::new());
        let port = running_with_a_proxy(&mut map, folder, 1);
        let (status, _) = stop_in(&mut map, folder);
        assert_eq!(status.proxy, None);
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());

        let port = running_with_a_proxy(&mut map, folder, 2);
        let status = exited_in(&mut map, folder, 2, Some(1)).unwrap();
        assert_eq!(status.proxy, None);
        assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
    }

    #[test]
    fn the_unreachable_page_names_the_state_the_code_and_the_last_lines() {
        let log = ["Error: Cannot find module 'x'".to_owned(), "at main.ts:1".to_owned()];
        assert_eq!(
            explanation(ServerState::Exited, Some(1), None, &log),
            "The dev server exited with code 1.\n\nError: Cannot find module 'x'\nat main.ts:1"
        );
        assert_eq!(
            explanation(ServerState::Running, None, None, &[]),
            "The dev server is running but does not accept connections."
        );
        assert_eq!(
            explanation(
                ServerState::Exited,
                None,
                Some("No answer from http://localhost:3000 after 3 minutes."),
                &[]
            ),
            "The dev server exited. No answer from http://localhost:3000 after 3 minutes."
        );
        assert_eq!(
            explanation(ServerState::Stopped, None, None, &[]),
            "The dev server is stopped."
        );
    }
}
