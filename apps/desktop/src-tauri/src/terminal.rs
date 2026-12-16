//! Terminals in the Code tab, as in VS Code: a login shell (or one command, `docker logs -f` say) in a pseudo-terminal,
//! in the project's current folder. Output goes to the page as raw bytes through a channel; xterm.js draws it.

use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

struct Terminal {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    /// The folder it was opened in.
    cwd: String,
    /// Where its output goes, shared with the thread that reads it.
    output: Arc<Mutex<Output>>,
    /// Set when AVA prompts the agent after a usage limit: its reader then takes the same limit message as a new one.
    prompted: Arc<AtomicBool>,
}

/// How much of a terminal's output is kept to replay to a page that attaches to it.
const SCROLLBACK: usize = 1 << 20;

/// How long a terminal waits for a page to take its output again before it is taken as abandoned: the time a pop-out
/// window's close takes to reach the main window, which then attaches again.
const ABANDON_AFTER: Duration = Duration::from_secs(15);

/// Where a terminal's output goes: the page that shows it (the one that opened it, or a pop-out window that took it
/// over with `terminal_attach`), and the last of what it wrote, replayed to a page that attaches.
struct Output {
    channel: Channel<InvokeResponseBody>,
    scrollback: VecDeque<u8>,
    /// Since when no page has taken the output.
    lost: Option<Instant>,
}

/// Appends `bytes` to `kept`, dropping the oldest past `cap`.
fn keep(kept: &mut VecDeque<u8>, bytes: &[u8], cap: usize) {
    kept.extend(bytes);
    if kept.len() > cap {
        let extra = kept.len() - cap;
        kept.drain(..extra);
    }
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Terminal>>,
    /// When each terminal was last typed into (milliseconds), whoever typed: a late answer is typed only into an
    /// agent nothing was typed to since its turn ended.
    inputs: Mutex<HashMap<u32, u64>>,
}

impl Terminals {
    /// The folders the open terminals started in.
    pub(crate) fn cwds(&self) -> Vec<String> {
        let open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.values().map(|t| t.cwd.clone()).collect()
    }

    /// Ends the terminal's process and closes its PTY; its reader then reports the exit.
    pub(crate) fn close(&self, id: u32) {
        self.inputs.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        let closed = self.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if let Some(mut t) = closed {
            let _ = t.child.kill();
            // Reaped off the caller's thread, so the process does not stay a zombie.
            std::thread::spawn(move || {
                let _ = t.child.wait();
                drop(t.master);
            });
        }
    }

    /// The open terminal a tag names (`AVA_TERMINAL_ID`, as an ask keeps it): one of this run's, still open.
    pub(crate) fn by_tag(&self, tag: &str) -> Option<u32> {
        let id = parse_tag(tag, run_nonce())?;
        let open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.contains_key(&id).then_some(id)
    }

    /// Types `bytes` into the terminal, as if from its keyboard. Every write goes through here (the page's keys,
    /// AVA's own), so its time is kept.
    pub(crate) fn write(&self, id: u32, bytes: &[u8]) -> Result<()> {
        self.with(id, |t| {
            t.writer.write_all(bytes).map_err(|e| e.to_string())?;
            t.writer.flush().map_err(|e| e.to_string())
        })?;
        self.note_input(id, bytes, crate::projects::now());
        Ok(())
    }

    /// Sends `text` to the agent in the terminal, as if typed, then Enter: a paste first, the Enter once the agent's
    /// prompt has taken it in. `escape` closes a menu the agent may show over its prompt.
    pub(crate) fn prompt(&self, id: u32, text: &str, escape: bool) -> Result<()> {
        self.with(id, |t| {
            t.prompted.store(true, Ordering::Relaxed);
            Ok(())
        })?;
        if escape {
            self.write(id, b"\x1b")?;
            std::thread::sleep(Duration::from_millis(400));
        }
        self.write(id, &crate::asks::deliver::paste_bytes(text))?;
        std::thread::sleep(Duration::from_millis(150));
        self.write(id, b"\r")
    }

    /// Keeps `at` as the terminal's last input when `bytes` is one (`is_input`).
    fn note_input(&self, id: u32, bytes: &[u8], at: u64) {
        if is_input(bytes) {
            self.inputs.lock().unwrap_or_else(|e| e.into_inner()).insert(id, at);
        }
    }

    /// When the terminal `id` was last typed into, if it was.
    pub(crate) fn last_input(&self, id: u32) -> Option<u64> {
        self.inputs.lock().unwrap_or_else(|e| e.into_inner()).get(&id).copied()
    }

    fn with<T>(&self, id: u32, f: impl FnOnce(&mut Terminal) -> Result<T>) -> Result<T> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        let terminal = open.get_mut(&id).ok_or("This terminal has closed.")?;
        f(terminal)
    }
}

/// Whether a write is input that may start an agent's turn: a character or a control key. The terminal's own reports
/// (focus in and out, cursor position, device attributes, colours, mouse) and bare escape sequences (arrows) are not.
fn is_input(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != 0x1b {
            return true;
        }
        i += 1;
        match bytes.get(i) {
            None => return false,
            // CSI: parameters and intermediates, then a final byte; an X10 mouse report adds three raw bytes. A
            // bracketed paste is input whatever it holds.
            Some(b'[') => {
                i += 1;
                while bytes.get(i).is_some_and(|b| (0x20..0x40).contains(b)) {
                    i += 1;
                }
                if bytes[..i].ends_with(b"[200") && bytes.get(i) == Some(&b'~') {
                    return true;
                }
                let x10 = bytes.get(i) == Some(&b'M') && bytes[..i].ends_with(b"[");
                i += if x10 { 4 } else { 1 };
            }
            // OSC (a colour report), up to BEL or ST.
            Some(b']') => {
                i += 1;
                while i < bytes.len() && bytes[i] != 0x07 && !(bytes[i] == 0x1b && bytes.get(i + 1) == Some(&b'\\')) {
                    i += 1;
                }
                i += if bytes.get(i) == Some(&0x07) { 1 } else { 2 };
            }
            // SS3 (an arrow in application mode): one more byte.
            Some(b'O') => i += 2,
            // Alt with a key: the key.
            Some(_) => return true,
        }
    }
    false
}

/// This run of AVA's nonce: 8 lowercase hex digits, new at each launch, so a tag from before a restart never names a
/// terminal of this run.
pub(crate) fn run_nonce() -> &'static str {
    static NONCE: OnceLock<String> = OnceLock::new();
    NONCE.get_or_init(|| uuid::Uuid::new_v4().simple().to_string()[..8].to_owned())
}

/// The PTY id a terminal's tag names (`<nonce>-<id>`, the shape the boards' server takes), when it is of the run with
/// that `nonce`.
pub(crate) fn parse_tag(tag: &str, nonce: &str) -> Option<u32> {
    if !crate::board::terminal_tag_shape(tag) {
        return None;
    }
    let (of, id) = tag.split_once('-')?;
    (of == nonce).then(|| id.parse().ok()).flatten()
}

/// The tag of this run's terminal `id`, given to the agent in it as `AVA_TERMINAL_ID`.
fn tag_of(id: u32) -> String {
    format!("{}-{id}", run_nonce())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exit {
    id: u32,
    code: Option<u32>,
}

/// The conversation an agent's arguments name: Claude Code's `--session-id` or `--resume`, Codex's `resume`.
fn conversation_of(args: &[String]) -> Option<String> {
    let at = args
        .iter()
        .position(|a| matches!(a.as_str(), "--session-id" | "--resume" | "resume"))?;
    args.get(at + 1).filter(|id| uuid::Uuid::parse_str(id).is_ok()).cloned()
}

/// Quotes an argument for a POSIX shell.
fn quote(arg: &str) -> String {
    if !arg.is_empty()
        && arg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c))
    {
        arg.to_owned()
    } else {
        format!("'{}'", arg.replace('\'', r"'\''"))
    }
}

/// What starts an agent: its program, its arguments and the environment it needs. Shared by the terminal (through a
/// login shell) and the chat (spawned directly).
pub(crate) struct AgentCommand {
    pub kind: crate::agents::AgentKind,
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<crate::agents::EnvChange>,
    /// The team member it runs as, if any.
    pub launch: Option<crate::launch::Launch>,
}

impl AgentCommand {
    /// The program and its arguments, as one command line.
    pub fn line(&self) -> Vec<String> {
        let mut line = vec![self.program.clone()];
        line.extend(self.args.iter().cloned());
        line
    }
}

/// The variables every AVA process gets: AVA's local token, the boards know which project an agent works in, which
/// agent it is, which team member, and Claude Code connects to AVA as its IDE.
fn ambient_env(
    app: &AppHandle,
    project_id: &str,
    kind: Option<crate::agents::AgentKind>,
    member: Option<&str>,
) -> Vec<crate::agents::EnvChange> {
    let mut env = vec![
        (
            crate::board::TOKEN_VARIABLE.to_owned(),
            Some(crate::board::token().to_owned()),
        ),
        (crate::board::PROJECT_VARIABLE.to_owned(), Some(project_id.to_owned())),
        // Set by `agent_command_as` for an agent that got AVA's servers; none inherited (AVA started from such an
        // agent's shell would otherwise leave every `claude` typed in its terminals an empty `ava-boards`).
        (crate::ava_mcp::SERVERS_VARIABLE.to_owned(), None),
    ];
    if let Some(kind) = kind {
        env.push((crate::board::AGENT_VARIABLE.to_owned(), Some(kind.slug().to_owned())));
    }
    env.push((crate::board::MEMBER_VARIABLE.to_owned(), member.map(str::to_owned)));
    // No terminal of its own yet (a chat, a headless run): none inherited either. An agent terminal sets it after.
    env.push((crate::board::TERMINAL_VARIABLE.to_owned(), None));
    // The project's integrations: their keys, for its agents' MCP servers and CLIs.
    if let Some(store) = app.try_state::<Store>() {
        env.extend(crate::integrations::env(&store, project_id));
    }
    if let Some(ide) = app
        .try_state::<Option<crate::ide::Ide>>()
        .and_then(|s| s.inner().clone())
    {
        for (key, value) in ide.env() {
            env.push((key.to_string(), Some(value.to_string())));
        }
    }
    env
}

/// Codex's `notify` (events.rs), for an agent terminal: Codex posts no other event, so without it AVA never sees its
/// turn end, and a late answer to its ask is never typed. A team member's launch has it already. A chat or a headless
/// run gets none: no answer is typed into them, and their turn ends would drive the folder's goal and inbox. `own` is
/// the account's own `notify` (its `config.toml`), which `-c notify=…` replaces: AVA's runs it after its own.
fn codex_notify_for(
    kind: crate::agents::AgentKind,
    seat: crate::asks::Seat,
    launch: &[String],
    own: Option<&[String]>,
) -> Vec<String> {
    let given = launch.iter().any(|a| a.starts_with("notify="));
    if kind == crate::agents::AgentKind::Codex && seat == crate::asks::Seat::Terminal && !given {
        vec!["-c".into(), crate::events::codex_notify_then(own)]
    } else {
        Vec::new()
    }
}

/// A team member's launch with AVA's `notify` running the account's own after it (see [`codex_notify_for`]).
fn chain_own_notify(launch: &mut [String], own: Option<&[String]>) {
    if own.is_none() {
        return;
    }
    let plain = crate::events::codex_notify();
    for arg in launch.iter_mut().filter(|a| **a == plain) {
        *arg = crate::events::codex_notify_then(own);
    }
}

/// The `notify` the Codex account in `home` (`CODEX_HOME`, else `~/.codex`) sets in its `config.toml`, if any.
fn own_codex_notify(home: Option<&std::path::Path>) -> Option<Vec<String>> {
    let config = home.map_or_else(|| crate::agents::home().join(".codex"), std::path::Path::to_path_buf);
    let text = std::fs::read_to_string(config.join("config.toml")).ok()?;
    crate::events::own_codex_notify(&text)
}

/// Applies an agent's environment to a process AVA starts without a terminal (a chat, a headless run): never a terminal
/// tag, not even one AVA itself inherited, then `env`'s changes.
pub(crate) fn apply_env<'a>(
    process: &mut crate::wsl::Command,
    env: impl IntoIterator<Item = &'a crate::agents::EnvChange>,
) {
    for (variable, value) in env {
        match value {
            Some(value) => process.env(variable, value),
            None => process.env_remove(variable),
        };
    }
    // Last, so nothing above sets it back.
    process.env_remove(crate::board::TERMINAL_VARIABLE);
}

/// The arguments of an agent's command line, in the order they have always had.
fn assemble_args(
    kind: crate::agents::AgentKind,
    codex: Vec<String>,
    settings: String,
    launch: Vec<String>,
    command: Vec<String>,
    memory: Vec<String>,
) -> Vec<String> {
    let mut args = Vec::new();
    if kind == crate::agents::AgentKind::Codex {
        args.extend(codex);
    }
    // Claude Code tells AVA what it does through hooks (events.rs).
    if kind == crate::agents::AgentKind::Claude {
        args.push("--settings".into());
        args.push(settings);
    }
    args.extend(launch);
    args.extend(command);
    args.extend(memory);
    args
}

/// An agent's program, arguments (`command` being the ones after AVA's own) and environment, for the project (a team
/// `member` runs on its own runtime, as itself), on `account` (an account id of the agent) rather than the project's
/// or the active one. Every agent start comes here, so the watchdog's gate is here too: `ticket` is the one
/// `watchdog_admit` gave. `seat` says where it runs (a terminal, a chat, a headless run): what it is told about asking.
#[allow(clippy::too_many_arguments)]
pub(crate) fn agent_command_as(
    app: &AppHandle,
    store: &Store,
    project_id: &str,
    kind: crate::agents::AgentKind,
    member: Option<&str>,
    command: Vec<String>,
    ticket: Option<u64>,
    account: Option<&str>,
    seat: crate::asks::Seat,
) -> Result<AgentCommand> {
    // The project's orchestrator session is no team member: the project's agent, told it leads the board and team. Nor
    // is the lead: the user's agent in Home's chat, across every project.
    let orchestrator = member == Some(crate::bots::ORCHESTRATOR);
    let lead = member == Some(crate::bots::LEAD);
    let launch = match member.filter(|_| !orchestrator && !lead) {
        Some(member) => Some(crate::launch::member(app, store, project_id, member)?),
        None => None,
    };
    let kind = launch.as_ref().map_or(kind, |l| l.runtime);
    let (program, mut env) = crate::agents::launch_with(store, kind, account, Some(project_id))?;
    let home = env
        .iter()
        .find(|(variable, _)| variable.as_str() == "CODEX_HOME")
        .and_then(|(_, value)| value.as_deref().map(std::path::PathBuf::from));
    let claude_json = env
        .iter()
        .find(|(variable, _)| variable.as_str() == "CLAUDE_CONFIG_DIR")
        .and_then(|(_, value)| value.as_deref())
        .map_or_else(
            || crate::agents::home().join(".claude.json"),
            |dir| std::path::Path::new(dir).join(".claude.json"),
        );
    let mut command = command;
    let mut launch_args = match &launch {
        Some(launch) => {
            let args = launch.args(&claude_json);
            launch.prompt_first(&mut command);
            args
        }
        None if orchestrator => crate::launch::role_args(kind, crate::workforce::ORCHESTRATOR_ROLE),
        None if lead => lead_args(app, kind, &claude_json),
        None => Vec::new(),
    };
    // The agent knows the project's memory, and may read and write it (a member gets its own folders instead, the lead
    // the whole vault). Claude Code's settings file is in the account's folder, or next to `~/.claude` for the default
    // account.
    let settings = app.try_state::<crate::user_settings::SettingsPath>();
    let mut memory = match &settings {
        Some(settings) if launch.is_none() && !lead => {
            crate::memory::agent_args(store, &settings.0, project_id, kind, &claude_json).unwrap_or_default()
        }
        _ => Vec::new(),
    };
    // Every agent is told where worktrees and scratch files go (the user's projects folder stays clean), and to ask the
    // user with `ask_user`.
    let rule = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| crate::sessions::agent_rules(p.path.as_deref(), &p.name, seat))
    });
    if let Some(rule) = rule {
        // An agent takes one system prompt (Claude Code's `--append-system-prompt`, Codex's developer instructions):
        // the memory's when that is the one it gets, else the rule's own.
        let prompt = |args: &Vec<String>| {
            args.iter()
                .any(|a| a == "--append-system-prompt" || a.starts_with("developer_instructions="))
        };
        let own = if prompt(&launch_args) {
            &mut launch_args
        } else if prompt(&memory) {
            &mut memory
        } else {
            &mut launch_args
        };
        crate::sessions::with_placement_rule(kind, own, &rule);
    }
    // AVA's own MCP servers, the ones the project's add-ons need (ava_mcp.rs), on the command line: nothing is written.
    let vault = settings.as_ref().is_some_and(|s| crate::memory::vault(&s.0).is_some());
    let ava_servers = if matches!(kind, crate::agents::AgentKind::Claude | crate::agents::AgentKind::Codex)
        || kind.opencode_family()
    {
        crate::ava_mcp::for_launch(store, project_id, vault)
    } else {
        Vec::new()
    };
    // Codex reads no `.mcp.json`: it gets the integrations' servers the project added on its command line.
    let mut codex = crate::board::codex_args(home.as_deref(), &ava_servers, !project_id.is_empty());
    if kind == crate::agents::AgentKind::Codex
        && let Some(project) = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned())
    {
        codex.extend(crate::integrations::servers::codex_args(&project));
    }
    let own_notify = (kind == crate::agents::AgentKind::Codex)
        .then(|| own_codex_notify(home.as_deref()))
        .flatten();
    chain_own_notify(&mut launch_args, own_notify.as_deref());
    codex.extend(codex_notify_for(kind, seat, &launch_args, own_notify.as_deref()));
    // With a vault, the vault is the agent's only memory: its built-in one is off for this launch.
    if vault {
        crate::memory::own_memory_off(kind, &mut env, &mut codex);
    }
    // The stdio servers the project shares between its sessions come by URL, from one process (mcp_share.rs).
    let shared = if matches!(kind, crate::agents::AgentKind::Claude | crate::agents::AgentKind::Codex)
        || kind.opencode_family()
    {
        crate::mcp_share::for_launch(store, project_id)
    } else {
        Vec::new()
    };
    let codex = crate::mcp_share::codex_args(codex, &shared);
    if kind == crate::agents::AgentKind::Claude {
        // Last: `--mcp-config` takes several values, like `--add-dir`. AVA's servers and the shared ones in one.
        memory.extend(crate::mcp_share::claude_args(
            &shared,
            crate::ava_mcp::claude_entries(&ava_servers),
        ));
    }
    let mut args = assemble_args(
        kind,
        codex,
        crate::mcp_share::claude_settings(&crate::events::claude_settings(), &shared),
        launch_args,
        command,
        memory,
    );
    // OpenCode and Kilo: the launch made their own, its MCP servers, instructions and events plugin in the config
    // variable they merge over the user's (opencode/). They read no `.mcp.json`: its servers come along.
    if kind.opencode_family() {
        let mcp_json = store
            .read(|d| {
                d.projects
                    .iter()
                    .find(|p| p.id == project_id)
                    .and_then(|p| p.path.clone())
            })
            .and_then(|path| std::fs::read_to_string(std::path::Path::new(&path).join(".mcp.json")).ok())
            .and_then(|text| serde_json::from_str(&text).ok());
        let who = launch
            .as_ref()
            .map(|l| l.member.as_str())
            .or(orchestrator.then_some(crate::bots::ORCHESTRATOR))
            .or(lead.then_some(crate::bots::LEAD));
        let extras = crate::opencode::Extras {
            servers: &ava_servers,
            shared: &shared,
            mcp_json,
            instructions: crate::opencode::instructions_name(project_id, who, seat),
        };
        let known: Vec<String> = store.read(|d| d.projects.iter().map(|p| p.id.clone()).collect());
        crate::opencode::clean_instructions(&store.dir(), &known);
        let (own, config) = crate::opencode::prepare(kind, &store.dir(), args, &extras);
        args = own;
        env.extend(config);
    }
    env.extend(ambient_env(
        app,
        project_id,
        Some(kind),
        launch
            .as_ref()
            .map(|l| l.member.as_str())
            .or(orchestrator.then_some(crate::bots::ORCHESTRATOR))
            .or(lead.then_some(crate::bots::LEAD)),
    ));
    // The old `ava-boards` lists nothing to an agent that has AVA's servers (its `X-Ava-Servers` header).
    env.push((
        crate::ava_mcp::SERVERS_VARIABLE.to_owned(),
        (!ava_servers.is_empty()).then(|| crate::ava_mcp::servers_value(&ava_servers)),
    ));
    crate::watchdog::pass(app, ticket)?;
    Ok(AgentCommand {
        kind,
        program: program.to_string_lossy().into_owned(),
        args,
        env,
        launch,
    })
}

/// The lead's role, with the vault it may read and write (Claude Code gets the folder too).
fn lead_args(app: &AppHandle, kind: crate::agents::AgentKind, claude_json: &std::path::Path) -> Vec<String> {
    let role = match kind {
        crate::agents::AgentKind::Codex => "codex",
        crate::agents::AgentKind::Kilo | crate::agents::AgentKind::Opencode => kind.slug(),
        _ => "claude-code",
    };
    let memory = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|settings| crate::memory::lead_memory(&settings.0, claude_json, role));
    let Some((root, memory)) = memory else {
        return crate::launch::role_args(kind, crate::workforce::LEAD_ROLE);
    };
    let mut args = Vec::new();
    if kind.takes_system_prompt() {
        args.extend(["--add-dir".to_owned(), root]);
    }
    args.extend(crate::launch::role_args(
        kind,
        &format!("{}\n\n{memory}", crate::workforce::LEAD_ROLE),
    ));
    args
}

/// Opens a terminal in the project's current folder: the user's shell, or `command` run by it (a login shell, so the
/// PATH is the one of a terminal, not of an app). Bytes arrive on `output`; `terminal-exit` says when it ends.
/// Windows: the shell runs in WSL, in the folder's Linux form, with the environment AVA gave it; Windows' own
/// environment stays out.
#[cfg(windows)]
fn in_wsl(cmd: &CommandBuilder, cwd: &std::path::Path, changes: &[crate::agents::EnvChange]) -> CommandBuilder {
    let argv = cmd.get_argv();
    let env: Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> = changes
        .iter()
        .map(|(k, v)| (k.into(), v.as_ref().map(Into::into)))
        .collect();
    let mut wsl = CommandBuilder::new("wsl.exe");
    let distro = crate::wsl::default_distro();
    wsl.args(crate::wsl::wsl_args(
        distro.as_deref(),
        &argv[0],
        &argv[1..],
        Some(cwd),
        &env,
    ));
    wsl
}

/// A terminal's ends.
struct Opened {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
}

/// Starts `cmd` in a terminal of `size`: on Windows in a Linux pty of AVA's server in WSL when it runs, else in the
/// system's (on Windows the console, ConPTY: true with it).
fn open_pty(cmd: CommandBuilder, size: PtySize, shell: &str) -> Result<(Opened, bool)> {
    #[cfg(windows)]
    if let Some(pty) = crate::wsl::pty::open(&cmd.get_argv()[1..], size) {
        let pty = pty.map_err(|e| format!("Could not start {shell}: {e}"))?;
        let opened = Opened {
            master: pty.master,
            child: pty.child,
            reader: pty.reader,
            writer: pty.writer,
        };
        return Ok((opened, false));
    }
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|e| format!("Could not open a terminal: {e}"))?;
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Could not start {shell}: {e}"))?;
    drop(pair.slave);
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let opened = Opened {
        master: pair.master,
        child,
        reader,
        writer,
    };
    Ok((opened, true))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn terminal_open(
    app: AppHandle,
    store: State<'_, Store>,
    terminals: State<'_, Terminals>,
    project_id: String,
    command: Option<Vec<String>>,
    agent: Option<crate::agents::AgentKind>,
    member: Option<String>,
    dir: Option<String>,
    cols: u16,
    rows: u16,
    output: Channel<InvokeResponseBody>,
    ticket: Option<u64>,
    account: Option<String>,
    design_server: Option<bool>,
) -> Result<u32> {
    let design_server = design_server == Some(true);
    // No project: a terminal of the Home (its chat's side panel), in the home folder.
    let root = if project_id.is_empty() {
        crate::agents::home()
    } else {
        crate::files::root(&store, &project_id)?
    };
    // A folder of the project, or the project's (or session's) folder itself; absolute, one of the project's own (a
    // chat's terminal opens in the chat's folder).
    let cwd = match dir.as_deref().filter(|d| !d.is_empty()) {
        Some(dir) if std::path::Path::new(dir).is_absolute() => {
            crate::files::own_folder(&store, &project_id, &root, dir)?
        }
        Some(dir) => crate::files::inside(&root, dir)?,
        None => root,
    };
    // `terminal.shell` when set, else the login shell.
    let shell = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|path| crate::user_settings::value(&path.0, "terminal.shell"))
        .and_then(|v| v.as_str().map(str::to_owned))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| std::env::var("SHELL").unwrap_or_else(|_| crate::agents::DEFAULT_SHELL.into()));
    let mut cmd = CommandBuilder::new(&shell);
    // An agent: its program and arguments, and its account's environment (a team member runs on its own runtime).
    let agent_cmd = match (agent, member.as_deref().filter(|m| !m.is_empty())) {
        (None, None) => None,
        (kind, member) => Some(agent_command_as(
            &app,
            &store,
            &project_id,
            kind.unwrap_or(crate::agents::AgentKind::Claude),
            member,
            command.clone().unwrap_or_default(),
            ticket,
            account.as_deref(),
            crate::asks::Seat::Terminal,
        )?),
    };
    let agent = agent_cmd.as_ref().map(|c| c.kind);
    let conversation = command.as_deref().and_then(conversation_of);
    let launch = agent_cmd.as_ref().and_then(|c| c.launch.as_ref());
    let command = match &agent_cmd {
        Some(c) => Some(c.line()),
        None => command,
    };
    match command.filter(|c| !c.is_empty()) {
        Some(command) => {
            // Windows: the paths in the line in their Linux form, for the shell in WSL.
            let line = command
                .iter()
                .map(|a| quote(&crate::wsl::linux_path(std::path::Path::new(a)).to_string_lossy()))
                .collect::<Vec<_>>()
                .join(" ");
            cmd.args(["-l", "-c", &line]);
        }
        None => cmd.arg("-l"),
    }
    cmd.cwd(&cwd);
    let mut changes: Vec<crate::agents::EnvChange> = vec![
        ("TERM".into(), Some("xterm-256color".into())),
        ("COLORTERM".into(), Some("truecolor".into())),
        ("TERM_PROGRAM".into(), Some("AVA".into())),
    ];
    // The boards know the branch an agent started on: claims on a shared board are by branch.
    // A multi-repo session's folder is no repository: its branch is the group's.
    let branch = agent.and_then(|_| {
        crate::sync::branch_of(&cwd.to_string_lossy()).or_else(|| crate::session_groups::branch_at(&store, &cwd))
    });
    if let Some(branch) = &branch {
        changes.push((crate::board::BRANCH_VARIABLE.to_owned(), Some(branch.clone())));
    }
    let mut env = agent_cmd
        .as_ref()
        .map_or_else(|| ambient_env(&app, &project_id, None, None), |c| c.env.clone());
    // In a session, its own ports and database (isolation.rs).
    env.extend(crate::isolation::env_for(&store, &cwd));
    // Its id, taken before it starts: an agent knows its terminal by it (`AVA_TERMINAL_ID`), where a late answer to its
    // ask is typed. A shell gets none, not even one AVA itself inherited.
    let id = terminals.next.fetch_add(1, Ordering::Relaxed) + 1;
    env.push((crate::board::TERMINAL_VARIABLE.to_owned(), agent.map(|_| tag_of(id))));
    changes.extend(env);
    changes.push(("NO_COLOR".into(), None));
    for (variable, value) in &changes {
        match value {
            Some(value) => cmd.env(variable, value),
            None => cmd.env_remove(variable),
        }
    }
    #[cfg(windows)]
    let cmd = in_wsl(&cmd, &cwd, &changes);

    let size = PtySize {
        rows: rows.max(2),
        cols: cols.max(10),
        pixel_width: 0,
        pixel_height: 0,
    };
    let (
        Opened {
            master,
            child,
            mut reader,
            writer,
        },
        console,
    ) = open_pty(cmd, size, &shell)?;

    // An agent's output is read for a usage limit (limits.rs), with the account it runs on.
    let watch = agent.map(|kind| {
        let project = (!project_id.is_empty()).then(|| project_id.clone());
        let account = crate::agents::account_id_for(&store, kind, account.as_deref(), project.as_deref());
        let seat = crate::limit_resume::Seat::Terminal {
            tag: tag_of(id),
            conversation: conversation.clone(),
            started: chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
            member: member.clone().filter(|m| !m.is_empty()),
        };
        (kind, project, account, launch.map(|l| l.member.clone()), seat)
    });
    let prompted = Arc::new(AtomicBool::new(false));
    // An agent's start and end are events (events.rs).
    let started = agent.map(|kind| crate::events::NewEvent {
        project_id: Some(project_id.clone()),
        member_id: launch.map(|l| l.member.clone()),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        runtime: Some(kind),
        kind: "started".into(),
        detail: launch.map(|l| l.name.clone()),
        ..Default::default()
    });
    if let Some(event) = &started {
        crate::events::record(&app, event.clone());
    }
    let output = Arc::new(Mutex::new(Output {
        channel: output,
        scrollback: VecDeque::new(),
        lost: None,
    }));
    terminals.open.lock().unwrap_or_else(|e| e.into_inner()).insert(
        id,
        Terminal {
            writer,
            master,
            child,
            cwd: cwd.to_string_lossy().into_owned(),
            output: output.clone(),
            prompted: prompted.clone(),
        },
    );

    let folder = cwd.to_string_lossy().into_owned();
    // The project's design server: its log is read for its URL (design/server.rs).
    if design_server && !crate::design::server::attach(&app, &cwd, id) {
        // Stopped before this terminal came up: nobody wants its process.
        terminals.close(id);
        return Err("The design server was stopped.".into());
    }
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        // The page is gone (closed, reloaded) and no other took the output: nobody reads this terminal any more.
        let mut abandoned = false;
        let mut scanner = crate::limits::Scanner::default();
        // Windows: ConPTY holds every output back until the terminal answers the cursor position query it starts with;
        // AVA answers it, so a terminal no page shows yet (an agent started in the background) still runs.
        #[cfg(windows)]
        let mut first = console;
        #[cfg(not(windows))]
        let _ = console;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    #[cfg(windows)]
                    let n = if std::mem::take(&mut first) {
                        answer_cursor_query(&mut buf, n, |reply| {
                            let _ = tauri::Manager::state::<Terminals>(&app).write(id, reply);
                        })
                    } else {
                        n
                    };
                    if prompted.swap(false, Ordering::Relaxed) {
                        scanner.forget();
                    }
                    if let Some((kind, project, account, member, seat)) = &watch
                        && let Some(message) = scanner.feed(&buf[..n])
                    {
                        let hit = crate::limits::Hit {
                            project_id: project.clone(),
                            cwd: folder.clone(),
                            runtime: *kind,
                            member: member.clone(),
                            account: Some(account.clone()),
                            message,
                        };
                        crate::limits::record_stop(&app, hit, seat.clone(), false);
                    }
                    if design_server {
                        crate::design::server::output(&app, std::path::Path::new(&folder), id, &buf[..n]);
                    }
                    let mut out = output.lock().unwrap_or_else(|e| e.into_inner());
                    keep(&mut out.scrollback, &buf[..n], SCROLLBACK);
                    if out.channel.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_ok() {
                        out.lost = None;
                    } else if out.lost.get_or_insert_with(Instant::now).elapsed() > ABANDON_AFTER {
                        abandoned = true;
                        break;
                    }
                }
            }
        }
        let terminals = tauri::Manager::state::<Terminals>(&app);
        let ended = terminals.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        let code = ended
            .and_then(|mut t| {
                // Waiting on a live process would keep this thread, the PTY and the process for good.
                if abandoned {
                    let _ = t.child.kill();
                }
                t.child.wait().ok()
            })
            .map(|s| s.exit_code());
        if design_server {
            crate::design::server::exited(&app, std::path::Path::new(&folder), id, code);
        }
        let _ = app.emit("terminal-exit", Exit { id, code });
        if let Some(event) = started {
            crate::events::record(
                &app,
                crate::events::NewEvent {
                    kind: "ended".into(),
                    detail: code.map(|c| format!("exit code {c}")),
                    ..event
                },
            );
        }
        // An agent that ends frees its claims on the shared board, unless another of the user's agents runs there.
        if let Some(branch) = branch {
            crate::sync::agent_exited(&app, &project_id, &branch);
        }
    });
    Ok(id)
}

/// Sends the terminal's output to another page from now on, after what it wrote last: a pop-out window that shows it,
/// or the main window when it comes back. The process and its PTY stay the same.
#[tauri::command]
pub fn terminal_attach(terminals: State<'_, Terminals>, id: u32, output: Channel<InvokeResponseBody>) -> Result<()> {
    let shared = terminals.with(id, |t| Ok(t.output.clone()))?;
    let mut out = shared.lock().unwrap_or_else(|e| e.into_inner());
    if !out.scrollback.is_empty() {
        let past: Vec<u8> = out.scrollback.iter().copied().collect();
        output
            .send(InvokeResponseBody::Raw(past))
            .map_err(|e| format!("Could not show the terminal: {e}"))?;
    }
    out.channel = output;
    out.lost = None;
    Ok(())
}

/// Windows: answers the queries ConPTY's first output asks the terminal (where the cursor is, ESC[6n; what the terminal
/// is, ESC[c, which ConPTY waits up to 3 s for, as Orca found) and takes them out of what the page gets. Returns the
/// length left.
#[cfg_attr(not(windows), allow(dead_code))]
fn answer_cursor_query(buf: &mut [u8], n: usize, mut answer: impl FnMut(&[u8])) -> usize {
    const QUERIES: [(&[u8], &[u8]); 3] = [
        (b"\x1b[6n", b"\x1b[1;1R"),
        (b"\x1b[0c", b"\x1b[?1;2c"),
        (b"\x1b[c", b"\x1b[?1;2c"),
    ];
    let mut n = n;
    for (query, reply) in QUERIES {
        if let Some(at) = memchr::memmem::find(&buf[..n], query) {
            buf.copy_within(at + query.len()..n, at);
            n -= query.len();
            answer(reply);
        }
    }
    n
}

#[tauri::command]
pub fn terminal_write(terminals: State<'_, Terminals>, id: u32, data: String) -> Result<()> {
    terminals.write(id, data.as_bytes())
}

/// A file dropped on a terminal, kept in a temporary folder: the webview hands over the bytes, not the path (native
/// drag and drop is off so the explorer's own drops work). Answers the shell-quoted path to type at the prompt.
#[tauri::command]
pub fn terminal_stage_drop(request: tauri::ipc::Request<'_>) -> Result<String> {
    stage_file(&request).map(|path| quote(&path.to_string_lossy()))
}

/// The bytes of a request (a dropped or pasted file), written under its name to a temporary folder of its own.
pub(crate) fn stage_file(request: &tauri::ipc::Request<'_>) -> Result<std::path::PathBuf> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the file's bytes.".into());
    };
    let name = request
        .headers()
        .get("name")
        .and_then(|v| v.to_str().ok())
        .map(urlencoding_decode)
        .unwrap_or_default();
    // Only the last component: a name never points out of the folder.
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default().trim();
    let name = if name.is_empty() || name == ".." { "file" } else { name };
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join("ava-drops").join(stamp.to_string());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Decodes the `%xx` escapes of a header value (the UI sends the name through `encodeURIComponent`).
pub(crate) fn urlencoding_decode(value: &str) -> String {
    let raw = value.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let hex = raw
            .get(i + 1..i + 3)
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (raw[i], hex) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
pub fn terminal_resize(terminals: State<'_, Terminals>, id: u32, cols: u16, rows: u16) -> Result<()> {
    terminals.with(id, |t| {
        t.master
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())
    })
}

/// Ends the terminal's process and closes its PTY. Killing the shell alone is not enough: a background process it
/// started (a dev server) keeps the PTY open, so its reader thread would never see the end and the terminal would
/// stay in the table. The reader then reports the exit.
#[tauri::command]
pub fn terminal_close(terminals: State<'_, Terminals>, id: u32) -> Result<()> {
    terminals.close(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        Terminals, apply_env, assemble_args, chain_own_notify, codex_notify_for, is_input, keep, own_codex_notify,
        parse_tag, quote, run_nonce, tag_of, urlencoding_decode,
    };

    #[test]
    fn a_tag_names_a_terminal_of_this_run_only() {
        assert_eq!(parse_tag("0a1b2c3d-7", "0a1b2c3d"), Some(7));
        assert_eq!(parse_tag("ffffffff-7", "0a1b2c3d"), None);
        assert_eq!(parse_tag("0a1b2c3d-x", "0a1b2c3d"), None);
        assert_eq!(parse_tag("", "0a1b2c3d"), None);
        assert_eq!(parse_tag("0a1b2c3d-123456789", "0a1b2c3d"), Some(123_456_789));
        assert_eq!(
            parse_tag("0a1b2c3d-1234567890", "0a1b2c3d"),
            None,
            "the shape the server takes"
        );
        assert_eq!(parse_tag("0A1B2C3D-7", "0A1B2C3D"), None);
    }

    #[test]
    fn this_runs_terminals_are_tagged_with_its_nonce() {
        let nonce = run_nonce();
        assert_eq!(nonce.len(), 8);
        assert!(nonce.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')), "{nonce}");
        assert_eq!(run_nonce(), nonce, "one nonce per run");
        assert_eq!(tag_of(7), format!("{nonce}-7"));
        assert_eq!(parse_tag(&tag_of(7), run_nonce()), Some(7));
        // No terminal is open: no tag names one, and nothing is written.
        let terminals = Terminals::default();
        assert_eq!(terminals.by_tag(&tag_of(1)), None);
        assert!(terminals.write(1, b"x").is_err());
    }

    #[test]
    fn input_counts_keys_not_the_terminals_reports() {
        for typed in [&b"hello"[..], b"\r", b"\x03", b"\x1b[200~text\x1b[201~", b"\x1b[Ay"] {
            assert!(is_input(typed), "{typed:?}");
        }
        for report in [
            &b""[..],
            b"\x1b[I",
            b"\x1b[O",
            b"\x1b[12;40R",
            b"\x1b[?1;2c",
            b"\x1b[<0;10;5M",
            b"\x1b[M !!",
            b"\x1b]11;rgb:0000/0000/0000\x07",
            b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\",
            b"\x1b[A",
            b"\x1bOB",
            b"\x1b",
        ] {
            assert!(!is_input(report), "{report:?}");
        }
    }

    #[test]
    fn the_last_input_of_each_terminal_is_kept() {
        let terminals = Terminals::default();
        assert_eq!(terminals.last_input(1), None);
        terminals.note_input(1, b"ls\r", 100);
        assert_eq!(terminals.last_input(1), Some(100));
        // A focus report is no input.
        terminals.note_input(1, b"\x1b[I", 200);
        assert_eq!(terminals.last_input(1), Some(100));
        terminals.note_input(2, b"y", 300);
        assert_eq!(
            (terminals.last_input(1), terminals.last_input(2)),
            (Some(100), Some(300))
        );
        // Closed: forgotten.
        terminals.close(2);
        assert_eq!(terminals.last_input(2), None);
    }

    #[test]
    fn keeps_the_last_of_the_output() {
        let mut kept = std::collections::VecDeque::new();
        keep(&mut kept, b"hello ", 8);
        keep(&mut kept, b"world", 8);
        assert_eq!(kept.iter().copied().collect::<Vec<u8>>(), b"lo world");
        keep(&mut kept, b"0123456789", 8);
        assert_eq!(kept.iter().copied().collect::<Vec<u8>>(), b"23456789");
    }

    #[test]
    fn decodes_dropped_names() {
        assert_eq!(
            urlencoding_decode("Screen%20Shot%20at%2010.png"),
            "Screen Shot at 10.png"
        );
        assert_eq!(urlencoding_decode("100%.png"), "100%.png");
        assert_eq!(urlencoding_decode("caf%C3%A9.png"), "café.png");
    }

    #[test]
    fn agent_arguments_keep_their_order() {
        use crate::agents::AgentKind::{Claude, Codex, Cursor};
        let v = |a: &[&str]| a.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            assemble_args(
                Claude,
                v(&["-c", "x"]),
                "{}".into(),
                v(&["--model", "m"]),
                v(&["--resume", "1"]),
                v(&["--add-dir", "d"])
            ),
            v(&["--settings", "{}", "--model", "m", "--resume", "1", "--add-dir", "d"])
        );
        assert_eq!(
            assemble_args(Codex, v(&["-c", "x"]), "{}".into(), v(&[]), v(&["resume"]), v(&[])),
            v(&["-c", "x", "resume"])
        );
        assert_eq!(
            assemble_args(Cursor, v(&["-c"]), "{}".into(), v(&[]), v(&["p"]), v(&[])),
            v(&["p"])
        );
    }

    #[test]
    fn a_plain_codex_terminal_tells_ava_its_turn_ended() {
        use crate::agents::AgentKind::{Claude, Codex};
        use crate::asks::Seat;
        let notify = crate::events::codex_notify();
        let count = |args: &[String]| args.iter().filter(|a| a.starts_with("notify=")).count();
        // A plain Codex terminal (no team member): its command line carries `-c notify=…`.
        let mut codex = vec!["-c".to_owned(), "x".to_owned()];
        codex.extend(codex_notify_for(Codex, Seat::Terminal, &[], None));
        let args = assemble_args(Codex, codex, "{}".into(), vec![], vec![], vec![]);
        assert_eq!(args, ["-c", "x", "-c", notify.as_str()]);
        // A team member's launch has it already: not twice.
        let member = vec!["-c".to_owned(), notify.clone()];
        let extra = codex_notify_for(Codex, Seat::Terminal, &member, None);
        assert_eq!(
            count(&assemble_args(Codex, extra, "{}".into(), member, vec![], vec![])),
            1
        );
        // No chat, no headless run, no other agent.
        assert!(codex_notify_for(Codex, Seat::Chat, &[], None).is_empty());
        assert!(codex_notify_for(Codex, Seat::Run, &[], None).is_empty());
        assert!(codex_notify_for(Claude, Seat::Terminal, &[], None).is_empty());
    }

    #[test]
    fn a_codex_terminal_keeps_the_accounts_own_notify() {
        use crate::agents::AgentKind::Codex;
        use crate::asks::Seat;
        let dir = std::env::temp_dir().join(format!("ava-own-notify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        // An account without one: AVA's notify alone.
        std::fs::write(dir.join("config.toml"), "model = \"o3\"\n").unwrap();
        let own = own_codex_notify(Some(&dir));
        assert_eq!(own, None);
        assert_eq!(
            codex_notify_for(Codex, Seat::Terminal, &[], own.as_deref()),
            ["-c".to_owned(), crate::events::codex_notify()]
        );
        // An account with one: AVA's runs it too, for a plain terminal and a team member's launch.
        std::fs::write(dir.join("config.toml"), "notify = [\"notify-send\", \"--app\"]\n").unwrap();
        let own = own_codex_notify(Some(&dir));
        assert_eq!(
            own.as_deref(),
            Some(&["notify-send".to_owned(), "--app".to_owned()][..])
        );
        let chained = crate::events::codex_notify_then(own.as_deref());
        assert!(chained.contains("'notify-send' '--app' \\\"$1\\\""), "{chained}");
        assert_eq!(
            codex_notify_for(Codex, Seat::Terminal, &[], own.as_deref()),
            ["-c".to_owned(), chained.clone()]
        );
        let mut member = vec![
            "-c".to_owned(),
            crate::events::codex_notify(),
            "--model".into(),
            "m".into(),
        ];
        chain_own_notify(&mut member, own.as_deref());
        assert_eq!(member, ["-c".to_owned(), chained, "--model".into(), "m".into()]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_cursor_query_is_answered_and_taken_out() {
        let mut buf = *b"\x1b[6n\x1b[?25lhello";
        let mut replies = Vec::new();
        let n = super::answer_cursor_query(&mut buf, 15, |r| replies.extend_from_slice(r));
        assert_eq!(&buf[..n], b"\x1b[?25lhello");
        assert_eq!(replies, b"\x1b[1;1R");
        let mut both = *b"\x1b[c\x1b[6nhi";
        let mut replies = Vec::new();
        let n = super::answer_cursor_query(&mut both, 9, |r| replies.extend_from_slice(r));
        assert_eq!(&both[..n], b"hi");
        assert_eq!(replies, b"\x1b[1;1R\x1b[?1;2c");
        let mut plain = *b"hello";
        assert_eq!(super::answer_cursor_query(&mut plain, 5, |_| panic!("no query")), 5);
    }

    #[test]
    fn a_chat_or_a_run_never_has_a_terminal_tag() {
        let mut process = crate::wsl::Command::new("true");
        process.env(crate::board::TERMINAL_VARIABLE, "0a1b2c3d-7");
        let env = vec![
            ("AVA_PROJECT_ID".to_owned(), Some("p1".to_owned())),
            ("GONE".to_owned(), None),
        ];
        apply_env(&mut process, &env);
        let envs: Vec<(String, Option<String>)> = process
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        assert!(
            envs.contains(&(crate::board::TERMINAL_VARIABLE.to_owned(), None)),
            "{envs:?}"
        );
        assert!(envs.contains(&("AVA_PROJECT_ID".to_owned(), Some("p1".to_owned()))));
        assert!(envs.contains(&("GONE".to_owned(), None)));
        // Even when the environment given would set one.
        let mut process = crate::wsl::Command::new("true");
        apply_env(
            &mut process,
            &[(
                crate::board::TERMINAL_VARIABLE.to_owned(),
                Some("0a1b2c3d-7".to_owned()),
            )],
        );
        let tag = process
            .get_envs()
            .find(|(k, _)| *k == std::ffi::OsStr::new(crate::board::TERMINAL_VARIABLE))
            .map(|(_, v)| v.is_some());
        assert_eq!(tag, Some(false));
    }

    #[test]
    fn quotes_for_the_shell() {
        assert_eq!(quote("docker"), "docker");
        assert_eq!(quote("a b"), "'a b'");
        assert_eq!(quote("it's"), r"'it'\''s'");
        assert_eq!(quote(""), "''");
    }
}
