//! Subagents: what a session's agent launched to work beside it (Claude Code's Agent/Task tool, Codex's spawned
//! threads), read from the agents' own transcripts, read-only.
//!
//! - **Claude Code** keeps a conversation in `<config>/projects/<folder>/<session>.jsonl`. Since 2.x each subagent has
//!   its own transcript next to it, `<session>/subagents/agent-<id>.jsonl`, with `agent-<id>.meta.json` (its type,
//!   description, model, the `toolUseId` that launched it, `finished`). The parent says how each one ended: the Agent
//!   tool's result (`toolUseResult.status` `completed` with its totals, or `async_launched` for one in the background)
//!   and, for those, a `<task-notification>` (status, tokens, tool uses, duration). Older versions wrote subagents'
//!   messages into the parent itself, as lines with `isSidechain: true`: they are read too.
//! - **Codex** writes each spawned agent as a rollout of its own (`sessions/YYYY/MM/DD/rollout-*.jsonl`) whose first
//!   line names its parent thread (`source.subagent.thread_spawn.parent_thread_id`), with its nickname.
//!
//! The session's conversation is the newest transcript of its folder. Files are read incrementally (only what was
//! appended since the last read) and cached, so the sidebar's counts stay cheap; a watcher on the agents' folders says
//! when a session's subagents changed (`subagents-changed`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::agents::AgentKind;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Steps kept per subagent for the panel, and for its whole transcript.
const SUMMARY_STEPS: usize = 6;
const TRANSCRIPT_STEPS: usize = 600;
/// A step's text, at most, in the panel and in the transcript.
const SUMMARY_TEXT: usize = 280;
const TRANSCRIPT_TEXT: usize = 6000;
/// A subagent that said nothing for this long and never said it ended has stopped (its agent was closed).
const STALE: Duration = Duration::from_secs(10 * 60);
/// Codex rollouts older than this are not looked through.
const CODEX_DAYS: u64 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Running,
    Done,
    Failed,
    /// Neither done nor failed, and silent for a while: its agent was closed or cut off.
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StepKind {
    /// What it was asked.
    Prompt,
    /// What it said.
    Text,
    /// A tool it called.
    Tool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub kind: StepKind,
    pub text: String,
    /// The tool's name, for a tool call.
    pub tool: Option<String>,
    pub at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Subagent {
    /// Claude Code's agent id (or the launching tool call's id until it has one), Codex's thread id.
    pub id: String,
    pub description: String,
    /// Its type (`general-purpose`, `Explore`, a Codex role).
    pub agent_type: Option<String>,
    pub model: Option<String>,
    pub status: Status,
    /// Launched in the background, its agent going on meanwhile.
    pub background: bool,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub duration_ms: Option<u64>,
    pub tokens: Option<u64>,
    pub tool_uses: Option<u64>,
    /// Its last messages and tool calls, oldest first.
    pub last: Vec<Step>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSubagents {
    /// The agent whose conversation this is; none when the folder has no transcript.
    pub agent: Option<AgentKind>,
    pub conversation: Option<String>,
    pub subagents: Vec<Subagent>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubagentCount {
    pub folder: String,
    pub total: usize,
    pub running: usize,
}

// Reading ----------------------------------------------------------------------------------------------------------

/// A line of text, cut to `limit` characters on one line.
fn clip(text: &str, limit: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let mut cut: String = text.chars().take(limit.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// What a tool call is about, in a few words: its description, command, file, pattern or address.
fn tool_summary(input: &Value) -> String {
    const KEYS: [&str; 12] = [
        "description",
        "command",
        "cmd",
        "file_path",
        "path",
        "pattern",
        "query",
        "url",
        "skill",
        "subject",
        "prompt",
        "input",
    ];
    for key in KEYS {
        match input.get(key) {
            Some(Value::String(text)) if !text.trim().is_empty() => {
                return text.lines().next().unwrap_or_default().to_owned();
            }
            Some(Value::Array(parts)) if !parts.is_empty() => {
                return parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ");
            }
            _ => {}
        }
    }
    String::new()
}

/// What one subagent's transcript says: its last steps and its counters.
#[derive(Debug, Clone)]
struct Track {
    steps: VecDeque<Step>,
    cap: usize,
    text_limit: usize,
    first_at: Option<String>,
    last_at: Option<String>,
    tokens: Option<u64>,
    tool_uses: u64,
    /// How it ended, when its transcript says (Codex).
    ended: Option<Status>,
    ended_at: Option<String>,
}

impl Track {
    fn new(cap: usize, text_limit: usize) -> Self {
        Self {
            steps: VecDeque::new(),
            cap,
            text_limit,
            first_at: None,
            last_at: None,
            tokens: None,
            tool_uses: 0,
            ended: None,
            ended_at: None,
        }
    }

    fn summary() -> Self {
        Self::new(SUMMARY_STEPS, SUMMARY_TEXT)
    }

    fn full() -> Self {
        Self::new(TRANSCRIPT_STEPS, TRANSCRIPT_TEXT)
    }

    fn saw(&mut self, at: Option<&str>) {
        if let Some(at) = at {
            if self.first_at.is_none() {
                self.first_at = Some(at.to_owned());
            }
            self.last_at = Some(at.to_owned());
        }
    }

    fn push(&mut self, kind: StepKind, text: &str, tool: Option<&str>, at: Option<&str>) {
        let text = clip(text, self.text_limit);
        if text.is_empty() && tool.is_none() {
            return;
        }
        if kind == StepKind::Tool {
            self.tool_uses += 1;
        }
        self.steps.push_back(Step {
            kind,
            text,
            tool: tool.map(str::to_owned),
            at: at.map(str::to_owned),
        });
        while self.steps.len() > self.cap {
            self.steps.pop_front();
        }
    }

    /// A Claude Code transcript line: what the user (the parent agent) asked, what it said, the tools it called, and
    /// how much of its context the last answer used.
    fn claude_line(&mut self, line: &Value) {
        let at = line.get("timestamp").and_then(Value::as_str);
        let content = line.pointer("/message/content");
        match line.get("type").and_then(Value::as_str) {
            Some("user") => {
                self.saw(at);
                let texts: Vec<&str> = match content {
                    Some(Value::String(text)) => vec![text.as_str()],
                    Some(Value::Array(blocks)) => blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .collect(),
                    _ => Vec::new(),
                };
                for text in texts {
                    // What Claude Code adds itself (reminders, notifications) starts with a tag.
                    if !text.trim_start().starts_with('<') {
                        self.push(StepKind::Prompt, text, None, at);
                    }
                }
            }
            Some("assistant") => {
                self.saw(at);
                for block in content.and_then(Value::as_array).into_iter().flatten() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            let text = block.get("text").and_then(Value::as_str).unwrap_or_default();
                            self.push(StepKind::Text, text, None, at);
                        }
                        Some("tool_use") => {
                            let name = block.get("name").and_then(Value::as_str).unwrap_or("Tool");
                            let summary = block.get("input").map(tool_summary).unwrap_or_default();
                            self.push(StepKind::Tool, &summary, Some(name), at);
                        }
                        _ => {}
                    }
                }
                if let Some(usage) = line.pointer("/message/usage") {
                    let n = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
                    let used = n("input_tokens")
                        + n("cache_creation_input_tokens")
                        + n("cache_read_input_tokens")
                        + n("output_tokens");
                    if used > 0 {
                        self.tokens = Some(used);
                    }
                }
            }
            _ => {}
        }
    }

    /// A Codex rollout line: messages, function and custom tool calls, its tokens, and the end of its task.
    fn codex_line(&mut self, line: &Value) {
        let at = line.get("timestamp").and_then(Value::as_str);
        let Some(payload) = line.get("payload") else { return };
        let kind = payload.get("type").and_then(Value::as_str);
        match (line.get("type").and_then(Value::as_str), kind) {
            (Some("response_item"), Some("message")) => {
                self.saw(at);
                let role = payload.get("role").and_then(Value::as_str);
                for block in payload.get("content").and_then(Value::as_array).into_iter().flatten() {
                    let Some(text) = block.get("text").and_then(Value::as_str) else {
                        continue;
                    };
                    match role {
                        Some("assistant") => self.push(StepKind::Text, text, None, at),
                        Some("user") if !text.trim_start().starts_with('<') => {
                            self.push(StepKind::Prompt, text, None, at);
                        }
                        _ => {}
                    }
                }
            }
            (Some("response_item"), Some("function_call")) => {
                self.saw(at);
                let name = payload.get("name").and_then(Value::as_str).unwrap_or("tool");
                let args = payload
                    .get("arguments")
                    .and_then(Value::as_str)
                    .and_then(|a| serde_json::from_str::<Value>(a).ok())
                    .map(|a| tool_summary(&a))
                    .unwrap_or_default();
                self.push(StepKind::Tool, &args, Some(name), at);
            }
            (Some("response_item"), Some("custom_tool_call")) => {
                self.saw(at);
                let name = payload.get("name").and_then(Value::as_str).unwrap_or("tool");
                let input = payload.get("input").and_then(Value::as_str).unwrap_or_default();
                self.push(StepKind::Tool, input.lines().next().unwrap_or_default(), Some(name), at);
            }
            (Some("event_msg"), Some("token_count")) => {
                if let Some(total) = payload
                    .pointer("/info/total_token_usage/total_tokens")
                    .and_then(Value::as_u64)
                {
                    self.tokens = Some(total);
                }
            }
            (Some("event_msg"), Some("task_complete")) => {
                self.saw(at);
                self.ended = Some(Status::Done);
                self.ended_at = at.map(str::to_owned);
            }
            (Some("event_msg"), Some("turn_aborted")) => {
                self.saw(at);
                self.ended = Some(Status::Failed);
                self.ended_at = at.map(str::to_owned);
            }
            _ => {}
        }
    }
}

/// How a launch ended, as the parent says.
#[derive(Debug, Clone, Default)]
struct Outcome {
    status: Option<Status>,
    duration_ms: Option<u64>,
    tokens: Option<u64>,
    tool_uses: Option<u64>,
    at: Option<String>,
}

/// An Agent (or Task) tool call of the parent.
#[derive(Debug, Clone)]
struct Launch {
    tool_use_id: String,
    description: String,
    agent_type: Option<String>,
    model: Option<String>,
    background: bool,
    at: Option<String>,
    agent_id: Option<String>,
    outcome: Outcome,
}

/// Old Claude Code: a subagent's lines inside the parent (`isSidechain`), by what ties them together.
#[derive(Debug, Clone)]
struct Side {
    key: String,
    track: Track,
}

/// What a Claude Code conversation says of its subagents.
#[derive(Debug, Clone)]
struct ClaudeParent {
    session_id: Option<String>,
    launches: Vec<Launch>,
    by_tool: HashMap<String, usize>,
    by_agent: HashMap<String, usize>,
    sides: Vec<Side>,
    side_keys: HashMap<String, usize>,
    /// A sidechain line's uuid → its side, to follow chains without an agent id.
    uuid_side: HashMap<String, usize>,
    chains: usize,
    step_cap: usize,
    text_limit: usize,
}

/// The fields of a `<task-notification>`.
#[derive(Debug, Default, PartialEq)]
struct Notification {
    task_id: Option<String>,
    tool_use_id: Option<String>,
    status: Option<String>,
    tokens: Option<u64>,
    tool_uses: Option<u64>,
    duration_ms: Option<u64>,
}

fn tag<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = text.find(&open)? + open.len();
    let end = text[start..].find(&close)? + start;
    Some(text[start..end].trim())
}

fn notification(text: &str) -> Option<Notification> {
    let body = tag(text, "task-notification")?;
    let number = |name: &str| tag(body, name).and_then(|n| n.parse::<u64>().ok());
    Some(Notification {
        task_id: tag(body, "task-id").map(str::to_owned),
        tool_use_id: tag(body, "tool-use-id").map(str::to_owned),
        status: tag(body, "status").map(str::to_owned),
        tokens: number("subagent_tokens").or_else(|| number("total_tokens")),
        tool_uses: number("tool_uses"),
        duration_ms: number("duration_ms"),
    })
}

fn status_word(word: &str) -> Option<Status> {
    match word {
        "completed" => Some(Status::Done),
        "failed" | "error" => Some(Status::Failed),
        "killed" | "stopped" | "cancelled" => Some(Status::Stopped),
        _ => None,
    }
}

impl ClaudeParent {
    fn new(step_cap: usize, text_limit: usize) -> Self {
        Self {
            session_id: None,
            launches: Vec::new(),
            by_tool: HashMap::new(),
            by_agent: HashMap::new(),
            sides: Vec::new(),
            side_keys: HashMap::new(),
            uuid_side: HashMap::new(),
            chains: 0,
            step_cap,
            text_limit,
        }
    }

    fn line(&mut self, line: &Value) {
        if self.session_id.is_none() {
            self.session_id = line.get("sessionId").and_then(Value::as_str).map(str::to_owned);
        }
        if line.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            self.side_line(line);
            return;
        }
        let kind = line.get("type").and_then(Value::as_str);
        if kind == Some("queue-operation") {
            if let Some(text) = line.get("content").and_then(Value::as_str) {
                self.notified(text, line.get("timestamp").and_then(Value::as_str));
            }
            return;
        }
        let content = line.pointer("/message/content");
        match kind {
            Some("assistant") => {
                for block in content.and_then(Value::as_array).into_iter().flatten() {
                    let name = block.get("name").and_then(Value::as_str);
                    if block.get("type").and_then(Value::as_str) != Some("tool_use")
                        || !matches!(name, Some("Agent" | "Task"))
                    {
                        continue;
                    }
                    let Some(id) = block.get("id").and_then(Value::as_str) else {
                        continue;
                    };
                    let input = block.get("input").cloned().unwrap_or(Value::Null);
                    let text = |key: &str| input.get(key).and_then(Value::as_str).map(str::to_owned);
                    self.by_tool.insert(id.to_owned(), self.launches.len());
                    self.launches.push(Launch {
                        tool_use_id: id.to_owned(),
                        description: text("description").unwrap_or_default(),
                        agent_type: text("subagent_type"),
                        model: text("model"),
                        background: input.get("run_in_background").and_then(Value::as_bool) == Some(true),
                        at: line.get("timestamp").and_then(Value::as_str).map(str::to_owned),
                        agent_id: None,
                        outcome: Outcome::default(),
                    });
                }
            }
            Some("user") => {
                let at = line.get("timestamp").and_then(Value::as_str);
                if let Some(Value::String(text)) = content {
                    self.notified(text, at);
                }
                for block in content.and_then(Value::as_array).into_iter().flatten() {
                    match block.get("type").and_then(Value::as_str) {
                        Some("tool_result") => {
                            let Some(&index) = block
                                .get("tool_use_id")
                                .and_then(Value::as_str)
                                .and_then(|id| self.by_tool.get(id))
                            else {
                                continue;
                            };
                            let error = block.get("is_error").and_then(Value::as_bool) == Some(true);
                            self.result(index, line.get("toolUseResult"), error, at);
                        }
                        Some("text") => {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                self.notified(text, at);
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    /// The Agent tool's result: the subagent's id, and its totals when it ran in the foreground.
    fn result(&mut self, index: usize, result: Option<&Value>, error: bool, at: Option<&str>) {
        let agent_id = result
            .and_then(|r| r.get("agentId"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        if let Some(agent_id) = &agent_id {
            self.by_agent.insert(agent_id.clone(), index);
        }
        let Some(launch) = self.launches.get_mut(index) else {
            return;
        };
        if agent_id.is_some() {
            launch.agent_id = agent_id;
        }
        let number = |key: &str| result.and_then(|r| r.get(key)).and_then(Value::as_u64);
        let status = result.and_then(|r| r.get("status")).and_then(Value::as_str);
        if error {
            launch.outcome.status = Some(Status::Failed);
            launch.outcome.at = at.map(str::to_owned);
        } else if status == Some("completed") || (status.is_none() && number("totalDurationMs").is_some()) {
            launch.outcome = Outcome {
                status: Some(Status::Done),
                duration_ms: number("totalDurationMs"),
                tokens: number("totalTokens"),
                tool_uses: number("totalToolUseCount"),
                at: at.map(str::to_owned),
            };
        } else if let Some(ended) = status.and_then(status_word) {
            launch.outcome.status = Some(ended);
            launch.outcome.at = at.map(str::to_owned);
        }
    }

    /// A background subagent's end, as Claude Code tells its parent.
    fn notified(&mut self, text: &str, at: Option<&str>) {
        let Some(note) = notification(text) else { return };
        let index = note
            .tool_use_id
            .as_deref()
            .and_then(|id| self.by_tool.get(id))
            .or_else(|| note.task_id.as_deref().and_then(|id| self.by_agent.get(id)))
            .copied();
        let Some(index) = index else { return };
        if let Some(task) = &note.task_id
            && self.launches[index].agent_id.is_none()
        {
            self.by_agent.insert(task.clone(), index);
            self.launches[index].agent_id = Some(task.clone());
        }
        let launch = &mut self.launches[index];
        launch.outcome = Outcome {
            status: note.status.as_deref().and_then(status_word),
            duration_ms: note.duration_ms,
            tokens: note.tokens,
            tool_uses: note.tool_uses,
            at: at.map(str::to_owned),
        };
    }

    /// An old-style subagent line, inside the parent.
    fn side_line(&mut self, line: &Value) {
        let text = |key: &str| line.get(key).and_then(Value::as_str);
        let parent = text("parentUuid").and_then(|p| self.uuid_side.get(p)).copied();
        let key = text("agentId")
            .or_else(|| text("parentToolUseID"))
            .or_else(|| text("parent_tool_use_id"))
            .map(str::to_owned);
        let index = match (key, parent) {
            (Some(key), _) => match self.side_keys.get(&key) {
                Some(&index) => index,
                None => self.new_side(key),
            },
            (None, Some(index)) => index,
            (None, None) => {
                self.chains += 1;
                let key = format!("chain-{}", self.chains);
                self.new_side(key)
            }
        };
        if let Some(uuid) = text("uuid") {
            self.uuid_side.insert(uuid.to_owned(), index);
        }
        self.sides[index].track.claude_line(line);
    }

    fn new_side(&mut self, key: String) -> usize {
        let index = self.sides.len();
        self.side_keys.insert(key.clone(), index);
        self.sides.push(Side {
            key,
            track: Track::new(self.step_cap, self.text_limit),
        });
        index
    }
}

/// The complete lines appended to `path` since `offset`, and the offset after them; `None` when it cannot be read.
/// A file that shrank is read again from its start (`true`).
fn read_new(path: &Path, offset: u64) -> Option<(String, u64, bool)> {
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let (start, reset) = if len < offset { (0, true) } else { (offset, false) };
    if len == start {
        return Some((String::new(), start, reset));
    }
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::with_capacity(usize::try_from(len - start).unwrap_or(0));
    file.read_to_end(&mut bytes).ok()?;
    let Some(end) = bytes.iter().rposition(|&b| b == b'\n') else {
        return Some((String::new(), start, reset));
    };
    bytes.truncate(end + 1);
    let next = start + bytes.len() as u64;
    Some((String::from_utf8_lossy(&bytes).into_owned(), next, reset))
}

fn lines(text: &str) -> impl Iterator<Item = Value> + '_ {
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
}

/// A file read so far, and what it said.
struct Scanned<T> {
    offset: u64,
    state: T,
}

/// Files read incrementally, by path.
struct Cache<T> {
    files: HashMap<PathBuf, Scanned<T>>,
}

impl<T: Clone> Cache<T> {
    fn new() -> Self {
        Self { files: HashMap::new() }
    }

    /// What `path` says now: the cached state, brought up to date with the lines appended since.
    fn read(&mut self, path: &Path, fresh: impl Fn() -> T, feed: impl Fn(&mut T, &Value)) -> Option<T> {
        let entry = self.files.entry(path.to_owned()).or_insert_with(|| Scanned {
            offset: 0,
            state: fresh(),
        });
        let (text, next, reset) = read_new(path, entry.offset)?;
        if reset {
            entry.state = fresh();
        }
        for line in lines(&text) {
            feed(&mut entry.state, &line);
        }
        entry.offset = next;
        Some(entry.state.clone())
    }
}

static PARENTS: Mutex<Option<Cache<ClaudeParent>>> = Mutex::new(None);
static TRACKS: Mutex<Option<Cache<Track>>> = Mutex::new(None);

fn cached_parent(path: &Path) -> Option<ClaudeParent> {
    let mut cache = PARENTS.lock().unwrap_or_else(|e| e.into_inner());
    cache.get_or_insert_with(Cache::new).read(
        path,
        || ClaudeParent::new(SUMMARY_STEPS, SUMMARY_TEXT),
        ClaudeParent::line,
    )
}

fn cached_track(path: &Path, codex: bool) -> Option<Track> {
    let mut cache = TRACKS.lock().unwrap_or_else(|e| e.into_inner());
    let feed = if codex { Track::codex_line } else { Track::claude_line };
    cache.get_or_insert_with(Cache::new).read(path, Track::summary, feed)
}

/// Reads a whole file at once, uncached: for a transcript shown in full.
fn read_all<T>(path: &Path, mut state: T, feed: impl Fn(&mut T, &Value)) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    for line in lines(&text) {
        feed(&mut state, &line);
    }
    Some(state)
}

fn modified(path: &Path) -> Option<SystemTime> {
    path.metadata().ok()?.modified().ok()
}

fn recent(at: Option<SystemTime>, now: SystemTime) -> bool {
    at.and_then(|at| now.duration_since(at).ok())
        .is_some_and(|age| age < STALE)
}

/// A subagent's `agent-<id>.meta.json`.
#[derive(Debug, Default, Clone)]
struct Meta {
    agent_type: Option<String>,
    description: Option<String>,
    tool_use_id: Option<String>,
    model: Option<String>,
    finished: Option<bool>,
}

fn read_meta(path: &Path) -> Meta {
    let Some(value) = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
    else {
        return Meta::default();
    };
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    Meta {
        agent_type: text("agentType"),
        description: text("description"),
        tool_use_id: text("toolUseId"),
        model: text("model"),
        finished: value.get("finished").and_then(Value::as_bool),
    }
}

/// A subagent's own transcript, beside its parent's (`<session>/subagents/agent-<id>.jsonl`).
struct Child {
    id: String,
    meta: Meta,
    track: Track,
    modified: Option<SystemTime>,
}

/// The subagents' transcripts of a Claude Code conversation, read with `track`.
fn claude_children(parent: &Path, track: impl Fn(&Path) -> Option<Track>) -> Vec<Child> {
    let dir = parent.with_extension("").join("subagents");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut children: Vec<Child> = entries
        .flatten()
        .map(|e| e.path())
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?;
            let id = name.strip_prefix("agent-")?.strip_suffix(".jsonl")?.to_owned();
            let meta = read_meta(&dir.join(format!("agent-{id}.meta.json")));
            Some(Child {
                track: track(&path)?,
                modified: modified(&path),
                id,
                meta,
            })
        })
        .collect();
    children.sort_by(|a, b| a.track.first_at.cmp(&b.track.first_at));
    children
}

/// How a subagent stands: as its parent says, else as its own files say, else running while it still writes.
fn standing(outcome: Option<Status>, ended: Option<Status>, finished: Option<bool>, active: bool) -> Status {
    if let Some(status) = outcome.or(ended) {
        return status;
    }
    if finished == Some(true) {
        return Status::Done;
    }
    if active { Status::Running } else { Status::Stopped }
}

fn steps(track: &Track) -> Vec<Step> {
    track.steps.iter().cloned().collect()
}

/// A Claude Code conversation's subagents: its launches, each with its transcript (its own file, or its lines in the
/// parent), then transcripts no launch accounts for (a subagent's own subagents).
fn claude_subagents(
    parent: &ClaudeParent,
    children: Vec<Child>,
    parent_modified: Option<SystemTime>,
    now: SystemTime,
) -> Vec<Subagent> {
    let mut children: Vec<Option<Child>> = children.into_iter().map(Some).collect();
    let mut sides: Vec<Option<&Side>> = parent.sides.iter().map(Some).collect();
    let parent_active = recent(parent_modified, now);
    let mut out = Vec::new();
    // Launches without a transcript of their own, for the old sidechains that only follow each other.
    let mut bare = Vec::new();
    for (index, launch) in parent.launches.iter().enumerate() {
        let child = children
            .iter_mut()
            .find(|c| {
                c.as_ref().is_some_and(|c| {
                    launch.agent_id.as_deref() == Some(c.id.as_str())
                        || c.meta.tool_use_id.as_deref() == Some(launch.tool_use_id.as_str())
                })
            })
            .and_then(Option::take);
        let side = if child.is_none() {
            sides
                .iter_mut()
                .find(|s| {
                    s.is_some_and(|s| s.key == launch.tool_use_id || launch.agent_id.as_deref() == Some(s.key.as_str()))
                })
                .and_then(Option::take)
        } else {
            None
        };
        if child.is_none() && side.is_none() {
            bare.push(index);
        }
        out.push((index, child, side));
    }
    // Old chains, in order, to the launches left.
    let mut chains = sides
        .iter_mut()
        .filter(|s| s.is_some_and(|s| s.key.starts_with("chain-")))
        .filter_map(Option::take);
    for index in bare {
        if let Some(chain) = chains.next()
            && let Some(slot) = out.iter_mut().find(|(i, _, _)| *i == index)
        {
            slot.2 = Some(chain);
        }
    }
    let mut subagents: Vec<Subagent> = out
        .into_iter()
        .map(|(index, child, side)| {
            let launch = &parent.launches[index];
            let (track, meta, active) = match (&child, side) {
                (Some(c), _) => (Some(&c.track), Some(&c.meta), recent(c.modified, now)),
                (None, Some(s)) => (Some(&s.track), None, parent_active),
                (None, None) => (None, None, parent_active),
            };
            let status = standing(launch.outcome.status, None, meta.and_then(|m| m.finished), active);
            let ended_at = match status {
                Status::Running => None,
                _ => launch
                    .outcome
                    .at
                    .clone()
                    .or_else(|| track.and_then(|t| t.last_at.clone())),
            };
            Subagent {
                id: launch.agent_id.clone().unwrap_or_else(|| launch.tool_use_id.clone()),
                description: Some(launch.description.clone())
                    .filter(|d| !d.is_empty())
                    .or_else(|| meta.and_then(|m| m.description.clone()))
                    .unwrap_or_else(|| "Subagent".into()),
                agent_type: launch
                    .agent_type
                    .clone()
                    .or_else(|| meta.and_then(|m| m.agent_type.clone())),
                model: meta.and_then(|m| m.model.clone()).or_else(|| launch.model.clone()),
                status,
                background: launch.background,
                started_at: launch.at.clone().or_else(|| track.and_then(|t| t.first_at.clone())),
                ended_at,
                duration_ms: launch.outcome.duration_ms,
                tokens: launch.outcome.tokens.or_else(|| track.and_then(|t| t.tokens)),
                tool_uses: launch.outcome.tool_uses.or_else(|| track.map(|t| t.tool_uses)),
                last: track.map(steps).unwrap_or_default(),
            }
        })
        .collect();
    // Transcripts no launch of this conversation accounts for.
    for child in children.into_iter().flatten() {
        let status = standing(None, None, child.meta.finished, recent(child.modified, now));
        subagents.push(Subagent {
            description: child.meta.description.clone().unwrap_or_else(|| "Subagent".into()),
            agent_type: child.meta.agent_type.clone(),
            model: child.meta.model.clone(),
            status,
            background: false,
            started_at: child.track.first_at.clone(),
            ended_at: (status != Status::Running)
                .then(|| child.track.last_at.clone())
                .flatten(),
            duration_ms: None,
            tokens: child.track.tokens,
            tool_uses: Some(child.track.tool_uses),
            last: steps(&child.track),
            id: child.id,
        });
    }
    for side in sides.into_iter().flatten() {
        let status = standing(None, None, None, parent_active);
        subagents.push(Subagent {
            id: side.key.clone(),
            description: "Subagent".into(),
            agent_type: None,
            model: None,
            status,
            background: false,
            started_at: side.track.first_at.clone(),
            ended_at: (status != Status::Running)
                .then(|| side.track.last_at.clone())
                .flatten(),
            duration_ms: None,
            tokens: side.track.tokens,
            tool_uses: Some(side.track.tool_uses),
            last: steps(&side.track),
        });
    }
    subagents
}

// Codex --------------------------------------------------------------------------------------------------------------

/// A Codex rollout's first line: which thread it is, where, and whose subagent.
#[derive(Debug, Clone)]
struct Head {
    id: String,
    cwd: String,
    parent: Option<String>,
    nickname: Option<String>,
    agent_path: Option<String>,
    role: Option<String>,
    started: Option<String>,
}

fn parse_head(line: &str) -> Option<Head> {
    let value: Value = serde_json::from_str(line).ok()?;
    if value.get("type").and_then(Value::as_str) != Some("session_meta") {
        return None;
    }
    let payload = value.get("payload")?;
    let text = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_owned);
    let spawn = payload.pointer("/source/subagent/thread_spawn");
    Some(Head {
        id: text(payload.get("id"))?,
        cwd: text(payload.get("cwd")).unwrap_or_default(),
        parent: text(spawn.and_then(|s| s.get("parent_thread_id"))),
        nickname: text(spawn.and_then(|s| s.get("agent_nickname"))).or_else(|| text(payload.get("agent_nickname"))),
        agent_path: text(spawn.and_then(|s| s.get("agent_path"))).or_else(|| text(payload.get("agent_path"))),
        role: text(spawn.and_then(|s| s.get("agent_role"))),
        started: text(payload.get("timestamp")),
    })
}

static HEADS: Mutex<Option<HashMap<PathBuf, Option<Head>>>> = Mutex::new(None);

/// A rollout's first line, read once.
fn head(path: &Path) -> Option<Head> {
    let mut heads = HEADS.lock().unwrap_or_else(|e| e.into_inner());
    let heads = heads.get_or_insert_with(HashMap::new);
    if let Some(head) = heads.get(path) {
        return head.clone();
    }
    let file = std::fs::File::open(path).ok()?;
    let mut first = String::new();
    std::io::BufRead::read_line(&mut std::io::BufReader::new(file), &mut first).ok()?;
    // A rollout being written may not have its first line yet: asked again next time.
    if !first.ends_with('\n') {
        return None;
    }
    let parsed = parse_head(&first);
    heads.insert(path.to_owned(), parsed.clone());
    parsed
}

/// The Codex rollouts of the last days, with their first lines.
fn codex_rollouts(homes: &[PathBuf], now: SystemTime) -> Vec<(PathBuf, Head, Option<SystemTime>)> {
    let mut files = Vec::new();
    for home in homes {
        crate::sessions::collect_jsonl(&home.join("sessions"), 0, &mut files);
    }
    let oldest = now - Duration::from_secs(CODEX_DAYS * 24 * 3600);
    files
        .into_iter()
        .filter_map(|path| {
            let at = modified(&path);
            if at.is_some_and(|at| at < oldest) {
                return None;
            }
            Some((path.clone(), head(&path)?, at))
        })
        .collect()
}

fn codex_subagent(head: &Head, track: &Track, at: Option<SystemTime>, now: SystemTime) -> Subagent {
    let status = standing(None, track.ended, None, recent(at, now));
    let description = match (&head.nickname, &head.agent_path) {
        (Some(name), Some(path)) => format!("{name} ({path})"),
        (Some(name), None) => name.clone(),
        (None, Some(path)) => path.clone(),
        (None, None) => "Subagent".into(),
    };
    Subagent {
        id: head.id.clone(),
        description,
        agent_type: head.role.clone(),
        model: None,
        status,
        background: true,
        started_at: head.started.clone().or_else(|| track.first_at.clone()),
        ended_at: match status {
            Status::Running => None,
            _ => track.ended_at.clone().or_else(|| track.last_at.clone()),
        },
        duration_ms: None,
        tokens: track.tokens,
        tool_uses: Some(track.tool_uses),
        last: steps(track),
    }
}

/// The newest Codex conversation of `folder` (not a subagent's), and its subagents.
fn codex_session(
    rollouts: &[(PathBuf, Head, Option<SystemTime>)],
    folder: &str,
    now: SystemTime,
) -> Option<(Head, Option<SystemTime>, Vec<Subagent>)> {
    let (_, parent, at) = rollouts
        .iter()
        .filter(|(_, h, _)| h.parent.is_none() && h.cwd == folder)
        .max_by_key(|(_, _, at)| *at)?;
    let mut subagents: Vec<Subagent> = rollouts
        .iter()
        .filter(|(_, h, _)| h.parent.as_deref() == Some(parent.id.as_str()))
        .filter_map(|(path, h, at)| Some(codex_subagent(h, &cached_track(path, true)?, *at, now)))
        .collect();
    subagents.sort_by(|a, b| a.started_at.cmp(&b.started_at));
    Some((parent.clone(), *at, subagents))
}

// Commands -----------------------------------------------------------------------------------------------------------

/// Where the agents keep their transcripts, for every account.
#[derive(Clone)]
struct Homes {
    claude: Vec<PathBuf>,
    codex: Vec<PathBuf>,
}

fn homes(store: &Store) -> Homes {
    let added = store.read(|d| d.settings.agent_accounts.clone());
    Homes {
        claude: crate::agents::claude_config_dirs(store),
        codex: crate::agents::usage_sources(&added)
            .into_iter()
            .filter(|(_, kind, _)| *kind == AgentKind::Codex)
            .map(|(_, _, home)| home)
            .collect(),
    }
}

/// The subagents of the newest conversation in `folder`, Claude Code's or Codex's, whichever was written last.
fn subagents_of(homes: &Homes, folder: &str, rollouts: &[(PathBuf, Head, Option<SystemTime>)]) -> SessionSubagents {
    let now = SystemTime::now();
    let claude = crate::limits::claude_transcript(&homes.claude, folder).map(|path| {
        let at = modified(&path);
        (path, at)
    });
    let codex = codex_session(rollouts, folder, now);
    let claude_newer = match (&claude, &codex) {
        (Some((_, a)), Some((_, b, _))) => a >= b,
        (Some(_), None) => true,
        _ => false,
    };
    if claude_newer && let Some((path, at)) = claude {
        let Some(parent) = cached_parent(&path) else {
            return SessionSubagents::default();
        };
        let children = claude_children(&path, |p| cached_track(p, false));
        return SessionSubagents {
            agent: Some(AgentKind::Claude),
            conversation: parent.session_id.clone(),
            subagents: claude_subagents(&parent, children, at, now),
        };
    }
    match codex {
        Some((head, _, subagents)) => SessionSubagents {
            agent: Some(AgentKind::Codex),
            conversation: Some(head.id),
            subagents,
        },
        None => SessionSubagents::default(),
    }
}

/// The subagents the agent of a session (or of the project's folder) launched, newest conversation there.
#[tauri::command]
pub async fn session_subagents(store: State<'_, Store>, folder: String) -> Result<SessionSubagents> {
    let homes = homes(&store);
    crate::github::blocking(move || {
        let rollouts = codex_rollouts(&homes.codex, SystemTime::now());
        Ok(subagents_of(&homes, &folder, &rollouts))
    })
    .await
}

/// How many subagents each folder's conversation launched, and how many still run: for the sidebar.
#[tauri::command]
pub async fn subagent_counts(store: State<'_, Store>, folders: Vec<String>) -> Result<Vec<SubagentCount>> {
    let homes = homes(&store);
    crate::github::blocking(move || {
        let rollouts = codex_rollouts(&homes.codex, SystemTime::now());
        Ok(folders
            .into_iter()
            .take(200)
            .map(|folder| {
                let found = subagents_of(&homes, &folder, &rollouts);
                SubagentCount {
                    total: found.subagents.len(),
                    running: found.subagents.iter().filter(|s| s.status == Status::Running).count(),
                    folder,
                }
            })
            .collect())
    })
    .await
}

fn valid_id(id: &str) -> bool {
    (1..=120).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A subagent's whole transcript, read-only: what it was asked, said and did, oldest first.
#[tauri::command]
pub async fn subagent_transcript(store: State<'_, Store>, folder: String, id: String) -> Result<Vec<Step>> {
    if !valid_id(&id) {
        return Err("That is not a subagent.".into());
    }
    let homes = homes(&store);
    crate::github::blocking(move || {
        let now = SystemTime::now();
        let rollouts = codex_rollouts(&homes.codex, now);
        if let Some((path, _, _)) = rollouts.iter().find(|(_, h, _)| h.id == id && h.parent.is_some()) {
            let track = read_all(path, Track::full(), Track::codex_line).ok_or("Could not read its transcript.")?;
            return Ok(steps(&track));
        }
        let path = crate::limits::claude_transcript(&homes.claude, &folder).ok_or("This session has no transcript.")?;
        let parent = read_all(
            &path,
            ClaudeParent::new(TRANSCRIPT_STEPS, TRANSCRIPT_TEXT),
            ClaudeParent::line,
        )
        .ok_or("Could not read the session's transcript.")?;
        let children = claude_children(&path, |p| read_all(p, Track::full(), Track::claude_line));
        claude_subagents(&parent, children, modified(&path), now)
            .into_iter()
            .find(|s| s.id == id)
            .map(|s| s.last)
            .ok_or_else(|| "This subagent is not in the session's transcript.".into())
    })
    .await
}

// Watching -----------------------------------------------------------------------------------------------------------

/// The agents' folders watched, and the session folders someone shows the subagents of (with how many show them).
#[derive(Default)]
pub struct Watches {
    roots: Mutex<HashMap<PathBuf, RecommendedWatcher>>,
    folders: Arc<Mutex<HashMap<String, usize>>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    folder: String,
}

/// The session folders a changed transcript belongs to, among `folders`.
fn folders_for(root: &Path, codex: bool, path: &Path, folders: &HashSet<String>) -> Vec<String> {
    if codex {
        if path.extension().is_none_or(|e| e != "jsonl") {
            return Vec::new();
        }
        return head(path)
            .map(|h| h.cwd)
            .filter(|cwd| folders.contains(cwd))
            .into_iter()
            .collect();
    }
    let Some(name) = path
        .strip_prefix(root)
        .ok()
        .and_then(|r| r.components().next())
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
    else {
        return Vec::new();
    };
    folders
        .iter()
        .filter(|f| crate::limits::encode_path(f) == name)
        .cloned()
        .collect()
}

fn watch_root(
    app: &AppHandle,
    root: &Path,
    codex: bool,
    folders: Arc<Mutex<HashMap<String, usize>>>,
) -> Option<RecommendedWatcher> {
    let (send, receive) = std::sync::mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(send).ok()?;
    watcher.watch(root, RecursiveMode::Recursive).ok()?;
    let app = app.clone();
    let root = root.to_owned();
    std::thread::spawn(move || {
        while let Ok(first) = receive.recv() {
            let mut paths = HashSet::new();
            let mut take = |event: notify::Result<notify::Event>| {
                if let Ok(event) = event
                    && !matches!(event.kind, notify::EventKind::Access(_))
                {
                    paths.extend(event.paths);
                }
            };
            take(first);
            while let Ok(more) = receive.recv_timeout(Duration::from_millis(300)) {
                take(more);
            }
            let wanted: HashSet<String> = folders
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .keys()
                .cloned()
                .collect();
            if wanted.is_empty() {
                continue;
            }
            let changed: HashSet<String> = paths
                .iter()
                .flat_map(|p| folders_for(&root, codex, p, &wanted))
                .collect();
            for folder in changed {
                let _ = app.emit("subagents-changed", Changed { folder });
            }
        }
    });
    Some(watcher)
}

/// Says when the subagents of `folder` change (`subagents-changed`), until as many `unwatch_subagents`.
#[tauri::command]
pub fn watch_subagents(app: AppHandle, store: State<'_, Store>, watches: State<'_, Watches>, folder: String) {
    *watches
        .folders
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(folder)
        .or_default() += 1;
    let homes = homes(&store);
    let roots = homes
        .claude
        .iter()
        .map(|dir| (dir.join("projects"), false))
        .chain(homes.codex.iter().map(|dir| (dir.join("sessions"), true)));
    let mut watched = watches.roots.lock().unwrap_or_else(|e| e.into_inner());
    for (root, codex) in roots {
        if watched.contains_key(&root) || !root.is_dir() {
            continue;
        }
        if let Some(watcher) = watch_root(&app, &root, codex, watches.folders.clone()) {
            watched.insert(root, watcher);
        }
    }
}

#[tauri::command]
pub fn unwatch_subagents(watches: State<'_, Watches>, folder: String) {
    let mut folders = watches.folders.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(count) = folders.get_mut(&folder) {
        *count = count.saturating_sub(1);
        if *count == 0 {
            folders.remove(&folder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-subagents-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_lines(path: &Path, lines: &[Value]) {
        let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
        std::fs::write(path, text).unwrap();
    }

    fn launch(id: &str, description: &str, kind: &str, background: bool, at: &str) -> Value {
        serde_json::json!({
            "type": "assistant", "sessionId": "s-1", "timestamp": at, "isSidechain": false,
            "message": {"role": "assistant", "content": [{
                "type": "tool_use", "id": id, "name": "Agent",
                "input": {"description": description, "subagent_type": kind, "prompt": "Do it", "run_in_background": background}
            }]}
        })
    }

    fn result(tool: &str, result: &Value, at: &str) -> Value {
        serde_json::json!({
            "type": "user", "timestamp": at,
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tool, "content": "ok"}]},
            "toolUseResult": result
        })
    }

    /// Claude Code 2.x: a transcript per subagent beside the parent's, and the parent's results and notifications.
    #[test]
    fn reads_subagents_in_their_own_files() {
        let dir = temp("claude");
        let parent = dir.join("s-1.jsonl");
        write_lines(
            &parent,
            &[
                serde_json::json!({"type": "user", "sessionId": "s-1", "timestamp": "2026-12-13T10:00:00Z",
                    "message": {"role": "user", "content": "Pay with Stripe"}}),
                launch("toolu_a", "Read the checkout", "Explore", false, "2026-12-13T10:00:01Z"),
                launch(
                    "toolu_b",
                    "Run the e2e suite",
                    "general-purpose",
                    true,
                    "2026-12-13T10:00:02Z",
                ),
                launch(
                    "toolu_c",
                    "Draft the copy",
                    "general-purpose",
                    true,
                    "2026-12-13T10:00:03Z",
                ),
                result(
                    "toolu_b",
                    &serde_json::json!({"status": "async_launched", "agentId": "bbb", "isAsync": true}),
                    "2026-12-13T10:00:04Z",
                ),
                result(
                    "toolu_c",
                    &serde_json::json!({"status": "async_launched", "agentId": "ccc", "isAsync": true}),
                    "2026-12-13T10:00:04Z",
                ),
                result(
                    "toolu_a",
                    &serde_json::json!({"status": "completed", "agentId": "aaa", "totalDurationMs": 41000,
                    "totalTokens": 18200, "totalToolUseCount": 9}),
                    "2026-12-13T10:00:42Z",
                ),
                serde_json::json!({"type": "queue-operation", "operation": "enqueue", "timestamp": "2026-12-13T10:03:00Z",
                    "content": "<task-notification>\n<task-id>ccc</task-id>\n<tool-use-id>toolu_c</tool-use-id>\n<status>failed</status>\n<summary>x</summary>\n<usage><subagent_tokens>5100</subagent_tokens><tool_uses>3</tool_uses><duration_ms>176000</duration_ms></usage>\n</task-notification>"}),
            ],
        );
        let subs = dir.join("s-1").join("subagents");
        std::fs::create_dir_all(&subs).unwrap();
        for (id, tool, kind, description) in [
            ("aaa", "toolu_a", "Explore", "Read the checkout"),
            ("bbb", "toolu_b", "general-purpose", "Run the e2e suite"),
            ("ccc", "toolu_c", "general-purpose", "Draft the copy"),
        ] {
            std::fs::write(
                subs.join(format!("agent-{id}.meta.json")),
                serde_json::json!({"agentType": kind, "description": description, "toolUseId": tool,
                    "model": "claude-opus-5-5", "finished": id == "aaa"})
                .to_string(),
            )
            .unwrap();
            write_lines(
                &subs.join(format!("agent-{id}.jsonl")),
                &[
                    serde_json::json!({"type": "user", "isSidechain": true, "agentId": id, "timestamp": "2026-12-13T10:00:05Z",
                        "message": {"role": "user", "content": "Brief"}}),
                    serde_json::json!({"type": "assistant", "isSidechain": true, "agentId": id, "timestamp": "2026-12-13T10:00:06Z",
                        "message": {"role": "assistant", "usage": {"input_tokens": 10, "cache_read_input_tokens": 900, "output_tokens": 90},
                        "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "pnpm test:e2e\n--all", "description": "Run the suite"}}]}}),
                    serde_json::json!({"type": "assistant", "isSidechain": true, "agentId": id, "timestamp": "2026-12-13T10:00:07Z",
                        "message": {"role": "assistant", "content": [{"type": "text", "text": "2 of 9 specs fail on Safari."}]}}),
                ],
            );
        }
        let parsed = read_all(
            &parent,
            ClaudeParent::new(SUMMARY_STEPS, SUMMARY_TEXT),
            ClaudeParent::line,
        )
        .unwrap();
        assert_eq!(parsed.session_id.as_deref(), Some("s-1"));
        let children = claude_children(&parent, |p| read_all(p, Track::summary(), Track::claude_line));
        let now = SystemTime::now();
        let found = claude_subagents(&parsed, children, Some(now), now);
        assert_eq!(found.len(), 3);
        let a = &found[0];
        assert_eq!(
            (a.id.as_str(), a.status, a.description.as_str()),
            ("aaa", Status::Done, "Read the checkout")
        );
        assert_eq!(
            (a.tokens, a.tool_uses, a.duration_ms),
            (Some(18200), Some(9), Some(41000))
        );
        assert_eq!(a.agent_type.as_deref(), Some("Explore"));
        assert_eq!(a.model.as_deref(), Some("claude-opus-5-5"));
        let b = &found[1];
        assert_eq!((b.id.as_str(), b.status, b.background), ("bbb", Status::Running, true));
        // Running: its context so far, and its last steps.
        assert_eq!(b.tokens, Some(1000));
        assert_eq!(b.last.len(), 3);
        assert_eq!(b.last[0].kind, StepKind::Prompt);
        assert_eq!(b.last[1].tool.as_deref(), Some("Bash"));
        assert_eq!(b.last[1].text, "Run the suite");
        assert_eq!(b.last[2].text, "2 of 9 specs fail on Safari.");
        assert!(b.ended_at.is_none());
        let c = &found[2];
        assert_eq!(
            (c.status, c.tokens, c.tool_uses, c.duration_ms),
            (Status::Failed, Some(5100), Some(3), Some(176_000))
        );
        // Long silent and never ended: stopped.
        let later = now + Duration::from_secs(3600);
        let children = claude_children(&parent, |p| read_all(p, Track::summary(), Track::claude_line));
        let found = claude_subagents(&parsed, children, Some(now), later);
        assert_eq!(found[1].status, Status::Stopped);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Older Claude Code: the subagent's lines are in the parent, marked `isSidechain`.
    #[test]
    fn reads_subagents_inside_the_parent() {
        let dir = temp("sidechain");
        let parent = dir.join("s-2.jsonl");
        write_lines(
            &parent,
            &[
                launch(
                    "toolu_x",
                    "Find the flaky test",
                    "general-purpose",
                    false,
                    "2026-03-01T09:00:00Z",
                ),
                serde_json::json!({"type": "user", "isSidechain": true, "uuid": "u1", "parentUuid": null,
                    "timestamp": "2026-03-01T09:00:01Z", "message": {"role": "user", "content": "Find the flaky test"}}),
                serde_json::json!({"type": "assistant", "isSidechain": true, "uuid": "u2", "parentUuid": "u1",
                    "timestamp": "2026-03-01T09:00:02Z", "message": {"role": "assistant",
                    "content": [{"type": "tool_use", "id": "t9", "name": "Grep", "input": {"pattern": "retry\\("}}]}}),
                serde_json::json!({"type": "assistant", "isSidechain": true, "uuid": "u3", "parentUuid": "u2",
                    "timestamp": "2026-03-01T09:00:09Z", "message": {"role": "assistant",
                    "content": [{"type": "text", "text": "It is checkout.spec.ts: a race on the iframe."}]}}),
                result(
                    "toolu_x",
                    &serde_json::json!({"totalDurationMs": 9000, "totalTokens": 4400, "totalToolUseCount": 1,
                    "content": [{"type": "text", "text": "done"}]}),
                    "2026-03-01T09:00:10Z",
                ),
                launch("toolu_y", "Second look", "Explore", false, "2026-03-01T09:01:00Z"),
                serde_json::json!({"type": "user", "isSidechain": true, "parentToolUseID": "toolu_y", "uuid": "v1",
                    "timestamp": "2026-03-01T09:01:01Z", "message": {"role": "user", "content": "Look again"}}),
            ],
        );
        let parsed = read_all(
            &parent,
            ClaudeParent::new(SUMMARY_STEPS, SUMMARY_TEXT),
            ClaudeParent::line,
        )
        .unwrap();
        let now = SystemTime::now();
        let found = claude_subagents(&parsed, Vec::new(), Some(now - Duration::from_secs(3600 * 24)), now);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].status, Status::Done);
        assert_eq!(found[0].description, "Find the flaky test");
        assert_eq!((found[0].tokens, found[0].duration_ms), (Some(4400), Some(9000)));
        assert_eq!(found[0].last.len(), 3);
        assert_eq!(found[0].last[1].text, "retry\\(");
        assert_eq!(found[0].last[2].text, "It is checkout.spec.ts: a race on the iframe.");
        // Tied by the launch's id; never ended and the parent silent for a day.
        assert_eq!(found[1].status, Status::Stopped);
        assert_eq!(found[1].last[0].text, "Look again");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_codex_spawned_threads() {
        let dir = temp("codex");
        let day = dir.join("sessions/2026/12/13");
        std::fs::create_dir_all(&day).unwrap();
        let folder = "/Users/me/ava/sessions/halden-store/refunds";
        write_lines(
            &day.join("rollout-parent.jsonl"),
            &[
                serde_json::json!({"type": "session_meta", "payload": {"id": "p-1", "cwd": folder,
                "timestamp": "2026-12-13T08:00:00Z", "source": "cli"}}),
            ],
        );
        write_lines(
            &day.join("rollout-child.jsonl"),
            &[
                serde_json::json!({"type": "session_meta", "payload": {"id": "c-1", "cwd": folder, "timestamp": "2026-12-13T08:01:00Z",
                    "source": {"subagent": {"thread_spawn": {"parent_thread_id": "p-1", "depth": 1,
                    "agent_path": "/root/webhooks", "agent_nickname": "Zeno", "agent_role": null}}}}}),
                serde_json::json!({"type": "response_item", "timestamp": "2026-12-13T08:01:01Z", "payload": {"type": "message", "role": "user",
                    "content": [{"type": "input_text", "text": "Check the refund webhook"}]}}),
                serde_json::json!({"type": "response_item", "timestamp": "2026-12-13T08:01:02Z", "payload": {"type": "function_call",
                    "name": "shell", "arguments": "{\"command\":[\"pnpm\",\"test\",\"refunds\"]}"}}),
                serde_json::json!({"type": "event_msg", "timestamp": "2026-12-13T08:01:03Z", "payload": {"type": "token_count",
                    "info": {"total_token_usage": {"total_tokens": 7300}}}}),
                serde_json::json!({"type": "response_item", "timestamp": "2026-12-13T08:01:04Z", "payload": {"type": "message", "role": "assistant",
                    "content": [{"type": "output_text", "text": "The duplicate event is ignored now."}]}}),
                serde_json::json!({"type": "event_msg", "timestamp": "2026-12-13T08:01:05Z", "payload": {"type": "task_complete"}}),
            ],
        );
        let now = SystemTime::now();
        let rollouts = codex_rollouts(std::slice::from_ref(&dir), now);
        assert_eq!(rollouts.len(), 2);
        let (parent, _, found) = codex_session(&rollouts, folder, now).unwrap();
        assert_eq!(parent.id, "p-1");
        assert_eq!(found.len(), 1);
        let child = &found[0];
        assert_eq!((child.id.as_str(), child.status), ("c-1", Status::Done));
        assert_eq!(child.description, "Zeno (/root/webhooks)");
        assert_eq!((child.tokens, child.tool_uses), (Some(7300), Some(1)));
        assert_eq!(child.last[1].text, "pnpm test refunds");
        assert_eq!(child.ended_at.as_deref(), Some("2026-12-13T08:01:05Z"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_appended_lines_only() {
        let dir = temp("tail");
        let path = dir.join("t.jsonl");
        std::fs::write(&path, "{\"a\":1}\n{\"a\":2").unwrap();
        let (text, offset, reset) = read_new(&path, 0).unwrap();
        assert_eq!((text.as_str(), reset), ("{\"a\":1}\n", false));
        std::fs::write(&path, "{\"a\":1}\n{\"a\":2}\n").unwrap();
        let (text, next, _) = read_new(&path, offset).unwrap();
        assert_eq!(text, "{\"a\":2}\n");
        std::fs::write(&path, "{\"b\":1}\n").unwrap();
        let (text, _, reset) = read_new(&path, next).unwrap();
        assert_eq!((text.as_str(), reset), ("{\"b\":1}\n", true));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_task_notifications() {
        let note = notification(
            "<task-notification>\n<task-id>abc</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n<usage><subagent_tokens>12</subagent_tokens><tool_uses>2</tool_uses><duration_ms>300</duration_ms></usage>\n</task-notification>",
        )
        .unwrap();
        assert_eq!(note.task_id.as_deref(), Some("abc"));
        assert_eq!(note.tool_use_id.as_deref(), Some("toolu_1"));
        assert_eq!(
            (note.tokens, note.tool_uses, note.duration_ms),
            (Some(12), Some(2), Some(300))
        );
        assert!(notification("no notification here").is_none());
        assert_eq!(clip("  a long line  ", 6), "a lon…");
    }

    #[test]
    fn maps_changed_files_to_their_session() {
        let root = Path::new("/Users/me/.claude/projects");
        let folders: HashSet<String> = ["/Users/me/ava/sessions/app/fix".to_owned()].into();
        let changed = root.join("-Users-me-ava-sessions-app-fix/s-1/subagents/agent-a.jsonl");
        assert_eq!(
            folders_for(root, false, &changed, &folders),
            vec!["/Users/me/ava/sessions/app/fix".to_owned()]
        );
        assert!(folders_for(root, false, &root.join("-Users-me-other/s.jsonl"), &folders).is_empty());
    }
}
