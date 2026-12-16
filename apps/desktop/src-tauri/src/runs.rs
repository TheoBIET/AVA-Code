//! Headless runs: an agent started without a terminal tab, on the user's own Claude Code (`claude -p`), Codex
//! (`codex exec`), OpenCode or Kilo (`run --format json`, opencode/), in the project's folder, a new session worktree, the memory vault or the home folder. Its JSON
//! stream goes to a transcript in the app data dir (`runs/<id>.jsonl`) and its outcome to a record in `ava.json`:
//! status, start and end, the final message, cost and tokens when the CLI reports them. A run waits for the resource
//! watchdog like any agent start, ends at its timeout, is tried again as many times as asked, and can be cancelled.
//!
//! Runs bill the user's subscription: the API key variables are taken out of their environment unless settings.json
//! says `runs.useApiKey` (otherwise `claude -p` would spend API credits). `commit::ask`, the one-shot answer (commit
//! messages, Ctrl+K), builds its command line and environment here too.

use crate::wsl::Command;
use crate::wsl::Stdio;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::{AgentKind, EnvChange};
use crate::logging::LogErr;
use crate::projects::now;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The event the page follows: a run, after each change.
pub const EVENT: &str = "runs-changed";
/// settings.json: runs may use an API key found in the environment (billed as API usage) rather than the subscription.
pub const USE_API_KEY_SETTING: &str = "runs.useApiKey";
/// The variables that make Claude Code and Codex bill an API account instead of the signed-in subscription.
const API_KEY_VARIABLES: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
];
/// Finished runs kept per project (and for Home); older ones go with their transcripts.
const KEPT: usize = 40;
/// How long a run may last when its automation says nothing.
const DEFAULT_TIMEOUT_MINUTES: u32 = 30;
/// Tries after the first, at most.
pub const MAX_RETRIES: u32 = 3;
/// Other accounts or agents a run may go on with after usage limits, at most.
const MAX_FALLBACKS: usize = 3;
/// The pause before a failed run is tried again.
const RETRY_AFTER: Duration = Duration::from_secs(20);
/// What a final message may weigh in `ava.json`; the transcript has it whole.
const RESULT_CAP: usize = 8 * 1024;
/// AVA's MCP servers, allowed without asking: nobody is there to answer. The old `ava-boards` and the servers by concern
/// (ava_mcp.rs), comma-separated as `--allowedTools` takes them.
pub(crate) const BOARDS_TOOLS: &str =
    "mcp__ava-boards,mcp__ava-board,mcp__ava-orchestrator,mcp__ava-ask,mcp__ava-memory,mcp__ava-design,mcp__ava-pages";

static SETTINGS: OnceLock<PathBuf> = OnceLock::new();

/// Where settings.json is, for the billing rule of runs started without an `AppHandle` (`commit::ask`).
pub fn init(settings: PathBuf) {
    let _ = SETTINGS.set(settings);
}

/// A value of the user's settings.json, for code with no `AppHandle` at hand.
pub(crate) fn setting(key: &str) -> Option<Value> {
    SETTINGS.get().and_then(|path| crate::user_settings::value(path, key))
}

/// Whether the user lets runs use an API key from the environment.
pub(crate) fn use_api_key() -> bool {
    SETTINGS
        .get()
        .and_then(|path| crate::user_settings::value(path, USE_API_KEY_SETTING))
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

/// The environment billed to the subscription: every API key variable cleared (in AVA's own environment too, which a
/// child inherits), unless `use_api_key`.
pub(crate) fn billing_env(env: &mut Vec<EnvChange>, use_api_key: bool) {
    if use_api_key {
        return;
    }
    env.retain(|(variable, _)| !API_KEY_VARIABLES.contains(&variable.as_str()));
    env.extend(API_KEY_VARIABLES.iter().map(|v| ((*v).to_owned(), None)));
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    /// Waiting for its turn: resources, or a retry.
    #[default]
    Queued,
    Running,
    Done,
    Failed,
    TimedOut,
    Cancelled,
    /// Its automation's precheck found nothing to do: no agent ran (prechecks.rs).
    Skipped,
}

impl RunStatus {
    pub fn finished(self) -> bool {
        !matches!(self, Self::Queued | Self::Running)
    }

    /// The word a task's activity says.
    fn word(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::TimedOut => "timed out",
            Self::Cancelled => "cancelled",
            Self::Skipped => "skipped",
        }
    }
}

/// What a run may do without asking, as nobody is there to answer.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Access {
    /// Reads and answers: Claude Code's default mode (what needs a yes is refused), Codex's read-only sandbox.
    ReadOnly,
    /// Edits files in its folder: Claude Code's `acceptEdits`, Codex's `workspace-write`.
    #[default]
    Edit,
    /// Runs commands without asking: Claude Code's `bypassPermissions`, Codex's `danger-full-access`.
    Full,
}

/// Where a run works.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    /// The project's folder.
    #[default]
    Project,
    /// A new session: a worktree on a branch of its own.
    Session,
    /// The memory vault.
    Vault,
    /// The home folder (a run of Home without a vault).
    Home,
}

/// What to run: an automation's action (its prompt a template), or a run started by hand.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpec {
    pub agent: AgentKind,
    /// An account id of the agent; the project's or the active one when `None`.
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    /// `low`, `medium`, `high`… as the CLI takes it.
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub place: Place,
    #[serde(default)]
    pub access: Access,
    /// Markdown.
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub timeout_minutes: Option<u32>,
    /// Tries after the first when it fails or times out.
    #[serde(default)]
    pub retries: u32,
    /// Claude Code only (`--max-turns`).
    #[serde(default)]
    pub max_turns: Option<u32>,
    /// Claude Code only (`--max-budget-usd`).
    #[serde(default)]
    pub max_budget_usd: Option<f64>,
    /// On a usage limit, go on at once with another account or agent (limits.rs) instead of failing.
    #[serde(default)]
    pub fallback: bool,
    /// On a usage limit nothing takes over from, start again in the same folder when it resets (limit_resume.rs).
    #[serde(default)]
    pub resume_on_reset: bool,
}

/// A run and how it went.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    /// `None`: a run of Home.
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub automation_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    pub title: String,
    pub agent: AgentKind,
    /// The account id it runs on, when one was chosen or it fell back on one.
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub place: Place,
    /// The folder it worked in, once known.
    #[serde(default)]
    pub cwd: Option<String>,
    /// The branch of the session it made.
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub status: RunStatus,
    /// 1 for the first try.
    #[serde(default)]
    pub attempt: u32,
    pub created_at: u64,
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub ended_at: Option<u64>,
    /// The prompt sent, placeholders filled.
    #[serde(default)]
    pub prompt: String,
    /// The agent's final message.
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub cost_usd: Option<f64>,
    #[serde(default)]
    pub input_tokens: Option<u64>,
    #[serde(default)]
    pub output_tokens: Option<u64>,
    #[serde(default)]
    pub turns: Option<u32>,
    /// The CLI's conversation id, to resume it in a terminal.
    #[serde(default)]
    pub conversation: Option<String>,
    /// The team member it runs as (a delegation to a member).
    #[serde(default)]
    pub member_id: Option<String>,
    /// The delegation it works for (delegations.rs): its child's run, or the review of its work (`review`).
    #[serde(default)]
    pub delegation_id: Option<String>,
    #[serde(default)]
    pub review: bool,
    /// A side question (`/btw`) on the session at this path (aside.rs): its side panel shows it, run lists do not.
    #[serde(default)]
    pub aside: Option<String>,
    /// A skipped run: how many skips in a row it stands for (the next skip updates it rather than add a run).
    #[serde(default)]
    pub skips: u32,
}

/// A run to start.
pub(crate) struct NewRun {
    pub project_id: Option<String>,
    pub automation_id: Option<String>,
    pub task_id: Option<String>,
    pub title: String,
    /// Its prompt already filled in.
    pub spec: RunSpec,
    /// A folder chosen already, in place of the one `spec.place` names: the branch of a pull request to fix.
    pub folder: Option<PathBuf>,
    /// The branch checked out in `folder`.
    pub branch: Option<String>,
    /// The team member it runs as: its identity, memory and runtime.
    pub member_id: Option<String>,
    /// The delegation it works for, told when it ends; `review`: it reviews the delegation's work.
    pub delegation_id: Option<String>,
    pub review: bool,
}

// ---------------------------------------------------------------------------------------------------------------
// Command lines

/// A headless command line of Claude Code or Codex: shared by runs and `commit::ask`.
pub(crate) struct Headless<'a> {
    pub agent: AgentKind,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub access: Access,
    /// JSON events on stdout (a run), or the answer alone (`ask`).
    pub stream: bool,
    pub max_turns: Option<u32>,
    pub max_budget_usd: Option<f64>,
}

impl Headless<'_> {
    /// The arguments after AVA's own, the prompt not included: it goes on stdin (Codex reads it there after a last
    /// `-`, which the caller adds after its own flags).
    pub fn args(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let model = self.model.map(str::trim).filter(|m| !m.is_empty() && *m != "default");
        let effort = self.effort.map(str::trim).filter(|e| !e.is_empty() && *e != "default");
        // OpenCode and Kilo: JSON events always, `ask` reads its answer from them too.
        if self.agent.opencode_family() {
            return crate::opencode::headless_args(model, effort, self.access);
        }
        match self.agent {
            AgentKind::Claude => {
                out.push("-p".into());
                if self.stream {
                    out.extend(["--output-format", "stream-json", "--verbose"].map(String::from));
                } else {
                    out.extend(["--output-format", "text"].map(String::from));
                }
                match self.access {
                    Access::ReadOnly => {}
                    Access::Edit => out.extend(["--permission-mode", "acceptEdits"].map(String::from)),
                    Access::Full => out.extend(["--permission-mode", "bypassPermissions"].map(String::from)),
                }
                if self.stream {
                    out.extend(["--allowedTools".into(), BOARDS_TOOLS.into()]);
                }
                if let Some(model) = model {
                    out.extend(["--model".into(), model.to_owned()]);
                }
                if let Some(effort) = effort {
                    out.extend(["--effort".into(), effort.to_owned()]);
                }
                if let Some(turns) = self.max_turns.filter(|t| *t > 0) {
                    out.extend(["--max-turns".into(), turns.to_string()]);
                }
                if let Some(budget) = self.max_budget_usd.filter(|b| *b > 0.0) {
                    out.extend(["--max-budget-usd".into(), format!("{budget:.2}")]);
                }
            }
            _ => {
                out.extend(["exec", "--skip-git-repo-check"].map(String::from));
                if self.stream {
                    out.push("--json".into());
                }
                let sandbox = match self.access {
                    Access::ReadOnly => "read-only",
                    Access::Edit => "workspace-write",
                    Access::Full => "danger-full-access",
                };
                out.extend(["--sandbox".into(), sandbox.into()]);
                if let Some(model) = model {
                    out.extend(["--model".into(), model.to_owned()]);
                }
                if let Some(effort) = effort {
                    out.extend(["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]);
                }
            }
        }
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------
// What the stream says

/// What a run's JSON stream said, line by line.
#[derive(Debug, Default, Clone, PartialEq)]
pub(crate) struct Tally {
    pub result: Option<String>,
    pub error: Option<String>,
    pub cost_usd: Option<f64>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub turns: u32,
    pub conversation: Option<String>,
    /// It stopped at its turn or budget limit: trying again would stop there too.
    pub limit: bool,
}

/// One line of `claude -p --output-format stream-json`, `codex exec --json` or OpenCode's `run --format json`.
pub(crate) fn read_line(agent: AgentKind, line: &str, tally: &mut Tally) {
    if agent.opencode_family() {
        crate::opencode::read_line(line, tally);
        return;
    }
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
    let number = |v: &Value, key: &str| v.get(key).and_then(Value::as_u64).unwrap_or(0);
    let kind = event.get("type").and_then(Value::as_str).unwrap_or_default();
    if agent == AgentKind::Claude {
        match kind {
            "system" => {
                if let Some(id) = text(&event, "session_id") {
                    tally.conversation = Some(id);
                }
            }
            "assistant" => {
                let said: Vec<String> = event
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|block| text(block, "text"))
                    .collect();
                if !said.is_empty() {
                    tally.result = Some(said.join("\n\n"));
                }
            }
            "result" => {
                if let Some(result) = text(&event, "result").filter(|r| !r.trim().is_empty()) {
                    tally.result = Some(result);
                }
                tally.cost_usd = event.get("total_cost_usd").and_then(Value::as_f64).or(tally.cost_usd);
                if let Some(turns) = event.get("num_turns").and_then(Value::as_u64) {
                    tally.turns = u32::try_from(turns).unwrap_or(u32::MAX);
                }
                if let Some(usage) = event.get("usage") {
                    tally.input_tokens = number(usage, "input_tokens")
                        + number(usage, "cache_read_input_tokens")
                        + number(usage, "cache_creation_input_tokens");
                    tally.output_tokens = number(usage, "output_tokens");
                }
                let subtype = event.get("subtype").and_then(Value::as_str).unwrap_or("success");
                let failed = event.get("is_error").and_then(Value::as_bool).unwrap_or(false) || subtype != "success";
                if failed {
                    tally.limit = subtype == "error_max_turns" || subtype.contains("budget");
                    tally.error = Some(match subtype {
                        "error_max_turns" => "Stopped at its turn limit.".to_owned(),
                        s if s.contains("budget") => "Stopped at its budget.".to_owned(),
                        "success" => text(&event, "result").unwrap_or_else(|| "Claude Code reported an error.".into()),
                        s => format!(
                            "Claude Code stopped: {}.",
                            s.trim_start_matches("error_").replace('_', " ")
                        ),
                    });
                }
            }
            _ => {}
        }
        return;
    }
    match kind {
        "thread.started" => {
            if let Some(id) = text(&event, "thread_id") {
                tally.conversation = Some(id);
            }
        }
        "item.completed" => {
            if let Some(item) = event.get("item")
                && item.get("type").and_then(Value::as_str) == Some("agent_message")
                && let Some(said) = text(item, "text")
            {
                tally.result = Some(said);
            }
        }
        "turn.completed" => {
            tally.turns += 1;
            if let Some(usage) = event.get("usage") {
                tally.input_tokens += number(usage, "input_tokens");
                tally.output_tokens += number(usage, "output_tokens");
            }
        }
        "turn.failed" => {
            tally.error = event
                .pointer("/error/message")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| Some("Codex failed.".into()));
        }
        "error" => {
            if let Some(message) = text(&event, "message") {
                tally.error = Some(message);
            }
        }
        _ => {}
    }
}

/// One entry of a run's transcript as the page shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// `text` (Markdown the agent wrote), `tool` (a call: `title` its name, `text` its summary), `error`, `attempt`.
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub text: String,
}

pub(crate) fn entry(kind: &'static str, title: Option<String>, text: impl Into<String>) -> Entry {
    Entry {
        kind,
        title,
        text: text.into(),
    }
}

/// The entries of one transcript line.
pub(crate) fn entries_of(agent: AgentKind, line: &str) -> Vec<Entry> {
    let Ok(event) = serde_json::from_str::<Value>(line) else {
        return Vec::new();
    };
    let kind = event.get("type").and_then(Value::as_str).unwrap_or_default();
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
    match kind {
        "ava.attempt" => {
            let n = event.get("attempt").and_then(Value::as_u64).unwrap_or(1);
            return vec![entry("attempt", None, format!("Try {n}"))];
        }
        "ava.error" => return vec![entry("error", None, text(&event, "message"))],
        "ava.fallback" => {
            return vec![entry(
                "attempt",
                None,
                format!("{} Going on with {}.", text(&event, "message"), text(&event, "to")),
            )];
        }
        _ => {}
    }
    if agent.opencode_family() {
        return crate::opencode::entries_of(line);
    }
    if agent == AgentKind::Claude {
        if kind != "assistant" {
            return Vec::new();
        }
        return event
            .pointer("/message/content")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => Some(entry("text", None, text(block, "text"))).filter(|e| !e.text.trim().is_empty()),
                Some("tool_use") => Some(entry(
                    "tool",
                    Some(text(block, "name")),
                    crate::chat::tool_summary(block.get("input").unwrap_or(&Value::Null)),
                )),
                _ => None,
            })
            .collect();
    }
    match kind {
        "item.completed" => {
            let Some(item) = event.get("item") else {
                return Vec::new();
            };
            match item.get("type").and_then(Value::as_str).unwrap_or_default() {
                "agent_message" => vec![entry("text", None, text(item, "text"))],
                "command_execution" => vec![entry("tool", Some("Shell".into()), text(item, "command"))],
                "file_change" => {
                    let paths: Vec<String> = item
                        .get("changes")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .map(|c| text(c, "path"))
                        .collect();
                    vec![entry("tool", Some("Edit".into()), paths.join(", "))]
                }
                "mcp_tool_call" => vec![entry(
                    "tool",
                    Some(format!("{}.{}", text(item, "server"), text(item, "tool"))),
                    String::new(),
                )],
                "web_search" => vec![entry("tool", Some("Search".into()), text(item, "query"))],
                "error" => vec![entry("error", None, text(item, "message"))],
                _ => Vec::new(),
            }
        }
        "turn.failed" => vec![entry(
            "error",
            None,
            event
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("Codex failed."),
        )],
        "error" => vec![entry("error", None, text(&event, "message"))],
        _ => Vec::new(),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The record

/// The runs being carried out: their cancel flag and process.
struct Live {
    cancelled: AtomicBool,
    /// The process group's leader, while it runs.
    pid: AtomicU32,
}

static LIVE: LazyLock<Mutex<HashMap<String, Arc<Live>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn live(id: &str) -> Option<Arc<Live>> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
}

fn transcript_path(store: &Store, id: &str) -> PathBuf {
    store.dir().join("runs").join(format!("{id}.jsonl"))
}

/// Applies `change` to the run and tells the page.
fn update(app: &AppHandle, id: &str, change: impl FnOnce(&mut Run)) -> Option<Run> {
    let store = app.state::<Store>();
    let run = store
        .write(|d| {
            let run = d.runs.iter_mut().find(|r| r.id == id).ok_or("This run is gone.")?;
            change(run);
            Ok(run.clone())
        })
        .map_err(|e| eprintln!("ava: could not save a run: {e}"))
        .ok()?;
    let _ = app.emit(EVENT, &run);
    Some(run)
}

/// The finished runs past the newest `KEPT` of their project (or of Home): their ids.
pub(crate) fn overflow(runs: &[Run]) -> Vec<String> {
    let mut seen: HashMap<Option<&str>, usize> = HashMap::new();
    let mut out = Vec::new();
    for run in runs.iter().rev() {
        if !run.status.finished() {
            continue;
        }
        let count = seen.entry(run.project_id.as_deref()).or_default();
        *count += 1;
        if *count > KEPT {
            out.push(run.id.clone());
        }
    }
    out
}

/// Logs on the run's task, when it has one, and tells the board.
fn task_activity(app: &AppHandle, run: &Run, action: &str, from: Option<String>, to: Option<String>) {
    let (Some(project_id), Some(task_id)) = (&run.project_id, &run.task_id) else {
        return;
    };
    let actor = format!("{}/{}", crate::tasks::AGENT, run.agent.slug());
    let store = app.state::<Store>();
    let project = store.write(|d| {
        let project = crate::projects::find(d, project_id)?;
        let task = project
            .tasks
            .iter_mut()
            .find(|t| &t.id == task_id)
            .ok_or("The task is gone.")?;
        crate::tasks::log(task, &actor, action, from, to);
        Ok(project.clone())
    });
    if let Ok(project) = project {
        let _ = app.emit("project-changed", &project);
    }
}

/// An automation's start its precheck found nothing to do for.
pub(crate) struct Skipped {
    pub project_id: Option<String>,
    pub automation_id: String,
    pub task_id: Option<String>,
    pub title: String,
    pub agent: AgentKind,
    /// Why, in a few words: "no new issue since Dec 12, 09:00".
    pub reason: String,
}

/// Records the skip among the runs: no transcript, no task activity, no inbox item. Skips in a row of one automation
/// stay one run, its count and reason brought up to date, so they never push the real runs out.
pub(crate) fn add_skip(runs: &mut Vec<Run>, skipped: Skipped, at: u64) -> Run {
    let last = runs
        .iter_mut()
        .rev()
        .find(|r| r.automation_id.as_deref() == Some(skipped.automation_id.as_str()));
    if let Some(last) = last.filter(|r| r.status == RunStatus::Skipped && r.task_id == skipped.task_id) {
        last.skips = last.skips.max(1) + 1;
        last.created_at = at;
        last.ended_at = Some(at);
        last.result = Some(skipped.reason);
        last.agent = skipped.agent;
        return last.clone();
    }
    let run = Run {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: skipped.project_id,
        automation_id: Some(skipped.automation_id),
        task_id: skipped.task_id,
        title: skipped.title.trim().chars().take(120).collect(),
        agent: skipped.agent,
        account: None,
        model: None,
        place: Place::default(),
        cwd: None,
        branch: None,
        status: RunStatus::Skipped,
        attempt: 0,
        created_at: at,
        started_at: None,
        ended_at: Some(at),
        prompt: String::new(),
        result: Some(skipped.reason),
        error: None,
        cost_usd: None,
        input_tokens: None,
        output_tokens: None,
        turns: None,
        conversation: None,
        member_id: None,
        delegation_id: None,
        review: false,
        aside: None,
        skips: 1,
    };
    runs.push(run.clone());
    run
}

/// Records a skipped start of an automation and tells the page.
pub(crate) fn skip(app: &AppHandle, skipped: Skipped) {
    let store = app.state::<Store>();
    let run = store.write(|d| {
        let run = add_skip(&mut d.runs, skipped, now());
        let dropped = overflow(&d.runs);
        d.runs.retain(|r| !dropped.contains(&r.id));
        Ok((run, dropped))
    });
    match run {
        Ok((run, dropped)) => {
            for id in dropped {
                let _ = std::fs::remove_file(transcript_path(&store, &id));
            }
            let _ = app.emit(EVENT, &run);
            let _ = app.emit(crate::automations::EVENT, ());
        }
        Err(e) => eprintln!("ava: could not record a skipped run: {e}"),
    }
}

/// Starts a run: recorded as queued at once, carried out in a thread of its own.
pub(crate) fn start(app: &AppHandle, new: NewRun) -> Result<Run> {
    if !new.spec.agent.headless() {
        return Err(format!(
            "{} cannot run headless: pick Claude Code, Codex, OpenCode or Kilo.",
            new.spec.agent.name()
        ));
    }
    if crate::agents::find_command(new.spec.agent).is_none() {
        return Err(format!("{} is not installed on this Mac.", new.spec.agent.name()));
    }
    if new.spec.prompt.trim().is_empty() {
        return Err("Say what the agent should do.".into());
    }
    if new.project_id.is_none() && matches!(new.spec.place, Place::Project | Place::Session) {
        return Err("A run of Home works in the vault or the home folder.".into());
    }
    let run = Run {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: new.project_id,
        automation_id: new.automation_id,
        task_id: new.task_id,
        title: new.title.trim().chars().take(120).collect(),
        agent: new.spec.agent,
        account: new.spec.account.clone().filter(|a| !a.is_empty()),
        model: new.spec.model.clone().filter(|m| !m.trim().is_empty()),
        place: new.spec.place,
        cwd: new.folder.as_ref().map(|f| f.to_string_lossy().into_owned()),
        branch: new.branch.clone(),
        status: RunStatus::Queued,
        attempt: 1,
        created_at: now(),
        started_at: None,
        ended_at: None,
        prompt: new.spec.prompt.clone(),
        result: None,
        error: None,
        cost_usd: None,
        input_tokens: None,
        output_tokens: None,
        turns: None,
        conversation: None,
        member_id: new.member_id,
        delegation_id: new.delegation_id,
        review: new.review,
        aside: None,
        skips: 0,
    };
    let store = app.state::<Store>();
    let dropped = store.write(|d| {
        d.runs.push(run.clone());
        let dropped = overflow(&d.runs);
        d.runs.retain(|r| !dropped.contains(&r.id));
        Ok(dropped)
    })?;
    for id in dropped {
        let _ = std::fs::remove_file(transcript_path(&store, &id));
    }
    LIVE.lock().unwrap_or_else(|e| e.into_inner()).insert(
        run.id.clone(),
        Arc::new(Live {
            cancelled: AtomicBool::new(false),
            pid: AtomicU32::new(0),
        }),
    );
    let _ = app.emit(EVENT, &run);
    task_activity(app, &run, "run", None, Some(run.title.clone()));
    let (handle, id, spec) = (app.clone(), run.id.clone(), new.spec);
    std::thread::spawn(move || {
        carry_out(&handle, &id, &spec);
        LIVE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    });
    Ok(run)
}

/// The run from queue to end, tries included. A usage limit is not tried again on the same account: the run goes on
/// with another account or agent when its spec allows it (`fallback`), else it ends and the inbox offers to continue.
fn carry_out(app: &AppHandle, id: &str, spec: &RunSpec) {
    let Some(live) = live(id) else { return };
    let store = app.state::<Store>();
    let Some(run) = store.read(|d| d.runs.iter().find(|r| r.id == id).cloned()) else {
        return;
    };
    let transcript = transcript_path(&store, id);
    if let Some(dir) = transcript.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tries = 1 + spec.retries.min(MAX_RETRIES);
    // A run given its folder (a pull request's branch) works there; the others find theirs on the first try.
    let mut cwd: Option<PathBuf> = run.cwd.as_ref().map(PathBuf::from);
    let mut last = None;
    let mut spec = spec.clone();
    let mut run = run;
    // The accounts that hit their limit in this run.
    let mut limited: Vec<(AgentKind, String)> = Vec::new();
    let mut failures = 0;
    let mut attempt = 0;
    loop {
        attempt += 1;
        if attempt > 1 {
            update(app, id, |r| {
                r.status = RunStatus::Queued;
                r.attempt = attempt;
            });
            // A fallback goes on at once; a failure waits a little.
            if limited.is_empty() && sleep_unless_cancelled(&live, RETRY_AFTER) {
                break;
            }
        }
        append(
            &transcript,
            &serde_json::json!({"type": "ava.attempt", "attempt": attempt}),
        );
        let outcome = attempt_once(app, &store, &run, &spec, &live, &transcript, &mut cwd);
        let hit = matches!(outcome.status, RunStatus::Failed)
            .then(|| usage_limit(&outcome))
            .flatten();
        if let Some(message) = hit {
            let project = run.project_id.as_deref();
            let account = crate::agents::account_id_for(&store, spec.agent, spec.account.as_deref(), project);
            limited.push((spec.agent, account.clone()));
            let next = if spec.fallback && limited.len() <= MAX_FALLBACKS {
                app.try_state::<crate::usage::UsageState>().and_then(|usage| {
                    crate::limits::fallbacks(&store, &usage, project, spec.agent, Some(&account))
                        .into_iter()
                        .find(|f| !limited.contains(&(f.agent, f.account_id.clone())))
                })
            } else {
                None
            };
            let Some(next) = next else {
                // Nobody to go on with: it starts again once the limit resets, when that was chosen, or the inbox
                // offers to continue by hand.
                if let Some(dir) = &cwd {
                    let hit = crate::limits::Hit {
                        project_id: run.project_id.clone(),
                        cwd: dir.to_string_lossy().into_owned(),
                        runtime: spec.agent,
                        member: None,
                        account: Some(account),
                        message,
                    };
                    match again(&store, &run, &spec) {
                        Some(seat) => crate::limits::record_stop(app, hit, seat, spec.resume_on_reset),
                        None => crate::limits::record(app, hit),
                    }
                }
                last = Some(outcome);
                break;
            };
            append(
                &transcript,
                &serde_json::json!({
                    "type": "ava.fallback",
                    "message": message,
                    "from": spec.agent,
                    "agent": next.agent,
                    "to": next.label,
                }),
            );
            let from = spec.agent.name();
            if next.agent != spec.agent {
                // Models and efforts are each agent's own: OpenCode and Kilo go on with their default model in AVA.
                spec.model.clone_from(&next.model);
                spec.effort = None;
            }
            spec.agent = next.agent;
            spec.account = Some(next.account_id.clone());
            if !run.prompt.contains(crate::limits::RETRY_NOTE_MARK) {
                run.prompt = crate::limits::retry_prompt(&run.prompt, from);
            }
            let (agent, account, model) = (next.agent, next.account_id, spec.model.clone());
            update(app, id, |r| {
                r.agent = agent;
                r.account = Some(account);
                r.model = model;
            });
            last = Some(outcome);
            continue;
        }
        let again = matches!(outcome.status, RunStatus::Failed | RunStatus::TimedOut) && !outcome.tally.limit;
        last = Some(outcome);
        failures += 1;
        if !again || failures >= tries {
            break;
        }
    }
    let outcome = last.unwrap_or_else(|| Outcome::ended(RunStatus::Cancelled, None));
    let status = if live.cancelled.load(Ordering::Relaxed) {
        RunStatus::Cancelled
    } else {
        outcome.status
    };
    if let Some(error) = &outcome.error {
        append(&transcript, &serde_json::json!({"type": "ava.error", "message": error}));
    }
    let tally = outcome.tally;
    let finished = update(app, id, |r| {
        r.status = status;
        r.ended_at = Some(now());
        r.result = tally.result.map(|t| cap(&t));
        r.error = if status == RunStatus::Done { None } else { outcome.error };
        r.cost_usd = tally.cost_usd;
        r.input_tokens = (tally.input_tokens > 0).then_some(tally.input_tokens);
        r.output_tokens = (tally.output_tokens > 0).then_some(tally.output_tokens);
        r.turns = (tally.turns > 0).then_some(tally.turns);
        r.conversation = tally.conversation;
    });
    if let Some(run) = finished {
        task_activity(
            app,
            &run,
            "runEnded",
            Some(run.title.clone()),
            Some(status.word().to_owned()),
        );
        crate::delegations::run_finished(app, &run);
    }
}

/// How a run stopped by a usage limit starts again when it resets. Not a side question, nor a delegation's run: its
/// lead was told it failed, and decides.
fn again(store: &Store, run: &Run, spec: &RunSpec) -> Option<crate::limit_resume::Seat> {
    // As recorded: its branch is known since its folder is, and what it is for may be written after it started.
    let recorded = store.read(|d| d.runs.iter().find(|r| r.id == run.id).cloned())?;
    if recorded.aside.is_some() || run.delegation_id.is_some() {
        return None;
    }
    let mut spec = spec.clone();
    spec.prompt = if run.prompt.contains(crate::limits::RETRY_NOTE_MARK) {
        run.prompt.clone()
    } else {
        crate::limits::retry_prompt(&run.prompt, spec.agent.name())
    };
    Some(crate::limit_resume::Seat::Run {
        spec: Box::new(spec),
        title: run.title.clone(),
        automation: run.automation_id.clone(),
        task: run.task_id.clone(),
        branch: recorded.branch,
    })
}

/// The usage limit a failed try ended on, as the agent said it: in its error, its last message or its stderr.
fn usage_limit(outcome: &Outcome) -> Option<String> {
    [outcome.error.as_deref(), outcome.tally.result.as_deref()]
        .into_iter()
        .flatten()
        .find_map(crate::limits::detect)
}

/// Sleeps `wait` unless the run is cancelled meanwhile; true when it was.
fn sleep_unless_cancelled(live: &Live, wait: Duration) -> bool {
    let step = Duration::from_millis(500);
    let mut left = wait;
    while !left.is_zero() {
        if live.cancelled.load(Ordering::Relaxed) {
            return true;
        }
        let nap = left.min(step);
        std::thread::sleep(nap);
        left -= nap;
    }
    live.cancelled.load(Ordering::Relaxed)
}

struct Outcome {
    status: RunStatus,
    error: Option<String>,
    tally: Tally,
}

impl Outcome {
    fn ended(status: RunStatus, error: Option<String>) -> Self {
        Self {
            status,
            error,
            tally: Tally::default(),
        }
    }
}

/// One try: its turn from the watchdog, its folder (a session is made on the first try only), the process.
fn attempt_once(
    app: &AppHandle,
    store: &Store,
    run: &Run,
    spec: &RunSpec,
    live: &Live,
    transcript: &Path,
    cwd: &mut Option<PathBuf>,
) -> Outcome {
    let project_id = run.project_id.clone().unwrap_or_default();
    let label = format!("{}: {}", spec.agent.name(), run.title);
    let cancelled = || live.cancelled.load(Ordering::Relaxed);
    let ticket = match crate::watchdog::wait_turn(app, label, project_id.clone(), &cancelled) {
        Ok(ticket) => ticket,
        Err(error) if cancelled() => return Outcome::ended(RunStatus::Cancelled, Some(error)),
        Err(error) => return Outcome::ended(RunStatus::Failed, Some(error)),
    };
    if cancelled() {
        return Outcome::ended(RunStatus::Cancelled, None);
    }
    let mut branch = run.branch.clone();
    let dir = match cwd.clone() {
        Some(dir) => dir,
        None => match folder(app, store, run, spec) {
            Ok((dir, made)) => {
                let shown = dir.to_string_lossy().into_owned();
                branch.clone_from(&made);
                update(app, &run.id, |r| {
                    r.cwd = Some(shown);
                    r.branch = made;
                });
                *cwd = Some(dir.clone());
                dir
            }
            Err(error) => return Outcome::ended(RunStatus::Failed, Some(error)),
        },
    };
    let headless = Headless {
        agent: spec.agent,
        model: spec.model.as_deref(),
        effort: spec.effort.as_deref(),
        access: spec.access,
        stream: true,
        max_turns: spec.max_turns,
        max_budget_usd: spec.max_budget_usd,
    };
    let mut args = headless.args();
    if spec.agent == AgentKind::Codex {
        args.push("-".into());
    }
    // A run of Home in the home folder is the lead's, across every project; the vault's (the consolidation) is not. A
    // delegation to a team member runs as that member.
    let member = run
        .member_id
        .as_deref()
        .or((run.project_id.is_none() && spec.place == Place::Home).then_some(crate::bots::LEAD));
    let command = crate::terminal::agent_command_as(
        app,
        store,
        &project_id,
        spec.agent,
        member,
        args,
        ticket,
        spec.account.as_deref(),
        crate::asks::Seat::Run,
    );
    let mut command = match command {
        Ok(command) => command,
        Err(error) => return Outcome::ended(RunStatus::Failed, Some(error)),
    };
    // OpenCode and Kilo bill whatever provider their config names (an internal LLM's key may be one of these).
    if !command.kind.opencode_family() {
        billing_env(&mut command.env, use_api_key());
    }
    // Its branch, as AVA's terminals say it: a delegation's child that delegates in turn is known by it.
    if let Some(branch) = branch {
        command
            .env
            .push((crate::board::BRANCH_VARIABLE.to_owned(), Some(branch)));
    }
    // In a session, its own ports and database.
    command.env.extend(crate::isolation::env_for(store, &dir));
    update(app, &run.id, |r| {
        r.status = RunStatus::Running;
        r.started_at.get_or_insert_with(now);
    });
    let timeout = Duration::from_secs(u64::from(spec.timeout_minutes.unwrap_or(DEFAULT_TIMEOUT_MINUTES).max(1)) * 60);
    let started = crate::events::NewEvent {
        project_id: run.project_id.clone(),
        cwd: Some(dir.to_string_lossy().into_owned()),
        runtime: Some(spec.agent),
        kind: "started".into(),
        detail: Some(run.title.clone()),
        ..Default::default()
    };
    crate::events::record(app, started.clone());
    let outcome = execute(&command, &dir, &run.prompt, timeout, transcript, live);
    crate::events::record(
        app,
        crate::events::NewEvent {
            kind: "ended".into(),
            detail: Some(format!("{} {}", run.title, outcome.status.word())),
            ..started
        },
    );
    outcome
}

/// Where the run works, and the branch of the session made for it.
fn folder(app: &AppHandle, store: &Store, run: &Run, spec: &RunSpec) -> Result<(PathBuf, Option<String>)> {
    let project = || {
        let id = run.project_id.as_deref().ok_or("This run has no project.")?;
        store
            .read(|d| d.projects.iter().find(|p| p.id == id).map(|p| p.path.clone()))
            .ok_or_else(crate::projects::not_found)?
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .ok_or_else(|| "Choose the project's folder first.".to_owned())
    };
    match spec.place {
        Place::Project => Ok((project()?, None)),
        Place::Session => {
            let id = run.project_id.as_deref().ok_or("This run has no project.")?;
            let session = crate::sessions::session_for_run(store, id, &run.title, run.task_id.as_deref(), spec.agent)?;
            Ok((PathBuf::from(session.path), Some(session.branch)))
        }
        Place::Vault => {
            let settings = app.state::<crate::user_settings::SettingsPath>();
            let vault = crate::memory::vault(&settings.0).ok_or("Set the memory's vault in Settings first.")?;
            Ok((vault, None))
        }
        Place::Home => Ok((crate::agents::home(), None)),
    }
}

fn append(transcript: &Path, line: &Value) {
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(transcript) {
        let _ = writeln!(file, "{line}");
    }
}

/// The process: its stream into the transcript and the tally, ended at `timeout` or when cancelled.
fn execute(
    command: &crate::terminal::AgentCommand,
    dir: &Path,
    prompt: &str,
    timeout: Duration,
    transcript: &Path,
    live: &Live,
) -> Outcome {
    let mut process = Command::new(&command.program);
    process
        .args(&command.args)
        .current_dir(dir)
        .env("PATH", crate::agents::program_path())
        .env_remove("NO_COLOR")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut process, 0);
    crate::terminal::apply_env(&mut process, &command.env);
    let mut child = match process.spawn() {
        Ok(child) => child,
        Err(e) => {
            return Outcome::ended(
                RunStatus::Failed,
                Some(format!("{} did not start: {e}", command.kind.name())),
            );
        }
    };
    live.pid.store(child.id(), Ordering::Relaxed);
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(prompt.as_bytes());
    }
    let stderr = child.stderr.take();
    let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let tail_reader = stderr.map(|stderr| {
        let tail = tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(std::result::Result::ok) {
                let mut tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                if tail.len() == 8 {
                    tail.pop_front();
                }
                tail.push_back(line);
            }
        })
    });
    // The clock: a channel that the end of the stream closes, or that times out first.
    let (done, clock) = std::sync::mpsc::channel::<()>();
    let pid = child.id();
    let timed_out = Arc::new(AtomicBool::new(false));
    let timer = {
        let timed_out = timed_out.clone();
        std::thread::spawn(move || {
            if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = clock.recv_timeout(timeout) {
                timed_out.store(true, Ordering::Relaxed);
                stop_group(pid);
            }
        })
    };
    let mut tally = Tally::default();
    if let Some(stdout) = child.stdout.take() {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(transcript)
            .ok();
        for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
            if line.trim().is_empty() {
                continue;
            }
            if let Some(file) = file.as_mut() {
                let _ = writeln!(file, "{line}");
            }
            read_line(command.kind, &line, &mut tally);
        }
    }
    let status = child.wait().ok();
    drop(done);
    let _ = timer.join();
    if let Some(reader) = tail_reader {
        let _ = reader.join();
    }
    live.pid.store(0, Ordering::Relaxed);
    let stderr: Vec<String> = tail.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect();
    let code = status.and_then(|s| s.code());
    let (status, error) = settle(
        live.cancelled.load(Ordering::Relaxed),
        timed_out.load(Ordering::Relaxed),
        code,
        &tally,
        &stderr,
        timeout,
    );
    Outcome { status, error, tally }
}

/// How a try ended, from what is known once its process is gone.
pub(crate) fn settle(
    cancelled: bool,
    timed_out: bool,
    code: Option<i32>,
    tally: &Tally,
    stderr: &[String],
    timeout: Duration,
) -> (RunStatus, Option<String>) {
    if cancelled {
        return (RunStatus::Cancelled, None);
    }
    if timed_out {
        return (
            RunStatus::TimedOut,
            Some(format!("Stopped after {} minutes.", timeout.as_secs() / 60)),
        );
    }
    if code == Some(0) && tally.error.is_none() {
        return (RunStatus::Done, None);
    }
    let error = tally
        .error
        .clone()
        .or_else(|| stderr.iter().rev().find(|l| !l.trim().is_empty()).cloned())
        .unwrap_or_else(|| match code {
            Some(code) => format!("Ended with exit code {code}."),
            None => "Ended by a signal.".to_owned(),
        });
    (RunStatus::Failed, Some(error))
}

/// Asks the process group to end, then makes sure a few seconds later.
fn stop_group(pid: u32) {
    #[cfg(windows)]
    crate::wsl::kill_tree(pid);
    #[cfg(unix)]
    if let Ok(pid) = i32::try_from(pid)
        && pid > 0
    {
        // SAFETY: `kill` with a negative pid signals the process group the run's child leads (made with
        // `process_group(0)`); it touches no memory of ours.
        unsafe { libc::kill(-pid, libc::SIGTERM) };
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            // SAFETY: as above; the group may be gone already, which `kill` reports and we ignore.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
        });
    }
}

fn cap(text: &str) -> String {
    if text.len() <= RESULT_CAP {
        return text.to_owned();
    }
    let cut = (0..=RESULT_CAP).rev().find(|&i| text.is_char_boundary(i)).unwrap_or(0);
    format!("{}…", &text[..cut])
}

/// Runs AVA was carrying out when it quit or crashed: ended, as nothing carries them out anymore.
pub(crate) fn recover(store: &Store) {
    let stale = store.read(|d| d.runs.iter().any(|r| !r.status.finished()));
    if stale {
        store
            .write(|d| {
                for run in d.runs.iter_mut().filter(|r| !r.status.finished()) {
                    run.status = RunStatus::Failed;
                    run.ended_at = Some(now());
                    run.error = Some("AVA quit while it ran.".into());
                }
                Ok(())
            })
            .log_err("could not end the runs left from before");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

/// The runs of a project, or every run (`None`, Home), newest first.
#[tauri::command]
pub fn list_runs(store: State<'_, Store>, project_id: Option<String>) -> Vec<Run> {
    store.read(|d| {
        d.runs
            .iter()
            .rev()
            .filter(|r| project_id.is_none() || r.project_id == project_id)
            .filter(|r| r.aside.is_none())
            .cloned()
            .collect()
    })
}

/// A run started by hand: a prompt, an agent and a place, on a task or not.
#[tauri::command]
pub fn start_run(
    app: AppHandle,
    project_id: Option<String>,
    task_id: Option<String>,
    title: String,
    spec: RunSpec,
) -> Result<Run> {
    let title = if title.trim().is_empty() {
        spec.prompt
            .lines()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Run")
            .to_owned()
    } else {
        title
    };
    start(
        &app,
        NewRun {
            project_id: project_id.filter(|p| !p.is_empty()),
            automation_id: None,
            task_id,
            title,
            spec,
            folder: None,
            branch: None,
            member_id: None,
            delegation_id: None,
            review: false,
        },
    )
}

/// Cancels a run: out of the queue, or its processes asked to end.
#[tauri::command]
pub fn cancel_run(app: AppHandle, id: String) -> Result<()> {
    let Some(live) = live(&id) else {
        return Err("This run has ended already.".into());
    };
    live.cancelled.store(true, Ordering::Relaxed);
    let pid = live.pid.load(Ordering::Relaxed);
    if pid != 0 {
        stop_group(pid);
    }
    update(&app, &id, |r| {
        if r.status == RunStatus::Queued {
            r.error = Some("Cancelled.".into());
        }
    });
    Ok(())
}

/// A run's transcript, as the page shows it.
#[tauri::command]
pub async fn run_transcript(store: State<'_, Store>, id: String) -> Result<Vec<Entry>> {
    let agent = store
        .read(|d| d.runs.iter().find(|r| r.id == id).map(|r| r.agent))
        .ok_or("This run is gone.")?;
    let path = transcript_path(&store, &id);
    crate::github::blocking(move || {
        Ok(transcript_entries(
            agent,
            &std::fs::read_to_string(&path).unwrap_or_default(),
        ))
    })
    .await
}

/// A transcript's entries, `agent` being the run's last: a run that fell back on another agent reads each part with
/// the agent that wrote it.
fn transcript_entries(agent: AgentKind, text: &str) -> Vec<Entry> {
    let switch = |line: &str, key: &str| {
        let event = serde_json::from_str::<Value>(line).ok()?;
        if event.get("type").and_then(Value::as_str) != Some("ava.fallback") {
            return None;
        }
        serde_json::from_value::<AgentKind>(event.get(key)?.clone()).ok()
    };
    let mut current = text.lines().find_map(|l| switch(l, "from")).unwrap_or(agent);
    text.lines()
        .flat_map(|line| {
            let entries = entries_of(current, line);
            if let Some(next) = switch(line, "agent") {
                current = next;
            }
            entries
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(agent: AgentKind) -> Headless<'static> {
        Headless {
            agent,
            model: Some("opus"),
            effort: Some("high"),
            access: Access::Edit,
            stream: true,
            max_turns: Some(12),
            max_budget_usd: Some(2.5),
        }
    }

    #[test]
    fn builds_each_agents_headless_line() {
        let claude = spec(AgentKind::Claude).args();
        assert_eq!(&claude[..4], ["-p", "--output-format", "stream-json", "--verbose"]);
        for pair in [
            ["--permission-mode", "acceptEdits"],
            ["--allowedTools", BOARDS_TOOLS],
            ["--model", "opus"],
            ["--effort", "high"],
            ["--max-turns", "12"],
            ["--max-budget-usd", "2.50"],
        ] {
            assert!(claude.windows(2).any(|w| w == pair), "{pair:?} in {claude:?}");
        }
        let codex = spec(AgentKind::Codex).args();
        assert_eq!(&codex[..3], ["exec", "--skip-git-repo-check", "--json"]);
        assert!(codex.windows(2).any(|w| w == ["--sandbox", "workspace-write"]));
        assert!(codex.contains(&"model_reasoning_effort=\"high\"".to_owned()));
        assert!(!codex.iter().any(|a| a.contains("turns")), "Codex has no turn limit");
        let ask = Headless {
            access: Access::ReadOnly,
            stream: false,
            model: Some("default"),
            effort: None,
            ..spec(AgentKind::Claude)
        }
        .args();
        assert_eq!(&ask[..3], ["-p", "--output-format", "text"]);
        assert!(!ask.iter().any(|a| a == "--permission-mode" || a == "--model"));
        let full = Headless {
            access: Access::Full,
            ..spec(AgentKind::Codex)
        };
        assert!(full.args().windows(2).any(|w| w == ["--sandbox", "danger-full-access"]));
    }

    #[test]
    fn strips_api_keys_unless_allowed() {
        let mut env: Vec<EnvChange> = vec![
            ("CLAUDE_CONFIG_DIR".into(), Some("/a".into())),
            ("OPENAI_API_KEY".into(), Some("sk-integration".into())),
        ];
        billing_env(&mut env, false);
        for variable in API_KEY_VARIABLES {
            assert_eq!(
                env.iter().filter(|(v, _)| v == variable).collect::<Vec<_>>(),
                vec![&((*variable).to_owned(), None)],
                "{variable} cleared once"
            );
        }
        assert!(env.contains(&("CLAUDE_CONFIG_DIR".into(), Some("/a".into()))));
        let mut kept: Vec<EnvChange> = vec![("ANTHROPIC_API_KEY".into(), Some("sk".into()))];
        billing_env(&mut kept, true);
        assert_eq!(kept, vec![("ANTHROPIC_API_KEY".into(), Some("sk".into()))]);
    }

    #[test]
    fn reads_claude_streams() {
        let mut tally = Tally::default();
        for line in [
            r#"{"type":"system","subtype":"init","session_id":"s-1"}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","name":"Read","input":{"file_path":"/a.rs"}}]}}"#,
            r#"{"type":"result","subtype":"success","is_error":false,"result":"All good.","num_turns":3,"total_cost_usd":0.42,"usage":{"input_tokens":10,"cache_read_input_tokens":100,"cache_creation_input_tokens":5,"output_tokens":7}}"#,
        ] {
            read_line(AgentKind::Claude, line, &mut tally);
        }
        assert_eq!(tally.conversation.as_deref(), Some("s-1"));
        assert_eq!(tally.result.as_deref(), Some("All good."));
        assert_eq!((tally.turns, tally.input_tokens, tally.output_tokens), (3, 115, 7));
        assert_eq!(tally.cost_usd, Some(0.42));
        assert!(tally.error.is_none());
        let mut limited = Tally::default();
        read_line(
            AgentKind::Claude,
            r#"{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":5}"#,
            &mut limited,
        );
        assert!(limited.limit);
        assert_eq!(limited.error.as_deref(), Some("Stopped at its turn limit."));
        let entries = entries_of(
            AgentKind::Claude,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","name":"Read","input":{"file_path":"/a.rs"}}]}}"#,
        );
        assert_eq!(entries[0].kind, "text");
        assert_eq!(
            (entries[1].title.as_deref(), entries[1].text.as_str()),
            (Some("Read"), "/a.rs")
        );
    }

    #[test]
    fn reads_codex_streams() {
        let mut tally = Tally::default();
        for line in [
            r#"{"type":"thread.started","thread_id":"t-1"}"#,
            r#"{"type":"item.completed","item":{"id":"1","type":"command_execution","command":"ls"}}"#,
            r#"{"type":"item.completed","item":{"id":"2","type":"agent_message","text":"Done it."}}"#,
            r#"{"type":"turn.completed","usage":{"input_tokens":200,"cached_input_tokens":50,"output_tokens":20}}"#,
            "not json",
        ] {
            read_line(AgentKind::Codex, line, &mut tally);
        }
        assert_eq!(tally.conversation.as_deref(), Some("t-1"));
        assert_eq!(tally.result.as_deref(), Some("Done it."));
        assert_eq!((tally.turns, tally.input_tokens, tally.output_tokens), (1, 200, 20));
        let mut failed = Tally::default();
        read_line(
            AgentKind::Codex,
            r#"{"type":"turn.failed","error":{"message":"usage limit reached"}}"#,
            &mut failed,
        );
        assert_eq!(failed.error.as_deref(), Some("usage limit reached"));
        let shell = entries_of(
            AgentKind::Codex,
            r#"{"type":"item.completed","item":{"type":"command_execution","command":"ls"}}"#,
        );
        assert_eq!(shell[0].title.as_deref(), Some("Shell"));
    }

    #[test]
    fn settles_each_ending() {
        let minute = Duration::from_secs(60);
        let ok = Tally::default();
        assert_eq!(settle(false, false, Some(0), &ok, &[], minute), (RunStatus::Done, None));
        assert_eq!(settle(true, true, Some(1), &ok, &[], minute).0, RunStatus::Cancelled);
        assert_eq!(
            settle(false, true, None, &ok, &[], minute * 5),
            (RunStatus::TimedOut, Some("Stopped after 5 minutes.".into()))
        );
        let stderr = vec!["warning".to_owned(), "Error: not signed in".to_owned(), String::new()];
        assert_eq!(
            settle(false, false, Some(1), &ok, &stderr, minute),
            (RunStatus::Failed, Some("Error: not signed in".into()))
        );
        let said = Tally {
            error: Some("Stopped at its budget.".into()),
            ..Tally::default()
        };
        assert_eq!(settle(false, false, Some(0), &said, &[], minute).0, RunStatus::Failed);
        assert_eq!(
            settle(false, false, None, &ok, &[], minute).1.as_deref(),
            Some("Ended by a signal.")
        );
    }

    fn run(id: &str, project: Option<&str>, status: RunStatus) -> Run {
        Run {
            id: id.into(),
            project_id: project.map(str::to_owned),
            automation_id: None,
            task_id: None,
            title: id.into(),
            agent: AgentKind::Claude,
            account: None,
            model: None,
            place: Place::Project,
            cwd: None,
            branch: None,
            status,
            attempt: 1,
            created_at: 0,
            started_at: None,
            ended_at: None,
            prompt: String::new(),
            result: None,
            error: None,
            cost_usd: None,
            input_tokens: None,
            output_tokens: None,
            turns: None,
            conversation: None,
            member_id: None,
            delegation_id: None,
            review: false,
            aside: None,
            skips: 0,
        }
    }

    #[test]
    fn skips_in_a_row_stay_one_run() {
        let skipped = |reason: &str| Skipped {
            project_id: Some("p".into()),
            automation_id: "triage".into(),
            task_id: None,
            title: "Issue triage".into(),
            agent: AgentKind::Claude,
            reason: reason.into(),
        };
        let mut runs = vec![Run {
            automation_id: Some("triage".into()),
            ..run("real", Some("p"), RunStatus::Done)
        }];
        let first = add_skip(&mut runs, skipped("no new issue since Dec 12, 09:00"), 10);
        assert_eq!(
            (first.status, first.skips, first.result.as_deref()),
            (RunStatus::Skipped, 1, Some("no new issue since Dec 12, 09:00"))
        );
        assert!(first.status.finished() && first.prompt.is_empty() && first.cost_usd.is_none());
        let second = add_skip(&mut runs, skipped("no new issue since Dec 13, 09:00"), 20);
        assert_eq!(runs.len(), 2, "the same run, brought up to date");
        assert_eq!(
            (second.id.as_str(), second.skips, second.created_at),
            (first.id.as_str(), 2, 20)
        );
        assert_eq!(second.result.as_deref(), Some("no new issue since Dec 13, 09:00"));
        // Another automation's skip, or a real run between, starts a new one.
        let other = add_skip(
            &mut runs,
            Skipped {
                automation_id: "deps".into(),
                ..skipped("dependencies up to date (pnpm)")
            },
            30,
        );
        assert_ne!(other.id, first.id);
        runs.push(Run {
            automation_id: Some("triage".into()),
            ..run("real-2", Some("p"), RunStatus::Done)
        });
        assert_eq!(add_skip(&mut runs, skipped("none"), 40).skips, 1);
        assert_eq!(runs.len(), 5);
        // As saved and read back, by this build and by an older file without the field.
        let json = serde_json::to_value(&runs[2]).expect("json");
        assert_eq!(json["status"], "skipped");
        let old: Run = serde_json::from_value(serde_json::json!({
            "id": "r", "title": "Old", "agent": "codex", "createdAt": 0, "status": "done"
        }))
        .expect("an old run");
        assert_eq!(old.skips, 0);
    }

    #[test]
    fn a_run_that_fell_back_reads_each_agents_part() {
        let text = [
            r#"{"type":"ava.attempt","attempt":1}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Half done."}]}}"#,
            r#"{"type":"ava.fallback","message":"You've hit your limit · resets 3pm","from":"claude","agent":"codex","to":"Codex"}"#,
            r#"{"type":"ava.attempt","attempt":2}"#,
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"All done."}}"#,
        ]
        .join("\n");
        let entries = transcript_entries(AgentKind::Codex, &text);
        let said: Vec<&str> = entries.iter().map(|e| e.text.as_str()).collect();
        assert_eq!(
            said,
            [
                "Try 1",
                "Half done.",
                "You've hit your limit · resets 3pm Going on with Codex.",
                "Try 2",
                "All done."
            ]
        );
        assert_eq!(
            crate::limits::detect("Claude AI usage limit reached|1765540800").as_deref(),
            Some("Claude AI usage limit reached|1765540800")
        );
    }

    #[test]
    fn keeps_the_newest_finished_runs_of_each_project() {
        let mut runs: Vec<Run> = (0..KEPT + 3)
            .map(|i| run(&format!("a{i}"), Some("a"), RunStatus::Done))
            .collect();
        runs.insert(0, run("live", Some("a"), RunStatus::Running));
        runs.push(run("home", None, RunStatus::Failed));
        let dropped = overflow(&runs);
        assert_eq!(dropped, vec!["a2", "a1", "a0"]);
        assert!(RunStatus::TimedOut.finished() && !RunStatus::Queued.finished());
        let text = "é".repeat(RESULT_CAP);
        assert!(cap(&text).ends_with('…'));
    }
}
