//! Terminals in the Code tab, as in VS Code: a login shell (or one command, `docker logs -f` say) in a pseudo-terminal,
//! in the project's current folder. Output goes to the page as raw bytes through a channel; xterm.js draws it.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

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
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Terminal>>,
}

impl Terminals {
    fn with<T>(&self, id: u32, f: impl FnOnce(&mut Terminal) -> Result<T>) -> Result<T> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        let terminal = open.get_mut(&id).ok_or("This terminal has closed.")?;
        f(terminal)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exit {
    id: u32,
    code: Option<u32>,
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

/// Opens a terminal in the project's current folder: the user's shell, or `command` run by it (a login shell, so the
/// PATH is the one of a terminal, not of an app). Bytes arrive on `output`; `terminal-exit` says when it ends.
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
) -> Result<u32> {
    // No project: a terminal of the Home (Hermes's console), in the home folder.
    let root = if project_id.is_empty() {
        crate::agents::home()
    } else {
        crate::files::root(&store, &project_id)?
    };
    // A folder of the project, or the project's (or session's) folder itself.
    let cwd = match dir.as_deref().filter(|d| !d.is_empty()) {
        Some(dir) => crate::files::inside(&root, dir)?,
        None => root,
    };
    // `terminal.shell` when set, else the login shell.
    let shell = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|path| crate::user_settings::value(&path.0, "terminal.shell"))
        .and_then(|v| v.as_str().map(str::to_owned))
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()));
    let mut cmd = CommandBuilder::new(&shell);
    // A team member runs on its own runtime, as itself (WF-3).
    let launch = match member.as_deref().filter(|m| !m.is_empty()) {
        Some(member) => Some(crate::launch::member(&app, &store, &project_id, member)?),
        None => None,
    };
    let agent = launch.as_ref().map_or(agent, |l| Some(l.runtime));
    // An agent: its program and its account's environment, `command` being its arguments.
    let command = match agent {
        Some(kind) => {
            let (program, env) = crate::agents::launch_for(&store, kind, Some(&project_id))?;
            for (variable, value) in &env {
                match value {
                    Some(value) => cmd.env(variable, value),
                    None => cmd.env_remove(variable),
                }
            }
            let mut line = vec![program.to_string_lossy().into_owned()];
            if kind == crate::agents::AgentKind::Codex {
                let home = env
                    .iter()
                    .find(|(variable, _)| variable.as_str() == "CODEX_HOME")
                    .and_then(|(_, value)| value.as_deref().map(std::path::PathBuf::from));
                line.extend(crate::board::codex_args(home.as_deref()));
            }
            // Claude Code tells AVA what it does through hooks (events.rs).
            if kind == crate::agents::AgentKind::Claude {
                line.push("--settings".into());
                line.push(crate::events::claude_settings());
            }
            let claude_json = env
                .iter()
                .find(|(variable, _)| variable.as_str() == "CLAUDE_CONFIG_DIR")
                .and_then(|(_, value)| value.as_deref())
                .map_or_else(
                    || crate::agents::home().join(".claude.json"),
                    |dir| std::path::Path::new(dir).join(".claude.json"),
                );
            let mut args = command.unwrap_or_default();
            if let Some(launch) = &launch {
                line.extend(launch.args(&claude_json));
                launch.prompt_first(&mut args);
            }
            line.extend(args);
            // Claude Code knows the project's memory, and may read and write it (a member gets its own folders
            // instead). Its settings file is in the account's folder, or next to `~/.claude` for the default account.
            if kind == crate::agents::AgentKind::Claude
                && launch.is_none()
                && let Some(settings) = app.try_state::<crate::user_settings::SettingsPath>()
                && let Some(args) = crate::memory::agent_args(&store, &settings.0, &project_id, &claude_json)
            {
                line.extend(args);
            }
            Some(line)
        }
        None => command,
    };
    match command.filter(|c| !c.is_empty()) {
        Some(command) => {
            let line = command.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ");
            cmd.args(["-l", "-c", &line]);
        }
        None => cmd.arg("-l"),
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "AVA");
    // The boards know which project an agent started here works in, and which team member it is.
    cmd.env(crate::board::PROJECT_VARIABLE, &project_id);
    // And which agent it is: its changes on the board say Claude Code or Codex, not just "an agent".
    if let Some(kind) = agent {
        cmd.env(crate::board::AGENT_VARIABLE, kind.slug());
    }
    match &launch {
        Some(launch) => cmd.env(crate::board::MEMBER_VARIABLE, &launch.member),
        None => cmd.env_remove(crate::board::MEMBER_VARIABLE),
    }
    // Claude Code connects to AVA as its IDE: it sees the open file and the selection.
    if let Some(ide) = app
        .try_state::<Option<crate::ide::Ide>>()
        .and_then(|s| s.inner().clone())
    {
        for (key, value) in ide.env() {
            cmd.env(key, value);
        }
    }
    cmd.env_remove("NO_COLOR");

    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(10),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Could not open a terminal: {e}"))?;
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Could not start {shell}: {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let id = terminals.next.fetch_add(1, Ordering::Relaxed) + 1;
    // An agent's start and end are events (events.rs).
    let started = agent.map(|kind| crate::events::NewEvent {
        project_id: Some(project_id.clone()),
        member_id: launch.as_ref().map(|l| l.member.clone()),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        runtime: Some(kind),
        kind: "started".into(),
        detail: launch.as_ref().map(|l| l.name.clone()),
        ..Default::default()
    });
    if let Some(event) = &started {
        crate::events::record(&app, event.clone());
    }
    terminals.open.lock().unwrap_or_else(|e| e.into_inner()).insert(
        id,
        Terminal {
            writer,
            master: pair.master,
            child,
        },
    );

    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        // The page is gone (closed, reloaded): nobody reads this terminal any more.
        let mut abandoned = false;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if output.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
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
    });
    Ok(id)
}

#[tauri::command]
pub fn terminal_write(terminals: State<'_, Terminals>, id: u32, data: String) -> Result<()> {
    terminals.with(id, |t| {
        t.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        t.writer.flush().map_err(|e| e.to_string())
    })
}

/// A file dropped on a terminal, kept in a temporary folder: the webview hands over the bytes, not the path (native
/// drag and drop is off so the explorer's own drops work). Answers the shell-quoted path to type at the prompt.
#[tauri::command]
pub fn terminal_stage_drop(request: tauri::ipc::Request<'_>) -> Result<String> {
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
    Ok(quote(&path.to_string_lossy()))
}

/// Decodes the `%xx` escapes of a header value (the UI sends the name through `encodeURIComponent`).
fn urlencoding_decode(value: &str) -> String {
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
    let closed = terminals.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(mut t) = closed {
        let _ = t.child.kill();
        // Reaped off the command's thread, so the process does not stay a zombie.
        std::thread::spawn(move || {
            let _ = t.child.wait();
            drop(t.master);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{quote, urlencoding_decode};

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
    fn quotes_for_the_shell() {
        assert_eq!(quote("docker"), "docker");
        assert_eq!(quote("a b"), "'a b'");
        assert_eq!(quote("it's"), r"'it'\''s'");
        assert_eq!(quote(""), "''");
    }
}
