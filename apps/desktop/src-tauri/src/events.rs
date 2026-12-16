//! What the agents are doing, as one stream of structured events (WF-6): Claude Code's hooks (given at launch with
//! `--settings`, they post to `127.0.0.1:9130/events`), Codex's `notify`, OpenCode's and Kilo's plugin (opencode/), the
//! workforce's MCP calls, and AVA's own terminals starting and ending. Never read from a terminal's output.
//!
//! The last `KEPT` events stay in memory, every event is appended to `<app data>/events/YYYY-MM-DD.jsonl` (today's
//! file is read back at start), and each goes to the UI as `agent-event`. A member's state (working, waiting,
//! blocked, idle, offline) is derived from its last events.

use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;

const KEPT: usize = 2000;
/// With no event for this long, a working member is idle.
const QUIET_MS: u64 = 15 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentEvent {
    pub id: u64,
    pub at: u64,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub member_id: Option<String>,
    /// The folder the agent works in: a session's worktree, or the project's folder.
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub runtime: Option<AgentKind>,
    /// `started`, `prompt`, `reading`, `editing`, `testing`, `deploying`, `running`, `searching`, `delegating`, `tool`, `waiting`,
    /// `idle`, `ended`, `limited` (a usage limit, limits.rs), `claimed`, `assigned`, `completed`, `blocked`,
    /// `reviewRequested`, `handoff`, `delegated`, `message`, `result`.
    pub kind: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    /// For messages: the recipient.
    #[serde(default)]
    pub to: Option<String>,
    /// For a usage limit (`limited`): the account id the agent ran on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    /// The AVA terminal the agent runs in (`AVA_TERMINAL_ID`), when its hook said: where a late answer may be typed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
}

/// An event before it gets its id and time.
#[derive(Debug, Clone, Default)]
pub struct NewEvent {
    pub project_id: Option<String>,
    pub member_id: Option<String>,
    pub cwd: Option<String>,
    pub runtime: Option<AgentKind>,
    pub kind: String,
    pub detail: Option<String>,
    pub task_id: Option<String>,
    pub to: Option<String>,
    pub account: Option<String>,
    pub terminal: Option<String>,
}

pub struct Events {
    dir: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    next: u64,
    list: VecDeque<AgentEvent>,
}

impl Events {
    /// Starts with today's events, read back from its file.
    pub fn open(dir: PathBuf) -> Self {
        let mut inner = Inner::default();
        if let Ok(text) = std::fs::read_to_string(dir.join(file_name(crate::projects::now()))) {
            for event in text.lines().filter_map(|l| serde_json::from_str::<AgentEvent>(l).ok()) {
                inner.next = inner.next.max(event.id);
                inner.list.push_back(event);
            }
            while inner.list.len() > KEPT {
                inner.list.pop_front();
            }
        }
        Self {
            dir,
            inner: Mutex::new(inner),
        }
    }

    fn push(&self, new: NewEvent) -> AgentEvent {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.next += 1;
        let event = AgentEvent {
            id: inner.next,
            at: crate::projects::now(),
            project_id: new.project_id,
            member_id: new.member_id,
            cwd: new.cwd,
            runtime: new.runtime,
            kind: new.kind,
            detail: new.detail,
            task_id: new.task_id,
            to: new.to,
            account: new.account,
            terminal: new.terminal,
        };
        inner.list.push_back(event.clone());
        if inner.list.len() > KEPT {
            inner.list.pop_front();
        }
        drop(inner);
        let _ = std::fs::create_dir_all(&self.dir);
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join(file_name(event.at)))
            && let Ok(line) = serde_json::to_string(&event)
        {
            let _ = writeln!(file, "{line}");
        }
        event
    }

    /// Every event kept, oldest first.
    pub(crate) fn list(&self) -> Vec<AgentEvent> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .list
            .iter()
            .cloned()
            .collect()
    }
}

fn file_name(at: u64) -> String {
    let day = chrono::DateTime::from_timestamp_millis(i64::try_from(at).unwrap_or(0))
        .map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    format!("{day}.jsonl")
}

/// Records an event and tells the UI. Nothing when the stream is not set up (tests).
pub fn record(app: &AppHandle, event: NewEvent) {
    let Some(events) = app.try_state::<Events>() else {
        return;
    };
    // An interactive delegation's child whose agent ends: AVA checks its brief.
    if event.kind == "ended"
        && let Some(cwd) = event.cwd.as_deref()
    {
        crate::delegations::agent_ended(app, cwd);
    }
    let event = events.push(event);
    let _ = app.emit("agent-event", &event);
}

/// The last events, newest last: of a project, of a member, or all.
#[tauri::command]
pub fn agent_events(
    events: State<'_, Events>,
    project_id: Option<String>,
    member_id: Option<String>,
    limit: Option<usize>,
) -> Vec<AgentEvent> {
    let mut list: Vec<AgentEvent> = events
        .list()
        .into_iter()
        .filter(|e| project_id.is_none() || e.project_id == project_id)
        .filter(|e| member_id.is_none() || e.member_id == member_id)
        .collect();
    let limit = limit.unwrap_or(200);
    if list.len() > limit {
        list.drain(..list.len() - limit);
    }
    list
}

/// What a member is doing now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Presence {
    Working,
    Waiting,
    Blocked,
    Idle,
    Offline,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemberState {
    pub state: Presence,
    /// Its last event.
    pub last: Option<AgentEvent>,
    /// Its agents running now, in AVA's terminals.
    pub running: u32,
}

/// Every member's state, by member id.
#[tauri::command]
pub fn member_states(events: State<'_, Events>) -> HashMap<String, MemberState> {
    states(&events.list(), crate::projects::now())
}

pub(crate) fn states(events: &[AgentEvent], now: u64) -> HashMap<String, MemberState> {
    let mut out: HashMap<String, MemberState> = HashMap::new();
    // Agents running, counted by the folders they started and ended in.
    let mut open: HashMap<(String, Option<String>), i64> = HashMap::new();
    for event in events {
        let Some(member) = &event.member_id else { continue };
        let entry = out.entry(member.clone()).or_insert(MemberState {
            state: Presence::Offline,
            last: None,
            running: 0,
        });
        let key = (member.clone(), event.cwd.clone());
        match event.kind.as_str() {
            "started" => *open.entry(key).or_default() += 1,
            "ended" => {
                let n = open.entry(key).or_default();
                *n = (*n - 1).max(0);
            }
            _ => {}
        }
        entry.state = match event.kind.as_str() {
            "ended" => Presence::Offline,
            "blocked" => Presence::Blocked,
            "waiting" => Presence::Waiting,
            "idle" | "completed" | "result" => Presence::Idle,
            // Messages and assignments others make about it do not change what it does.
            "message" | "assigned" | "delegated" | "handoff" | "reviewRequested" => entry.state,
            _ => Presence::Working,
        };
        entry.last = Some(event.clone());
    }
    for ((member, _), n) in open {
        if let Some(state) = out.get_mut(&member) {
            state.running += u32::try_from(n.max(0)).unwrap_or(0);
        }
    }
    for state in out.values_mut() {
        let quiet = state.last.as_ref().is_some_and(|e| now.saturating_sub(e.at) > QUIET_MS);
        if state.state == Presence::Working && quiet {
            state.state = Presence::Idle;
        }
        // A member said running with no agent left was cut off (AVA restarted, the terminal closed).
        if state.running == 0 && matches!(state.state, Presence::Working | Presence::Waiting | Presence::Idle) {
            let ended_last = state.last.as_ref().is_some_and(|e| e.kind == "ended");
            if ended_last {
                state.state = Presence::Offline;
            }
        }
    }
    out
}

/// A Claude Code hook's payload (its stdin), as an event: `None` for hooks that say nothing worth showing.
pub(crate) fn from_claude_hook(body: &Value) -> Option<(String, Option<String>)> {
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let input = |key: &str| body.pointer(&format!("/tool_input/{key}")).and_then(Value::as_str);
    let short = |s: &str, n: usize| {
        let mut out: String = s.lines().next().unwrap_or_default().chars().take(n).collect();
        if out.len() < s.len() {
            out.push('…');
        }
        out
    };
    let file = || input("file_path").or_else(|| input("notebook_path")).map(file_label);
    Some(match text("hook_event_name")? {
        "SessionStart" => ("started".into(), text("source").map(str::to_owned)),
        "SessionEnd" => ("ended".into(), text("reason").map(str::to_owned)),
        "UserPromptSubmit" => ("prompt".into(), text("prompt").map(|p| short(p, 120))),
        "Notification" => ("waiting".into(), text("message").map(|m| short(m, 120))),
        "Stop" => ("idle".into(), None),
        "PreToolUse" => {
            let tool = text("tool_name")?;
            match tool {
                "Read" | "NotebookRead" => ("reading".into(), file()),
                "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => ("editing".into(), file()),
                "Grep" | "Glob" | "LS" => ("searching".into(), input("pattern").map(|p| short(p, 80))),
                "WebFetch" | "WebSearch" => (
                    "researching".into(),
                    input("url").or(input("query")).map(|q| short(q, 80)),
                ),
                "Task" | "Agent" => ("delegating".into(), input("description").map(|d| short(d, 80))),
                "Bash" => {
                    let command = input("command").unwrap_or_default();
                    (shell_kind(command).into(), Some(short(command, 100)))
                }
                // The workforce's own tools record their events themselves.
                t if crate::ava_mcp::is_own_tool(t) => return None,
                t => ("tool".into(), Some(t.trim_start_matches("mcp__").to_owned())),
            }
        }
        _ => return None,
    })
}

/// What a shell command does: `testing`, `deploying` or `running`.
pub(crate) fn shell_kind(command: &str) -> &'static str {
    if is_test(command) {
        "testing"
    } else if is_deploy(command) {
        "deploying"
    } else {
        "running"
    }
}

/// `src/lib/api.ts` from `/Users/x/app/src/lib/api.ts`: the last three parts.
pub(crate) fn file_label(path: &str) -> String {
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
    parts[parts.len().saturating_sub(3)..].join("/")
}

/// Whether a shell command runs tests.
fn is_test(command: &str) -> bool {
    const TESTS: [&str; 12] = [
        "cargo test",
        "cargo nextest",
        "pnpm test",
        "npm test",
        "yarn test",
        "vitest",
        "jest",
        "pytest",
        "go test",
        "playwright test",
        "bun test",
        "deno test",
    ];
    TESTS.iter().any(|t| command.contains(t))
}

/// Whether a shell command ships something: a push, a release, a publish, a deploy. The room shows it as a launch.
fn is_deploy(command: &str) -> bool {
    const DEPLOYS: [&str; 15] = [
        "git push",
        "gh release",
        "vercel deploy",
        "netlify deploy",
        "fly deploy",
        "wrangler deploy",
        "railway up",
        "npm publish",
        "pnpm publish",
        "cargo publish",
        "docker push",
        "kubectl apply",
        "terraform apply",
        "yarn publish",
        "helm upgrade",
    ];
    DEPLOYS.iter().any(|d| command.contains(d))
}

/// The event a hook or notification posted to `/events` makes: the caller's project, member and terminal come from its
/// headers. `None` for what is not an agent's event.
fn event_of(body: &Value, project: Option<&str>, member: Option<&str>, terminal: Option<&str>) -> Option<NewEvent> {
    // OpenCode's and Kilo's: AVA's events plugin (opencode/).
    if let Some((runtime, kind, detail)) = crate::opencode::event_of(body) {
        return Some(NewEvent {
            project_id: project.map(str::to_owned),
            member_id: member.map(str::to_owned),
            cwd: body.get("cwd").and_then(Value::as_str).map(str::to_owned),
            runtime: Some(runtime),
            kind,
            detail,
            terminal: terminal.map(str::to_owned),
            ..Default::default()
        });
    }
    let (kind, detail) = if body.get("hook_event_name").is_some() {
        from_claude_hook(body)?
    } else if body.get("type").and_then(Value::as_str) == Some("agent-turn-complete") {
        // Codex's `notify`.
        let said = body
            .get("last-assistant-message")
            .and_then(Value::as_str)
            .map(|m| m.chars().take(140).collect());
        ("idle".to_owned(), said)
    } else {
        return None;
    };
    let runtime = if body.get("hook_event_name").is_some() {
        Some(AgentKind::Claude)
    } else {
        Some(AgentKind::Codex)
    };
    Some(NewEvent {
        project_id: project.map(str::to_owned),
        member_id: member.map(str::to_owned),
        cwd: body.get("cwd").and_then(Value::as_str).map(str::to_owned),
        runtime,
        kind,
        detail,
        terminal: terminal.map(str::to_owned),
        ..Default::default()
    })
}

/// A hook or notification posted to `/events`: recorded, and an idle sets off what waits for the agent's turn to end.
pub(crate) fn posted(
    app: &AppHandle,
    body: &Value,
    project: Option<&str>,
    member: Option<&str>,
    terminal: Option<&str>,
) {
    let Some(event) = event_of(body, project, member, terminal) else {
        return;
    };
    let turn_ended = event.kind == "idle";
    let cwd = event.cwd.clone();
    let tag = event.terminal.clone();
    record(app, event);
    // A turn ended: a late answer to an ask is typed into its terminal (asks/deliver.rs), else a session's goal takes
    // its step (goals.rs), with what the agent said last.
    if turn_ended && let Some(cwd) = cwd {
        turn_end(
            || crate::asks::deliver::on_turn_end(app, tag.as_deref()),
            || {
                let said = body
                    .get("last-assistant-message")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| {
                        body.get("transcript_path")
                            .and_then(Value::as_str)
                            .and_then(|path| crate::goals::last_claude_message(std::path::Path::new(path)))
                    });
                crate::goals::on_turn_end(app, project, &cwd, said.as_deref());
            },
        );
    }
}

/// What an agent's idle sets off: the answer to its ask first; the goal's next prompt only when no answer was typed,
/// so two texts never land in one prompt (the goal goes on at the next idle).
fn turn_end(deliver: impl FnOnce() -> bool, goal: impl FnOnce()) {
    if !deliver() {
        goal();
    }
}

/// The command a hook runs: it posts its payload to AVA, quietly, and never holds the agent up. The token comes from
/// AVA's terminal (`AVA_LOCAL_TOKEN`), so it is in no settings file.
fn hook_command() -> String {
    format!(
        "curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' \
         -H \"Authorization: Bearer ${{{project}:-}}\" -H \"X-AVA-Member: ${{AVA_MEMBER_ID:-}}\" \
         -H \"{header}: ${{{token}:-}}\" -H \"{terminal}: ${{{tag}:-}}\" \
         --data-binary @- http://{host}:{port}/events || true",
        project = crate::board::PROJECT_VARIABLE,
        header = crate::board::TOKEN_HEADER,
        token = crate::board::TOKEN_VARIABLE,
        terminal = crate::board::TERMINAL_HEADER,
        tag = crate::board::TERMINAL_VARIABLE,
        // Windows: the address agents in WSL reach AVA at.
        host = crate::board::wsl_host::host(),
        port = crate::board::PORT
    )
}

/// Claude Code's `--settings`: hooks that tell AVA what it does.
pub(crate) fn claude_settings() -> String {
    let hook = serde_json::json!([{ "hooks": [{ "type": "command", "command": hook_command(), "timeout": 5 }] }]);
    let tools = serde_json::json!([{ "matcher": "*", "hooks": [{ "type": "command", "command": hook_command(), "timeout": 5 }] }]);
    serde_json::json!({
        "hooks": {
            "SessionStart": hook,
            "SessionEnd": hook,
            "UserPromptSubmit": hook,
            "Notification": hook,
            "Stop": hook,
            "PreToolUse": tools,
        }
    })
    .to_string()
}

/// Codex's `notify`, as a `-c` value: its JSON comes as the last argument, posted to AVA.
pub(crate) fn codex_notify() -> String {
    codex_notify_then(None)
}

/// [`codex_notify`], then the account's own `notify` command (`own`, from its `config.toml`, which `-c notify=…`
/// replaces for the launch) with the same JSON as its last argument, so the user's keeps working.
pub(crate) fn codex_notify_then(own: Option<&[String]>) -> String {
    let mut script = format!(
        "curl -s -m 2 -o /dev/null -X POST -H 'Content-Type: application/json' \
         -H \"Authorization: Bearer ${{{project}:-}}\" -H \"X-AVA-Member: ${{AVA_MEMBER_ID:-}}\" \
         -H \"{header}: ${{{token}:-}}\" -H \"{terminal}: ${{{tag}:-}}\" \
         --data-binary \"$1\" http://{host}:{port}/events || true",
        project = crate::board::PROJECT_VARIABLE,
        header = crate::board::TOKEN_HEADER,
        token = crate::board::TOKEN_VARIABLE,
        terminal = crate::board::TERMINAL_HEADER,
        tag = crate::board::TERMINAL_VARIABLE,
        // Windows: the address agents in WSL reach AVA at.
        host = crate::board::wsl_host::host(),
        port = crate::board::PORT
    );
    if let Some(own) = own.filter(|words| !words.is_empty()) {
        let words: Vec<String> = own.iter().map(|w| format!("'{}'", w.replace('\'', r"'\''"))).collect();
        script.push_str(&format!("; {} \"$1\"", words.join(" ")));
    }
    let quoted = serde_json::to_string(&script).unwrap_or_default();
    format!("notify=[\"sh\", \"-c\", {quoted}, \"ava-notify\"]")
}

/// The `notify` command an account's Codex `config.toml` sets (its text), if any: not AVA's own.
pub(crate) fn own_codex_notify(config: &str) -> Option<Vec<String>> {
    let table: toml::Table = config.parse().ok()?;
    let words = table
        .get("notify")?
        .as_array()?
        .iter()
        .map(|w| w.as_str().map(str::to_owned))
        .collect::<Option<Vec<String>>>()?;
    (!words.is_empty() && !words.iter().any(|w| w == "ava-notify")).then_some(words)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_answer_typed_at_an_idle_holds_the_goal_back_to_the_next() {
        use std::cell::Cell;
        let goal = Cell::new(0);
        // An answer was typed: the goal's prompt waits.
        turn_end(|| true, || goal.set(goal.get() + 1));
        assert_eq!(goal.get(), 0);
        // The next idle, nothing to type: the goal takes its step.
        turn_end(|| false, || goal.set(goal.get() + 1));
        assert_eq!(goal.get(), 1);
        // The answer is always looked at first.
        let order = std::cell::RefCell::new(Vec::new());
        turn_end(
            || {
                order.borrow_mut().push("deliver");
                false
            },
            || order.borrow_mut().push("goal"),
        );
        assert_eq!(*order.borrow(), ["deliver", "goal"]);
    }

    fn event(id: u64, at: u64, member: &str, kind: &str, cwd: &str) -> AgentEvent {
        AgentEvent {
            id,
            at,
            project_id: Some("p".into()),
            member_id: Some(member.into()),
            cwd: Some(cwd.into()),
            runtime: None,
            kind: kind.into(),
            detail: None,
            task_id: None,
            to: None,
            account: None,
            terminal: None,
        }
    }

    #[test]
    fn reads_claude_hooks() {
        let edit = json!({
            "hook_event_name": "PreToolUse", "tool_name": "Edit",
            "tool_input": { "file_path": "/Users/x/app/src/lib/api.ts" }, "cwd": "/w"
        });
        assert_eq!(
            from_claude_hook(&edit),
            Some(("editing".into(), Some("src/lib/api.ts".into())))
        );
        let test = json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "cargo test --workspace" } });
        assert_eq!(from_claude_hook(&test).map(|e| e.0), Some("testing".into()));
        let push = json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "git push origin apple-pay" } });
        assert_eq!(from_claude_hook(&push).map(|e| e.0), Some("deploying".into()));
        let ls = json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "ls -la" } });
        assert_eq!(from_claude_hook(&ls).map(|e| e.0), Some("running".into()));
        let mcp = json!({ "hook_event_name": "PreToolUse", "tool_name": "mcp__ava-boards__claim_task" });
        assert_eq!(from_claude_hook(&mcp), None, "the MCP call records itself");
        let ask = json!({ "hook_event_name": "Notification", "message": "Claude needs your permission to use Bash" });
        assert_eq!(from_claude_hook(&ask).map(|e| e.0), Some("waiting".into()));
        assert_eq!(from_claude_hook(&json!({ "hook_event_name": "PostToolUse" })), None);
    }

    #[test]
    fn derives_member_states() {
        let now = 10_000_000;
        let events = vec![
            event(1, now - 1000, "dev", "started", "/s1"),
            event(2, now - 900, "dev", "editing", "/s1"),
            event(3, now - 800, "qa", "started", "/s2"),
            event(4, now - 700, "qa", "blocked", "/s2"),
            event(5, now - 600, "qa", "message", "/s2"),
            event(6, now - 500, "old", "started", "/s3"),
            event(7, now - 400, "old", "ended", "/s3"),
            event(8, now - QUIET_MS - 10, "sleepy", "started", "/s4"),
        ];
        let states = states(&events, now);
        assert_eq!(states["dev"].state, Presence::Working);
        assert_eq!(states["dev"].running, 1);
        assert_eq!(
            states["qa"].state,
            Presence::Blocked,
            "a message about it keeps it blocked"
        );
        assert_eq!(states["old"].state, Presence::Offline);
        assert_eq!(states["old"].running, 0);
        assert_eq!(states["sleepy"].state, Presence::Idle);
    }

    #[test]
    fn keeps_and_reloads_today() {
        let dir = std::env::temp_dir().join(format!("ava-events-{}", uuid::Uuid::new_v4()));
        let events = Events::open(dir.clone());
        events.push(NewEvent {
            kind: "started".into(),
            member_id: Some("m".into()),
            ..Default::default()
        });
        let again = Events::open(dir.clone());
        assert_eq!(again.list().len(), 1);
        let next = again.push(NewEvent {
            kind: "ended".into(),
            ..Default::default()
        });
        assert_eq!(next.id, 2, "ids go on after a restart");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn codex_notify_runs_the_accounts_own_notify_with_the_same_payload() {
        // The account's own notify, read from its config.toml; AVA's own, or none, is no notify of the user's.
        let own =
            own_codex_notify("model = \"o3\"\nnotify = [\"/bin/sh\", \"-c\", \"printf %s \\\"$1\\\" > \\\"$0\\\"\"]\n");
        assert_eq!(
            own.as_deref(),
            Some(&["/bin/sh".to_owned(), "-c".into(), "printf %s \"$1\" > \"$0\"".into()][..])
        );
        assert_eq!(own_codex_notify("model = \"o3\"\n"), None);
        assert_eq!(own_codex_notify("notify = []\n"), None);
        assert_eq!(own_codex_notify(&format!("{}\n", codex_notify())), None);
        assert_eq!(codex_notify_then(None), codex_notify());

        // Run as Codex runs it (the JSON last), with a curl that does nothing: the user's command gets the same JSON.
        let dir = std::env::temp_dir().join(format!("ava-notify-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let curl = dir.join("curl");
        std::fs::write(&curl, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&curl, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let out = dir.join("it's out.json");
        let run = |notify: String| {
            let table: toml::Table = notify.parse().unwrap();
            let argv: Vec<String> = table["notify"]
                .as_array()
                .unwrap()
                .iter()
                .map(|w| w.as_str().unwrap().to_owned())
                .collect();
            let status = crate::wsl::Command::new(&argv[0])
                .args(&argv[1..])
                .arg(r#"{"type":"agent-turn-complete"}"#)
                // The fake curl first: no post ever leaves (AVA may be running on its port).
                .env("PATH", format!("{}:/bin", dir.display()))
                .status()
                .unwrap();
            assert!(status.success());
        };
        let mut own = own.unwrap();
        own.push(out.to_string_lossy().into_owned());
        run(codex_notify_then(Some(&own)));
        assert_eq!(
            std::fs::read_to_string(&out).unwrap(),
            r#"{"type":"agent-turn-complete"}"#
        );
        // Without one of the user's, AVA's alone.
        std::fs::remove_file(&out).unwrap();
        run(codex_notify());
        assert!(!out.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hooks_never_hold_the_agent_up() {
        let settings: Value = serde_json::from_str(&claude_settings()).unwrap();
        let command = settings
            .pointer("/hooks/PreToolUse/0/hooks/0/command")
            .unwrap()
            .as_str()
            .unwrap();
        assert!(command.contains("-m 2") && command.ends_with("|| true"));
        assert!(command.contains("${AVA_PROJECT_ID:-}") && command.contains("${AVA_MEMBER_ID:-}"));
        // AVA refuses a post without its token.
        assert!(command.contains("-H \"X-Ava-Token: ${AVA_LOCAL_TOKEN:-}\""));
        assert!(codex_notify().starts_with("notify=[\"sh\", \"-c\", \""));
        assert!(codex_notify().contains("X-Ava-Token: ${AVA_LOCAL_TOKEN:-}"));
    }

    #[test]
    fn hooks_say_which_terminal_the_agent_runs_in() {
        let header = "-H \"X-Ava-Terminal: ${AVA_TERMINAL_ID:-}\"";
        let settings: Value = serde_json::from_str(&claude_settings()).unwrap();
        for hook in ["/hooks/Stop/0/hooks/0/command", "/hooks/PreToolUse/0/hooks/0/command"] {
            let command = settings.pointer(hook).unwrap().as_str().unwrap();
            assert!(command.contains(header), "{command}");
        }
        // Codex's notify: the header inside the JSON-quoted script.
        assert!(
            codex_notify().contains("-H \\\"X-Ava-Terminal: ${AVA_TERMINAL_ID:-}\\\""),
            "{}",
            codex_notify()
        );
        assert_eq!(
            header,
            format!(
                "-H \"{}: ${{{}:-}}\"",
                crate::board::TERMINAL_HEADER,
                crate::board::TERMINAL_VARIABLE
            )
        );
    }

    #[test]
    fn a_posted_event_keeps_its_terminal() {
        let stop = json!({ "hook_event_name": "Stop", "cwd": "/s/p1/x" });
        let event = event_of(&stop, Some("p1"), None, Some("0a1b2c3d-7")).unwrap();
        assert_eq!(
            (event.kind.as_str(), event.terminal.as_deref()),
            ("idle", Some("0a1b2c3d-7"))
        );
        assert_eq!(event.cwd.as_deref(), Some("/s/p1/x"));
        let codex = json!({ "type": "agent-turn-complete", "cwd": "/s/p1/x", "last-assistant-message": "Done" });
        let event = event_of(&codex, None, None, Some("0a1b2c3d-8")).unwrap();
        assert_eq!(
            (event.kind.as_str(), event.terminal.as_deref()),
            ("idle", Some("0a1b2c3d-8"))
        );
        assert_eq!(
            event_of(&stop, None, None, None).unwrap().terminal,
            None,
            "an agent outside AVA's terminals"
        );
        assert!(event_of(&json!({ "type": "other" }), None, None, Some("0a1b2c3d-7")).is_none());
        // Kept in the day's file, and an old line without one still reads.
        let dir = std::env::temp_dir().join(format!("ava-events-tag-{}", uuid::Uuid::new_v4()));
        let events = Events::open(dir.clone());
        events.push(event_of(&stop, None, None, Some("0a1b2c3d-7")).unwrap());
        assert_eq!(
            Events::open(dir.clone()).list()[0].terminal.as_deref(),
            Some("0a1b2c3d-7")
        );
        let old: AgentEvent = serde_json::from_value(json!({ "id": 1, "at": 2, "kind": "idle" })).unwrap();
        assert_eq!(old.terminal, None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
