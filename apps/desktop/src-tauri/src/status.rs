//! The status bar's backend: keeping the Mac awake, CLI updates, the agents' processes and the listening ports.

use crate::wsl::Command;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::agents::{self, AgentKind, run};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const PS: &str = "/bin/ps";
#[cfg(target_os = "macos")]
const LSOF: &str = "/usr/sbin/lsof";
#[cfg(not(target_os = "macos"))]
const LSOF: &str = "/usr/bin/lsof";

// ---------------------------------------------------------------------------------------------------------------
// Keep awake

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeepAwake {
    /// The Mac sleeps as usual.
    #[default]
    Off,
    /// Always awake while AVA Code runs.
    On,
    /// Awake while Claude Code or Codex runs.
    Agent,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeepAwakeStatus {
    mode: KeepAwake,
    /// Whether the Mac is being kept awake right now.
    active: bool,
}

/// `caffeinate`, started and stopped as the mode asks. It watches AVA's pid, so it never outlives the app.
#[derive(Clone, Default)]
pub struct Awake(Arc<Mutex<AwakeState>>);

#[derive(Default)]
struct AwakeState {
    mode: KeepAwake,
    caffeinate: Option<Child>,
}

impl Awake {
    /// Applies the saved mode, then checks every 15 seconds whether an agent still runs.
    pub fn start(mode: KeepAwake) -> Self {
        let awake = Self::default();
        awake.lock().mode = mode;
        let worker = awake.clone();
        std::thread::spawn(move || {
            loop {
                worker.apply();
                std::thread::sleep(Duration::from_secs(15));
            }
        });
        awake
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, AwakeState> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn set(&self, mode: KeepAwake) {
        self.lock().mode = mode;
        self.apply();
    }

    fn apply(&self) {
        let mode = self.lock().mode;
        let wanted = match mode {
            KeepAwake::Off => false,
            KeepAwake::On => true,
            KeepAwake::Agent => agent_running(),
        };
        let mut state = self.lock();
        if let Some(child) = &mut state.caffeinate
            && !matches!(child.try_wait(), Ok(None))
        {
            state.caffeinate = None;
        }
        if wanted && state.caffeinate.is_none() {
            state.caffeinate = stay_awake()
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok();
        } else if !wanted && let Some(mut child) = state.caffeinate.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn status(&self) -> KeepAwakeStatus {
        let state = self.lock();
        KeepAwakeStatus {
            mode: state.mode,
            active: state.caffeinate.is_some(),
        }
    }
}

/// `caffeinate` on a Mac. On Linux, systemd's inhibitor lock, held by a `tail` that ends with AVA's pid.
fn stay_awake() -> Command {
    let pid = std::process::id().to_string();
    if cfg!(target_os = "macos") {
        let mut command = Command::new("/usr/bin/caffeinate");
        command.args(["-i", "-w", &pid]);
        command
    } else {
        let mut command = Command::new("systemd-inhibit");
        command.args([
            "--what=idle:sleep",
            "--who=AVA Code",
            "--why=Keep awake",
            "tail",
            &format!("--pid={pid}"),
            "-f",
            "/dev/null",
        ]);
        command
    }
}

#[tauri::command]
pub fn keep_awake_status(awake: State<'_, Awake>) -> KeepAwakeStatus {
    awake.status()
}

#[tauri::command]
pub fn set_keep_awake(
    awake: State<'_, Awake>,
    settings: State<'_, crate::user_settings::SettingsPath>,
    mode: KeepAwake,
) -> Result<KeepAwakeStatus> {
    crate::user_settings::save_keep_awake(&settings, mode)?;
    awake.set(mode);
    Ok(awake.status())
}

fn agent_running() -> bool {
    processes().iter().any(|p| agent_kind(&p.command).is_some())
}

// ---------------------------------------------------------------------------------------------------------------
// CLI updates

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliUpdate {
    kind: AgentKind,
    name: &'static str,
    current: String,
    latest: String,
}

/// The installed agents that have a newer release, from the npm registry the CLIs are published to.
#[tauri::command]
pub async fn cli_updates() -> Result<Vec<CliUpdate>> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let mut updates = Vec::new();
    for kind in AgentKind::ALL {
        let Some(path) = agents::find_command(kind) else {
            continue;
        };
        let current = tauri::async_runtime::spawn_blocking(move || agents::version_of(&path))
            .await
            .ok()
            .flatten();
        let Some(current) = current else { continue };
        let Some(latest) = latest_version(&client, kind).await else {
            continue;
        };
        if is_newer(&latest, &current) {
            updates.push(CliUpdate {
                kind,
                name: kind.name(),
                current,
                latest,
            });
        }
    }
    Ok(updates)
}

/// Runs the CLI's own `update` in Terminal, where its progress and questions show.
#[tauri::command]
pub fn cli_update(store: State<'_, Store>, kind: AgentKind) -> Result<()> {
    let path = agents::find_command(kind).ok_or_else(|| format!("{} is not installed.", kind.name()))?;
    agents::open_in_terminal(
        &store.dir(),
        kind,
        &kind.default_home(),
        true,
        None,
        &path,
        &[update_command(kind)],
    )
}

/// The CLI's own subcommand that updates it: Kilo and OpenCode call it `upgrade`.
fn update_command(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::Kilo | AgentKind::Opencode => "upgrade",
        _ => "update",
    }
}

async fn latest_version(client: &reqwest::Client, kind: AgentKind) -> Option<String> {
    let package = match kind {
        AgentKind::Claude => "@anthropic-ai/claude-code",
        AgentKind::Codex => "@openai/codex",
        // Not on npm: their own `update` keeps them current.
        AgentKind::Kilo => "@kilocode/cli",
        AgentKind::Opencode => "opencode-ai",
        AgentKind::Cursor | AgentKind::Antigravity => return None,
    };
    let url = format!("https://registry.npmjs.org/{package}/latest");
    let body: serde_json::Value = client.get(url).send().await.ok()?.json().await.ok()?;
    body["version"].as_str().map(str::to_owned)
}

/// Compares the numbers of two versions, `2.1.339` against `2.1.40`; a pre-release suffix is ignored.
fn is_newer(latest: &str, current: &str) -> bool {
    fn numbers(version: &str) -> Vec<u64> {
        version
            .trim_start_matches('v')
            .split(['-', '+'])
            .next()
            .unwrap_or_default()
            .split('.')
            .map(|part| part.parse().unwrap_or(0))
            .collect()
    }
    numbers(latest) > numbers(current)
}

// ---------------------------------------------------------------------------------------------------------------
// Resources

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    /// Percent of one core, summed over the process tree.
    pub(crate) cpu: f64,
    /// Resident memory in bytes.
    pub(crate) memory: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProcess {
    pid: u32,
    kind: AgentKind,
    cwd: Option<String>,
    /// The repository the agent works in: the nearest folder above `cwd` with a `.git`.
    folder: Option<String>,
    /// The agent and everything it started.
    load: Load,
    processes: usize,
    /// Seconds since it started.
    elapsed: u64,
    /// The MCP servers it started, each with what it started (counted in `load` too).
    mcp: Vec<McpProcess>,
}

/// An MCP server an agent started: by its `.mcp.json` entry, or `mcp` in its command line.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpProcess {
    pid: u32,
    name: String,
    load: Load,
    processes: usize,
}

/// An MCP server AVA runs once for a project's sessions (mcp_share.rs).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedMcpProcess {
    project_id: String,
    name: String,
    pid: u32,
    /// Agents connected to it.
    clients: usize,
    load: Load,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resources {
    /// AVA Code itself.
    app: Load,
    agents: Vec<AgentProcess>,
    /// The Mac's physical memory in bytes, 0 when unknown.
    total_memory: u64,
    shared_mcp: Vec<SharedMcpProcess>,
}

/// The Mac's physical memory, read once: it does not change while the app runs.
#[cfg(target_os = "macos")]
pub(crate) fn total_memory() -> u64 {
    static TOTAL: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *TOTAL.get_or_init(|| {
        Command::new("/usr/sbin/sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0)
    })
}

/// The machine's memory on Linux, from `MemTotal` in /proc/meminfo (in kB).
#[cfg(not(target_os = "macos"))]
pub(crate) fn total_memory() -> u64 {
    std::fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|text| {
            let line = text.lines().find(|l| l.starts_with("MemTotal:"))?;
            line.split_whitespace().nth(1)?.parse::<u64>().ok()
        })
        .map_or(0, |kb| kb * 1024)
}

/// What the running agents and AVA Code use, each with the processes they started.
#[tauri::command]
pub async fn resources() -> Result<Resources> {
    tauri::async_runtime::spawn_blocking(scan_resources)
        .await
        .map_err(|e| e.to_string())
}

/// The folders the running agents work in, for the shared boards' claim heartbeats.
pub(crate) fn agent_folders() -> Vec<String> {
    scan_resources().agents.into_iter().filter_map(|a| a.cwd).collect()
}

fn scan_resources() -> Resources {
    let procs = processes();
    let trees = Trees::new(&procs);
    let roots = trees.agents(&procs);
    let cwds = cwds(&roots.iter().map(|(p, _)| p.pid).collect::<Vec<_>>());
    // Each folder's `.mcp.json`, read once per scan.
    let mut known: HashMap<String, Vec<(String, String)>> = HashMap::new();
    let mut agents: Vec<AgentProcess> = roots
        .into_iter()
        .map(|(p, kind)| {
            let (load, processes) = trees.load(p.pid);
            let folder = cwds.get(&p.pid).map(|c| folder_of(c));
            let entries = folder.as_ref().map_or_else(Vec::new, |f| {
                known
                    .entry(f.clone())
                    .or_insert_with(|| mcp_entries(Path::new(f)))
                    .clone()
            });
            let mcp = trees
                .mcp_servers(p.pid, &entries)
                .into_iter()
                .map(|(pid, name)| {
                    let (load, processes) = trees.load(pid);
                    McpProcess {
                        pid,
                        name,
                        load,
                        processes,
                    }
                })
                .collect();
            AgentProcess {
                pid: p.pid,
                kind,
                folder,
                cwd: cwds.get(&p.pid).cloned(),
                load,
                processes,
                elapsed: p.elapsed,
                mcp,
            }
        })
        .collect();
    agents.sort_by_key(|a| std::cmp::Reverse(a.load.memory));
    let shared_mcp = crate::mcp_share::running()
        .into_iter()
        .map(|r| SharedMcpProcess {
            load: trees.load(r.pid).0,
            project_id: r.project_id,
            name: r.name,
            pid: r.pid,
            clients: r.clients,
        })
        .collect();
    Resources {
        app: trees.load(std::process::id()).0,
        agents,
        total_memory: total_memory(),
        shared_mcp,
    }
}

/// The servers of a folder's `.mcp.json`: each name and what its command line shows of it (its package or program).
fn mcp_entries(folder: &Path) -> Vec<(String, String)> {
    crate::mcp::entries(folder)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(name, entry)| {
            let command = entry.get("command").and_then(serde_json::Value::as_str)?;
            let args: Vec<&str> = entry
                .get("args")
                .and_then(serde_json::Value::as_array)
                .map(|a| a.iter().filter_map(serde_json::Value::as_str).collect())
                .unwrap_or_default();
            Some((name, mcp_token(command, &args)?))
        })
        .collect()
}

/// What identifies a server's process: the first argument that is not a flag (`@playwright/mcp`, without its
/// version), else the program's own name.
pub(crate) fn mcp_token(command: &str, args: &[&str]) -> Option<String> {
    let runner = matches!(
        command.rsplit('/').next().unwrap_or(command),
        "npx" | "bunx" | "uvx" | "pnpx" | "pipx" | "docker" | "node" | "python" | "python3" | "uv" | "deno"
    );
    let token = if runner {
        args.iter()
            .find(|a| !a.starts_with('-') && !matches!(**a, "run" | "exec" | "dlx" | "--" | "x" | "tool"))?
    } else {
        command.rsplit('/').next()?
    };
    // `@scope/name@1.2.3` and `name@latest` lose their version; a scope's leading `@` stays.
    let token = match token[1..].rfind('@') {
        Some(at) => &token[..=at],
        None => token,
    };
    (!token.is_empty()).then(|| token.to_owned())
}

/// An MCP server's name from its process's command line: its `.mcp.json` entry, else the word with `mcp` in it.
/// Shells (an agent's Bash tool) are none.
pub(crate) fn mcp_name(command: &str, entries: &[(String, String)]) -> Option<String> {
    let program = command.split_whitespace().next()?.rsplit('/').next()?;
    if matches!(program, "sh" | "bash" | "zsh" | "fish" | "curl" | "git") {
        return None;
    }
    if let Some((name, _)) = entries.iter().find(|(_, token)| command.contains(token.as_str())) {
        return Some(name.clone());
    }
    let word = command
        .split_whitespace()
        .find(|w| w.to_ascii_lowercase().contains("mcp"))?;
    // The path's last part that says `mcp`, with its npm scope: `…/@acme/notes-mcp/dist/index.js` → `@acme/notes-mcp`.
    let parts: Vec<&str> = word.split('/').filter(|p| !p.is_empty()).collect();
    let at = parts.iter().rposition(|p| p.to_ascii_lowercase().contains("mcp"))?;
    let part = parts[at];
    let base = match part.get(1..).and_then(|rest| rest.rfind('@')) {
        Some(version) => &part[..=version],
        None => part,
    };
    let base = base.trim_end_matches(".js");
    Some(match at.checked_sub(1).map(|i| parts[i]) {
        Some(scope) if scope.starts_with('@') && !part.starts_with('@') => format!("{scope}/{base}"),
        _ => base.to_owned(),
    })
}

/// The agents running and what they use in all, everything they started included: the watchdog's reading, from the
/// `ps` it already made.
pub(crate) fn agent_totals(procs: &[Proc]) -> (usize, Load) {
    let trees = Trees::new(procs);
    let roots = trees.agents(procs);
    let total = roots.iter().fold(Load::default(), |sum, (p, _)| {
        let load = trees.load(p.pid).0;
        Load {
            cpu: sum.cpu + load.cpu,
            memory: sum.memory + load.memory,
        }
    });
    (roots.len(), total)
}

/// Whether this pid is an agent's own process (not anything else on the machine), for the watchdog's Stop.
pub(crate) fn is_agent(pid: u32) -> bool {
    processes()
        .iter()
        .any(|p| p.pid == pid && agent_kind(&p.command).is_some())
}

/// The process tree of one `ps`.
struct Trees<'a> {
    by_pid: HashMap<u32, &'a Proc>,
    children: HashMap<u32, Vec<u32>>,
}

impl<'a> Trees<'a> {
    fn new(procs: &'a [Proc]) -> Self {
        let by_pid = procs.iter().map(|p| (p.pid, p)).collect();
        let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
        for p in procs {
            children.entry(p.ppid).or_default().push(p.pid);
        }
        Self { by_pid, children }
    }

    /// A process and everything it started.
    fn load(&self, root: u32) -> (Load, usize) {
        let mut load = Load::default();
        let mut count = 0;
        let mut stack = vec![root];
        let mut seen = HashSet::new();
        while let Some(pid) = stack.pop() {
            if !seen.insert(pid) {
                continue;
            }
            if let Some(p) = self.by_pid.get(&pid) {
                load.cpu += p.cpu;
                load.memory += p.rss_kb * 1024;
                count += 1;
            }
            stack.extend(self.children.get(&pid).into_iter().flatten());
        }
        (load, count)
    }

    /// The MCP servers under an agent: the highest process of each branch that looks like one (its subtree is the
    /// server's). Agents started by the agent are not looked into.
    fn mcp_servers(&self, agent: u32, entries: &[(String, String)]) -> Vec<(u32, String)> {
        let mut found = Vec::new();
        let mut stack: Vec<u32> = self.children.get(&agent).cloned().unwrap_or_default();
        let mut seen = HashSet::new();
        while let Some(pid) = stack.pop() {
            if !seen.insert(pid) {
                continue;
            }
            let Some(p) = self.by_pid.get(&pid) else { continue };
            if agent_kind(&p.command).is_some() {
                continue;
            }
            match mcp_name(&p.command, entries) {
                Some(name) => found.push((pid, name)),
                None => stack.extend(self.children.get(&pid).into_iter().flatten()),
            }
        }
        found.sort_by(|a, b| a.1.cmp(&b.1));
        found
    }

    /// The agents' own processes; an agent started by another agent counts in its parent's tree.
    fn agents(&self, procs: &'a [Proc]) -> Vec<(&'a Proc, AgentKind)> {
        let has_agent_ancestor = |p: &Proc| {
            let mut pid = p.ppid;
            for _ in 0..64 {
                match self.by_pid.get(&pid) {
                    Some(parent) if parent.pid != parent.ppid => {
                        if agent_kind(&parent.command).is_some() {
                            return true;
                        }
                        pid = parent.ppid;
                    }
                    _ => return false,
                }
            }
            false
        };
        procs
            .iter()
            .filter_map(|p| Some((p, agent_kind(&p.command)?)))
            .filter(|(p, _)| !has_agent_ancestor(p))
            .collect()
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Ports

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    port: u16,
    pid: u32,
    /// The program, or the agent's name.
    name: String,
    address: String,
    cwd: Option<String>,
    /// See [`AgentProcess::folder`].
    folder: Option<String>,
    /// Not started from a folder of yours: system services and apps.
    external: bool,
}

/// The TCP ports your processes listen on.
#[tauri::command]
pub async fn listening_ports() -> Result<Vec<Port>> {
    tauri::async_runtime::spawn_blocking(scan_ports)
        .await
        .map_err(|e| e.to_string())
}

/// The ports of `ports` that processes started under `folder` listen on, lowest first.
pub(crate) fn ports_under(ports: &[Port], folder: &Path) -> Vec<u16> {
    let mut found: Vec<u16> = ports
        .iter()
        .filter(|p| p.cwd.as_deref().is_some_and(|cwd| Path::new(cwd).starts_with(folder)))
        .map(|p| p.port)
        .collect();
    found.sort_unstable();
    found.dedup();
    found
}

/// The ports listening under `folder` right now.
pub(crate) fn listening_under(folder: &Path) -> Vec<u16> {
    ports_under(&scan_ports(), folder)
}

/// The working folders of the processes listening on `port` right now (those that could be read).
pub(crate) fn listener_cwds(port: u16) -> Vec<String> {
    scan_ports()
        .into_iter()
        .filter(|p| p.port == port)
        .filter_map(|p| p.cwd)
        .collect()
}

/// Whether a process started in `cwd` is positively another of your dev servers, not one of `folder`'s: it runs from
/// a folder of yours, outside `folder`. Port forwarders (Docker, OrbStack, ssh) run from `/` or system folders.
pub(crate) fn is_other_dev_server(cwd: &str, folder: &Path) -> bool {
    is_users_folder(cwd) && !Path::new(cwd).starts_with(folder)
}

/// What listens on `port` right now, said for a person: the program, its pid and the folder it was started in.
pub(crate) fn who_listens(port: u16) -> Option<String> {
    scan_ports().into_iter().find(|p| p.port == port).map(|p| describe(&p))
}

fn describe(port: &Port) -> String {
    let mut out = format!("{} (pid {})", port.name, port.pid);
    if let Some(cwd) = &port.folder {
        let home = agents::home();
        let shown = Path::new(cwd)
            .strip_prefix(&home)
            .map_or_else(|_| cwd.clone(), |rest| format!("~/{}", rest.display()));
        out.push_str(&format!(" in {shown}"));
    }
    out
}

fn scan_ports() -> Vec<Port> {
    let Some(output) = run(
        Command::new(LSOF).args(["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]),
        Duration::from_secs(5),
    ) else {
        return vec![];
    };
    let mut ports = parse_lsof_listen(&String::from_utf8_lossy(&output.stdout));
    let agents: HashMap<u32, AgentKind> = processes()
        .iter()
        .filter_map(|p| Some((p.pid, agent_kind(&p.command)?)))
        .collect();
    let pids: Vec<u32> = ports
        .iter()
        .map(|p| p.pid)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let cwds = cwds(&pids);
    for port in &mut ports {
        if let Some(kind) = agents.get(&port.pid) {
            port.name = kind.name().to_owned();
        }
        port.cwd = cwds.get(&port.pid).cloned();
        port.folder = port.cwd.as_deref().map(folder_of);
        port.external = !port.cwd.as_deref().is_some_and(is_users_folder);
    }
    ports
}

/// The TCP ports one process listens on.
pub(crate) fn ports_of(pid: u32) -> Vec<u16> {
    let Some(output) = run(
        Command::new(LSOF).args(["-nP", "-a", "-p", &pid.to_string(), "-iTCP", "-sTCP:LISTEN", "-Fpcn"]),
        Duration::from_secs(5),
    ) else {
        return vec![];
    };
    parse_lsof_listen(&String::from_utf8_lossy(&output.stdout))
        .iter()
        .map(|p| p.port)
        .collect()
}

/// `lsof -F pcn` output: a `p` line per process, then its `c` command and an `n` line per socket.
fn parse_lsof_listen(text: &str) -> Vec<Port> {
    let mut ports: Vec<Port> = Vec::new();
    let mut seen = HashSet::new();
    let (mut pid, mut command) = (0, String::new());
    for line in text.lines() {
        let (tag, value) = line.split_at(line.len().min(1));
        match tag {
            "p" => pid = value.parse().unwrap_or(0),
            "c" => command = value.to_owned(),
            "n" => {
                let Some(port) = value.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) else {
                    continue;
                };
                if seen.insert((pid, port)) {
                    ports.push(Port {
                        port,
                        pid,
                        name: command.clone(),
                        address: value.to_owned(),
                        cwd: None,
                        folder: None,
                        external: true,
                    });
                }
            }
            _ => {}
        }
    }
    ports.sort_by_key(|p| p.port);
    ports
}

// ---------------------------------------------------------------------------------------------------------------
// Processes

pub(crate) struct Proc {
    pub(crate) pid: u32,
    pub(crate) ppid: u32,
    pub(crate) cpu: f64,
    pub(crate) rss_kb: u64,
    pub(crate) elapsed: u64,
    pub(crate) command: String,
}

/// Every process of the Mac, from one `ps` call (the chat's side panel reads its agent's tree from it too).
pub(crate) fn processes() -> Vec<Proc> {
    let Some(output) = run(
        Command::new(PS).args(["-axww", "-o", "pid=,ppid=,pcpu=,rss=,etime=,command="]),
        Duration::from_secs(5),
    ) else {
        return vec![];
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(parse_ps_line)
        .collect()
}

fn parse_ps_line(line: &str) -> Option<Proc> {
    let mut rest = line.trim_start();
    let mut fields = [""; 5];
    for field in &mut fields {
        let end = rest.find(char::is_whitespace)?;
        *field = &rest[..end];
        rest = rest[end..].trim_start();
    }
    Some(Proc {
        pid: fields[0].parse().ok()?,
        ppid: fields[1].parse().ok()?,
        cpu: fields[2].parse().unwrap_or(0.0),
        rss_kb: fields[3].parse().unwrap_or(0),
        elapsed: parse_elapsed(fields[4]),
        command: rest.to_owned(),
    })
}

/// `ps` elapsed time: `[[dd-]hh:]mm:ss`.
pub(crate) fn parse_elapsed(text: &str) -> u64 {
    let (days, clock) = text.split_once('-').unwrap_or(("0", text));
    let clock = clock
        .split(':')
        .fold(0, |total, part| total * 60 + part.parse::<u64>().unwrap_or(0));
    days.parse::<u64>().unwrap_or(0) * 86_400 + clock
}

/// Claude Code or Codex, from a process's command line: the native binaries, or the npm packages run by Node.
fn agent_kind(command: &str) -> Option<AgentKind> {
    let mut words = command.split_whitespace();
    let program = words.next()?;
    let name = program.rsplit('/').next()?;
    // The native Claude Code binary is named after its version: `~/.local/share/claude/versions/2.1.339`.
    if name == "claude" || program.contains("/claude/versions/") {
        return Some(AgentKind::Claude);
    }
    if name == "codex" {
        return Some(AgentKind::Codex);
    }
    if name == "cursor-agent" {
        return Some(AgentKind::Cursor);
    }
    if name == "agy" {
        return Some(AgentKind::Antigravity);
    }
    if name == "kilo" {
        return Some(AgentKind::Kilo);
    }
    if name == "opencode" {
        return Some(AgentKind::Opencode);
    }
    if matches!(name, "node" | "bun") {
        let script = words.next()?;
        if script.contains("claude-code/") {
            return Some(AgentKind::Claude);
        }
        if script.contains("@openai/codex/") {
            return Some(AgentKind::Codex);
        }
    }
    None
}

/// The nearest folder at or above `cwd` holding a `.git` (a repository or a worktree), else `cwd`.
fn folder_of(cwd: &str) -> String {
    let home = agents::home();
    Path::new(cwd)
        .ancestors()
        .take_while(|dir| *dir != home && dir.starts_with(&home))
        .find(|dir| dir.join(".git").exists())
        .map_or_else(|| cwd.to_owned(), |dir| dir.to_string_lossy().into_owned())
}

/// A folder in the home folder, but not the home folder itself nor `~/Library`.
fn is_users_folder(cwd: &str) -> bool {
    let home = agents::home();
    let path = Path::new(cwd);
    path.starts_with(&home) && path != home && !path.starts_with(home.join("Library"))
}

/// The working folder of each process, from /proc on Linux.
#[cfg(target_os = "linux")]
fn cwds(pids: &[u32]) -> HashMap<u32, String> {
    pids.iter()
        .filter_map(|pid| {
            let path = std::fs::read_link(format!("/proc/{pid}/cwd")).ok()?;
            Some((*pid, path.to_string_lossy().into_owned()))
        })
        .collect()
}

/// The working folder of each process, from one `lsof` call.
#[cfg(not(target_os = "linux"))]
fn cwds(pids: &[u32]) -> HashMap<u32, String> {
    let mut cwds = HashMap::new();
    if pids.is_empty() {
        return cwds;
    }
    let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let Some(output) = run(
        Command::new(LSOF).args(["-a", "-d", "cwd", "-Fn", "-p", &list]),
        Duration::from_secs(5),
    ) else {
        return cwds;
    };
    let mut pid = 0;
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse().unwrap_or(0);
        } else if let Some(path) = line.strip_prefix('n') {
            cwds.insert(pid, path.to_owned());
        }
    }
    cwds
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_under_keeps_the_folder_s_own_processes() {
        let port = |port, cwd: &str| Port {
            port,
            pid: u32::from(port),
            name: "node".into(),
            address: "*".into(),
            cwd: Some(cwd.into()),
            folder: None,
            external: false,
        };
        let ports = [
            port(5173, "/work/app/apps/web"),
            port(3000, "/work/other"),
            port(4000, "/work/app"),
        ];
        assert_eq!(ports_under(&ports, Path::new("/work/app")), vec![4000, 5173]);
        assert!(ports_under(&ports, Path::new("/work/app2")).is_empty());
    }

    /// Run by hand on a Mac with Kilo installed: `cargo test finds_kilo -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn finds_kilo() {
        let path = agents::find_command(AgentKind::Kilo).expect("kilo is on this Mac");
        let version = agents::version_of(&path).expect("kilo answers --version");
        println!("{} {version}", path.display());
        assert!(is_newer("99.0.0", &version));
    }

    #[test]
    fn recognises_agents() {
        assert_eq!(
            agent_kind("/Users/me/.local/share/claude/versions/2.1.339 --resume"),
            Some(AgentKind::Claude)
        );
        assert_eq!(agent_kind("claude"), Some(AgentKind::Claude));
        assert_eq!(agent_kind("/opt/homebrew/bin/codex exec"), Some(AgentKind::Codex));
        assert_eq!(
            agent_kind("node /usr/local/lib/node_modules/@openai/codex/bin/codex.js"),
            Some(AgentKind::Codex)
        );
        assert_eq!(agent_kind("/Applications/Claude.app/Contents/MacOS/Claude"), None);
        assert_eq!(agent_kind("node server.js"), None);
    }

    #[test]
    fn finds_mcp_servers_under_agents() {
        let entries = vec![
            (
                "playwright".to_owned(),
                mcp_token("npx", &["-y", "@playwright/mcp@latest"]).unwrap(),
            ),
            ("linear".to_owned(), mcp_token("/opt/bin/linear-server", &[]).unwrap()),
        ];
        assert_eq!(entries[0].1, "@playwright/mcp");
        assert_eq!(
            mcp_token("uvx", &["mcp-server-git==1.0"]).as_deref(),
            Some("mcp-server-git==1.0")
        );
        let ps = [
            "100 1 1.0 204800 10:00 /Users/me/.local/share/claude/versions/2.1.346",
            "101 100 0.5 102400 09:00 npm exec @playwright/mcp@latest",
            "102 101 0.5 51200 09:00 node /Users/me/.npm/_npx/1/node_modules/.bin/mcp-server-playwright",
            "103 100 0.1 20480 09:00 /opt/bin/linear-server --stdio",
            "104 100 0.0 4096 00:03 /bin/zsh -c grep -r mcp src",
            "105 100 0.2 30720 08:00 node /tmp/x/node_modules/@acme/notes-mcp/dist/index.js",
            "200 1 1.0 204800 10:00 /opt/homebrew/bin/codex",
            "201 200 0.1 10240 01:00 node /Users/me/.npm/_npx/2/node_modules/.bin/mcp-server-playwright",
        ];
        let procs: Vec<Proc> = ps.iter().filter_map(|l| parse_ps_line(l)).collect();
        let trees = Trees::new(&procs);
        let found = trees.mcp_servers(100, &entries);
        assert_eq!(
            found,
            [
                (105, "@acme/notes-mcp".to_owned()),
                (103, "linear".to_owned()),
                (101, "playwright".to_owned()),
            ]
        );
        // The server's memory is its own and its children's.
        assert_eq!(trees.load(101).0.memory, (102_400 + 51_200) * 1024);
        // Another agent's: found by the word alone.
        assert_eq!(trees.mcp_servers(200, &[]), [(201, "mcp-server-playwright".to_owned())]);
    }

    #[test]
    fn parses_ps_and_elapsed_times() {
        let p = parse_ps_line("  812     1   3.5  204800 1-02:03:04 /bin/zsh -l -c echo hi").unwrap();
        assert_eq!((p.pid, p.ppid, p.rss_kb), (812, 1, 204_800));
        assert_eq!(p.elapsed, 86_400 + 2 * 3600 + 3 * 60 + 4);
        assert_eq!(p.command, "/bin/zsh -l -c echo hi");
        assert_eq!(parse_elapsed("05:09"), 309);
    }

    #[test]
    fn reads_listening_ports_once_per_process() {
        let ports = parse_lsof_listen("p42\ncnode\nn*:3000\nn[::1]:3000\np7\ncpostgres\nn127.0.0.1:5432\n");
        assert_eq!(
            ports.iter().map(|p| (p.pid, p.port)).collect::<Vec<_>>(),
            [(42, 3000), (7, 5432)]
        );
        assert_eq!(ports[0].name, "node");
    }

    #[test]
    fn compares_versions_by_number() {
        assert!(is_newer("2.1.340", "2.1.339"));
        assert!(is_newer("0.174.0", "0.169.0"));
        assert!(!is_newer("2.1.40", "2.1.339"));
        assert!(!is_newer("1.0.0", "1.0.0"));
    }

    /// The real machine: `cargo test -- --ignored`.
    #[test]
    #[ignore = "reads this Mac's processes"]
    fn scans_this_mac() {
        let resources = scan_resources();
        assert!(resources.app.memory > 0);
        println!("{resources:#?}");
        println!("{:#?}", scan_ports());
    }
}
