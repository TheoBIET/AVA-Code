//! Chats with agents: Claude Code and Codex as a conversation in a tab, not a terminal. Each chat is one long-lived
//! child process spoken to over JSON lines (Claude Code's stream-json, Codex's app-server). What the agent says becomes
//! `ChatEvent`s for the page, and they are kept in `chats/<id>.jsonl` so a chat comes back after a restart.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::agents::AgentKind;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What a tool's output may weigh in a chat (and in its transcript).
const OUTPUT_CAP: usize = 4 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolStatus {
    Running,
    Done,
    Failed,
}

/// What happens in a chat, for the page. `Tool` events about one call share an `id`: later ones leave `name` and
/// `summary` empty and the page keeps what it had.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ChatEvent {
    Ready {
        conversation: String,
        #[serde(default)]
        model: Option<String>,
    },
    User {
        text: String,
    },
    Delta {
        text: String,
    },
    Message {
        text: String,
    },
    Tool {
        id: String,
        name: String,
        summary: String,
        status: ToolStatus,
        #[serde(default)]
        output: Option<String>,
    },
    Permission {
        request: String,
        tool: String,
        summary: String,
    },
    Answered {
        request: String,
        allowed: bool,
    },
    TurnEnd {
        #[serde(default)]
        error: Option<String>,
        #[serde(default)]
        cost: Option<f64>,
    },
    Notice {
        text: String,
    },
    Exit {
        #[serde(default)]
        code: Option<i32>,
        #[serde(default)]
        error: Option<String>,
    },
}

/// What is needed to answer a permission request later.
#[derive(Clone, Debug, PartialEq)]
enum Pending {
    Claude {
        tool: String,
        input: Value,
        tool_use_id: String,
    },
    /// The JSON-RPC id of the server's request.
    Codex { id: Value },
}

/// One thing an agent's line means.
#[derive(Debug, PartialEq)]
enum Incoming {
    Event(ChatEvent),
    Permission {
        request: String,
        tool: String,
        pending: Pending,
        summary: String,
    },
    /// A line to send back to the agent at once.
    Write(Value),
    /// Codex's answer to one of our requests.
    Rpc {
        id: u64,
        result: Option<Value>,
        error: Option<String>,
    },
}

fn cap(text: &str) -> String {
    if text.len() <= OUTPUT_CAP {
        return text.to_owned();
    }
    let mut end = OUTPUT_CAP;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

fn text_of(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

/// The one line a tool call is known by: its command, its file, its pattern.
fn tool_summary(input: &Value) -> String {
    ["command", "file_path", "path", "pattern", "url", "query", "description"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
        .map(|s| s.lines().next().unwrap_or_default().chars().take(200).collect())
        .unwrap_or_default()
}

/// A tool result's content: a string, or blocks with some text.
fn result_text(content: Option<&Value>) -> Option<String> {
    let text = match content? {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    (!text.is_empty()).then(|| cap(&text))
}

/// Claude Code's answer to a permission request.
fn claude_decision(request: &str, body: Value) -> Value {
    json!({"type": "control_response", "response": {"subtype": "success", "request_id": request, "response": body}})
}

/// A line of Claude Code's stream-json output.
fn parse_claude(line: &str) -> Vec<Incoming> {
    let Ok(frame) = serde_json::from_str::<Value>(line) else {
        return Vec::new();
    };
    let kind = frame.get("type").and_then(Value::as_str).unwrap_or_default();
    if kind == "control_request" {
        let request = frame.get("request_id").and_then(Value::as_str).unwrap_or_default();
        let body = frame.get("request").cloned().unwrap_or(Value::Null);
        if body.get("subtype").and_then(Value::as_str) != Some("can_use_tool") {
            return vec![Incoming::Write(json!({
                "type": "control_response",
                "response": {"subtype": "error", "request_id": request, "error": "unsupported"},
            }))];
        }
        let tool = text_of(body.get("tool_name")).unwrap_or_default();
        let tool_use_id = text_of(body.get("tool_use_id")).unwrap_or_default();
        // Forms AVA does not draw yet: the agent asks in the conversation instead.
        if tool == "AskUserQuestion" || tool == "ExitPlanMode" {
            return vec![Incoming::Write(claude_decision(
                request,
                json!({"behavior": "deny", "message": "Ask the user in the chat instead.", "toolUseID": tool_use_id}),
            ))];
        }
        let input = body.get("input").cloned().unwrap_or(Value::Null);
        return vec![Incoming::Permission {
            request: request.to_owned(),
            summary: tool_summary(&input),
            tool: tool.clone(),
            pending: Pending::Claude {
                tool,
                input,
                tool_use_id,
            },
        }];
    }
    // A subagent's own lines stay out of the conversation.
    if frame.get("parent_tool_use_id").is_some_and(|p| !p.is_null()) {
        return Vec::new();
    }
    let mut out = Vec::new();
    match kind {
        "system" if frame.get("subtype").and_then(Value::as_str) == Some("init") => {
            out.push(Incoming::Event(ChatEvent::Ready {
                conversation: text_of(frame.get("session_id")).unwrap_or_default(),
                model: text_of(frame.get("model")),
            }));
        }
        "stream_event" => {
            let event = frame.get("event");
            let delta = event.and_then(|e| e.get("delta"));
            if event.and_then(|e| e.get("type")).and_then(Value::as_str) == Some("content_block_delta")
                && delta.and_then(|d| d.get("type")).and_then(Value::as_str) == Some("text_delta")
                && let Some(text) = text_of(delta.and_then(|d| d.get("text")))
            {
                out.push(Incoming::Event(ChatEvent::Delta { text }));
            }
        }
        "assistant" => {
            for block in frame
                .pointer("/message/content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(text) = text_of(block.get("text")).filter(|t| !t.trim().is_empty()) {
                            out.push(Incoming::Event(ChatEvent::Message { text }));
                        }
                    }
                    Some("tool_use") => out.push(Incoming::Event(ChatEvent::Tool {
                        id: text_of(block.get("id")).unwrap_or_default(),
                        name: text_of(block.get("name")).unwrap_or_default(),
                        summary: tool_summary(block.get("input").unwrap_or(&Value::Null)),
                        status: ToolStatus::Running,
                        output: None,
                    })),
                    _ => {}
                }
            }
        }
        "user" => {
            for block in frame
                .pointer("/message/content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if block.get("type").and_then(Value::as_str) == Some("tool_result") {
                    let failed = block.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                    out.push(Incoming::Event(ChatEvent::Tool {
                        id: text_of(block.get("tool_use_id")).unwrap_or_default(),
                        name: String::new(),
                        summary: String::new(),
                        status: if failed { ToolStatus::Failed } else { ToolStatus::Done },
                        output: result_text(block.get("content")),
                    }));
                }
            }
        }
        "result" => {
            let failed = frame.get("is_error").and_then(Value::as_bool).unwrap_or(false);
            out.push(Incoming::Event(ChatEvent::TurnEnd {
                error: failed.then(|| {
                    text_of(frame.get("result"))
                        .filter(|r| !r.is_empty())
                        .or_else(|| text_of(frame.get("subtype")))
                        .unwrap_or_else(|| "The turn failed.".into())
                }),
                cost: frame.get("total_cost_usd").and_then(Value::as_f64),
            }));
        }
        _ => {}
    }
    out
}

/// The tool of a Codex item (a command, a file change, an MCP call) as a chat event.
fn codex_tool(item: &Value, finished: bool) -> Option<ChatEvent> {
    let id = text_of(item.get("id")).unwrap_or_default();
    let (name, summary) = match item.get("type").and_then(Value::as_str)? {
        "commandExecution" => ("Shell".to_owned(), text_of(item.get("command")).unwrap_or_default()),
        "fileChange" => (
            "Edit".to_owned(),
            item.get("changes")
                .and_then(Value::as_array)
                .map(|c| {
                    c.iter()
                        .filter_map(|c| c.get("path").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default(),
        ),
        "mcpToolCall" => (
            format!(
                "{}.{}",
                text_of(item.get("server")).unwrap_or_default(),
                text_of(item.get("tool")).unwrap_or_default()
            ),
            item.get("arguments").map(tool_summary).unwrap_or_default(),
        ),
        _ => return None,
    };
    let state = item.get("status").and_then(Value::as_str).unwrap_or_default();
    let bad_exit = item.get("exitCode").and_then(Value::as_i64).is_some_and(|c| c != 0);
    let status = if !finished {
        ToolStatus::Running
    } else if bad_exit || state == "failed" || state == "declined" {
        ToolStatus::Failed
    } else {
        ToolStatus::Done
    };
    Some(ChatEvent::Tool {
        id,
        name,
        summary,
        status,
        output: text_of(item.get("aggregatedOutput"))
            .filter(|o| !o.is_empty())
            .map(|o| cap(&o)),
    })
}

/// A line of Codex's app-server output.
fn parse_codex(line: &str) -> Vec<Incoming> {
    let Ok(frame) = serde_json::from_str::<Value>(line) else {
        return Vec::new();
    };
    let params = frame.get("params").cloned().unwrap_or(Value::Null);
    let Some(method) = frame.get("method").and_then(Value::as_str) else {
        // An answer to one of our requests.
        let Some(id) = frame.get("id").and_then(Value::as_u64) else {
            return Vec::new();
        };
        return vec![Incoming::Rpc {
            id,
            result: frame.get("result").cloned(),
            error: frame
                .get("error")
                .map(|e| text_of(e.get("message")).unwrap_or_else(|| e.to_string())),
        }];
    };
    // The server asks us something.
    if let Some(id) = frame.get("id") {
        let (tool, summary) = match method {
            "item/commandExecution/requestApproval" => (
                "Shell",
                text_of(params.get("command")).or_else(|| text_of(params.get("reason"))),
            ),
            "item/fileChange/requestApproval" => (
                "Edit",
                text_of(params.get("reason")).or_else(|| text_of(params.get("grantRoot"))),
            ),
            _ => {
                return vec![Incoming::Write(
                    json!({"id": id, "error": {"code": -32601, "message": "Not supported by AVA"}}),
                )];
            }
        };
        return vec![Incoming::Permission {
            request: id.to_string(),
            tool: tool.to_owned(),
            pending: Pending::Codex { id: id.clone() },
            summary: summary.unwrap_or_default(),
        }];
    }
    let event = match method {
        "item/agentMessage/delta" => text_of(params.get("delta")).map(|text| ChatEvent::Delta { text }),
        "item/started" => params.get("item").and_then(|i| codex_tool(i, false)),
        "item/completed" => {
            let item = params.get("item").unwrap_or(&Value::Null);
            if item.get("type").and_then(Value::as_str) == Some("agentMessage") {
                text_of(item.get("text"))
                    .filter(|t| !t.trim().is_empty())
                    .map(|text| ChatEvent::Message { text })
            } else {
                codex_tool(item, true)
            }
        }
        "turn/completed" => {
            let turn = params.get("turn").unwrap_or(&Value::Null);
            let error = (turn.get("status").and_then(Value::as_str) == Some("failed")).then(|| {
                turn.pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("The turn failed.")
                    .to_owned()
            });
            Some(ChatEvent::TurnEnd { error, cost: None })
        }
        "error" => text_of(params.pointer("/error/message"))
            .or_else(|| text_of(params.get("message")))
            .map(|text| ChatEvent::Notice { text }),
        _ => None,
    };
    event.map(Incoming::Event).into_iter().collect()
}

/// Codex's approval policy and sandbox for the setting `sessions.codex.approval`.
fn codex_policy(mode: &str) -> (&'static str, &'static str) {
    match mode {
        "untrusted" => ("untrusted", "workspace-write"),
        "never" => ("never", "danger-full-access"),
        _ => ("on-request", "workspace-write"),
    }
}

/// What a request of ours to Codex was for.
enum Rpc {
    Initialize,
    ThreadStart,
    ThreadResume,
    TurnStart,
    Other,
}

#[derive(Default)]
struct Shared {
    pending: HashMap<String, Pending>,
    /// Claude Code tools the user allowed for the rest of this chat.
    always: HashSet<String>,
    thread: Option<String>,
    turn: Option<String>,
    rpc: HashMap<u64, Rpc>,
    next_rpc: u64,
    interrupts: u32,
}

struct Session {
    agent: AgentKind,
    cwd: PathBuf,
    resume: Option<String>,
    policy: (&'static str, &'static str),
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    shared: Mutex<Shared>,
    events: Channel<ChatEvent>,
    log: PathBuf,
    closed: AtomicBool,
}

impl Session {
    fn emit(&self, event: ChatEvent) {
        // Streamed text is in the reply that follows it: only the rest is kept.
        if !matches!(event, ChatEvent::Delta { .. }) {
            self.keep(&event);
        }
        let _ = self.events.send(event);
    }

    fn keep(&self, event: &ChatEvent) {
        let Ok(line) = serde_json::to_string(event) else {
            return;
        };
        if let Some(dir) = self.log.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&self.log) {
            let _ = writeln!(file, "{line}");
        }
    }

    fn write(&self, line: &Value) -> Result<()> {
        let mut stdin = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        writeln!(stdin, "{line}")
            .and_then(|()| stdin.flush())
            .map_err(|_| "The agent has stopped.".to_owned())
    }

    fn shared(&self) -> std::sync::MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A request to Codex, answered later (see `answered`).
    fn request(&self, method: &str, params: &Value, purpose: Rpc) -> Result<()> {
        let id = {
            let mut shared = self.shared();
            shared.next_rpc += 1;
            let id = shared.next_rpc;
            shared.rpc.insert(id, purpose);
            id
        };
        self.write(&json!({"id": id, "method": method, "params": params}))
    }

    fn thread_params(&self, thread: Option<&str>) -> Value {
        let mut params = json!({
            "cwd": self.cwd.to_string_lossy(),
            "approvalPolicy": self.policy.0,
            "sandbox": self.policy.1,
        });
        if let Some(thread) = thread {
            params["threadId"] = json!(thread);
        }
        params
    }

    fn start_thread(&self) {
        if let Err(e) = self.request("thread/start", &self.thread_params(None), Rpc::ThreadStart) {
            self.emit(ChatEvent::Notice { text: e });
        }
    }

    fn handle(&self, incoming: Incoming) {
        match incoming {
            Incoming::Event(event) => {
                if matches!(event, ChatEvent::TurnEnd { .. }) {
                    self.shared().turn = None;
                }
                self.emit(event);
            }
            Incoming::Write(line) => {
                let _ = self.write(&line);
            }
            Incoming::Permission {
                request,
                tool,
                pending,
                summary,
            } => self.permission(request, tool, pending, summary),
            Incoming::Rpc { id, result, error } => self.answered(id, result.as_ref(), error),
        }
    }

    fn permission(&self, request: String, tool: String, pending: Pending, summary: String) {
        let remembered = {
            let mut shared = self.shared();
            let known = matches!(&pending, Pending::Claude { tool, .. } if shared.always.contains(tool));
            if !known {
                shared.pending.insert(request.clone(), pending.clone());
            }
            known
        };
        if remembered {
            let _ = self.write(&decision(&request, &pending, true, false));
        } else {
            self.emit(ChatEvent::Permission { request, tool, summary });
        }
    }

    /// Codex answered a request of ours.
    fn answered(&self, id: u64, result: Option<&Value>, error: Option<String>) {
        let purpose = self.shared().rpc.remove(&id).unwrap_or(Rpc::Other);
        match purpose {
            Rpc::Initialize => {
                if let Some(error) = error {
                    return self.emit(ChatEvent::Notice {
                        text: format!("Codex did not start: {error}"),
                    });
                }
                let _ = self.write(&json!({"method": "initialized"}));
                match &self.resume {
                    Some(thread) => {
                        let _ = self.request("thread/resume", &self.thread_params(Some(thread)), Rpc::ThreadResume);
                    }
                    None => self.start_thread(),
                }
            }
            Rpc::ThreadStart | Rpc::ThreadResume => {
                let thread = result.and_then(|r| text_of(r.pointer("/thread/id")));
                match (thread, error) {
                    (Some(thread), _) => {
                        self.shared().thread = Some(thread.clone());
                        self.emit(ChatEvent::Ready {
                            conversation: thread,
                            model: result.and_then(|r| text_of(r.get("model"))),
                        });
                    }
                    (None, error) if matches!(purpose, Rpc::ThreadResume) => {
                        self.emit(ChatEvent::Notice {
                            text: format!(
                                "That conversation could not be resumed ({}): this is a new one.",
                                error.unwrap_or_else(|| "no thread".into())
                            ),
                        });
                        self.start_thread();
                    }
                    (None, error) => self.emit(ChatEvent::Notice {
                        text: format!("Codex could not start a conversation: {}", error.unwrap_or_default()),
                    }),
                }
            }
            Rpc::TurnStart => match error {
                Some(error) => self.emit(ChatEvent::TurnEnd {
                    error: Some(error),
                    cost: None,
                }),
                None => self.shared().turn = result.and_then(|r| text_of(r.pointer("/turn/id"))),
            },
            Rpc::Other => {}
        }
    }
}

/// The line that answers a permission request.
fn decision(request: &str, pending: &Pending, allow: bool, always: bool) -> Value {
    match pending {
        Pending::Claude { input, tool_use_id, .. } => claude_decision(
            request,
            if allow {
                json!({"behavior": "allow", "updatedInput": input, "toolUseID": tool_use_id})
            } else {
                json!({"behavior": "deny", "message": "The user declined.", "toolUseID": tool_use_id})
            },
        ),
        Pending::Codex { id } => {
            let decision = match (allow, always) {
                (true, true) => "acceptForSession",
                (true, false) => "accept",
                (false, _) => "decline",
            };
            json!({"id": id, "result": {"decision": decision}})
        }
    }
}

#[derive(Default)]
pub struct Chats {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Arc<Session>>>,
}

impl Chats {
    fn get(&self, id: u32) -> Result<Arc<Session>> {
        self.open
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| "This chat has closed.".to_owned())
    }
}

fn log_path(app: &AppHandle, chat_id: &str) -> Result<PathBuf> {
    if chat_id.is_empty()
        || !chat_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("That is not a chat.".into());
    }
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("chats").join(format!("{chat_id}.jsonl")))
}

/// Starts the agent of a chat: Claude Code in stream-json, or Codex's app-server. The `conversation` is resumed when
/// `resume` is set (the chat has said something, or the conversation began in a terminal), else it is the id a new one
/// takes (Claude Code) or ignored (Codex picks its own). Events arrive on `events`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn chat_open(
    app: AppHandle,
    store: State<'_, Store>,
    chats: State<'_, Chats>,
    project_id: String,
    chat_id: String,
    agent: AgentKind,
    workspace: Option<String>,
    conversation: Option<String>,
    resume: Option<bool>,
    mode: Option<String>,
    notice: Option<String>,
    events: Channel<ChatEvent>,
) -> Result<u32> {
    if !matches!(agent, AgentKind::Claude | AgentKind::Codex) {
        return Err(format!("{} has no chat yet.", agent.name()));
    }
    let log = log_path(&app, &chat_id)?;
    let cwd = match workspace
        .filter(|w| !w.is_empty())
        .map(PathBuf::from)
        .filter(|w| w.is_dir())
    {
        Some(workspace) => workspace,
        None => crate::files::root(&store, &project_id)?,
    };
    let conversation = conversation.filter(|c| !c.is_empty());
    let mode = mode.unwrap_or_default();
    let resume = resume.unwrap_or(false);
    let extra: Vec<String> = match agent {
        AgentKind::Claude => {
            let mut extra: Vec<String> = [
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-prompt-tool",
                "stdio",
            ]
            .map(String::from)
            .to_vec();
            if !mode.is_empty() && mode != "default" {
                extra.extend(["--permission-mode".into(), mode.clone()]);
            }
            match (&conversation, resume) {
                (Some(id), true) => extra.extend(["--resume".into(), id.clone()]),
                (Some(id), false) => extra.extend(["--session-id".into(), id.clone()]),
                (None, _) => extra.extend(["--session-id".into(), uuid::Uuid::new_v4().to_string()]),
            }
            extra
        }
        _ => vec!["app-server".into()],
    };
    let launch = crate::terminal::agent_command(&app, &store, &project_id, agent, None, extra.clone())?;
    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args)
        .current_dir(&cwd)
        .env("PATH", crate::agents::program_path())
        .env_remove("NO_COLOR")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (variable, value) in &launch.env {
        match value {
            Some(value) => command.env(variable, value),
            None => command.env_remove(variable),
        };
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", agent.name()))?;
    let stdin = child.stdin.take().ok_or("No input to the agent.")?;
    let stdout = child.stdout.take().ok_or("No output from the agent.")?;
    let stderr = child.stderr.take().ok_or("No error output from the agent.")?;

    let session = Arc::new(Session {
        agent,
        cwd: cwd.clone(),
        resume: if resume && agent == AgentKind::Codex {
            conversation.clone()
        } else {
            None
        },
        policy: codex_policy(&mode),
        stdin: Mutex::new(stdin),
        child: Mutex::new(child),
        shared: Mutex::new(Shared::default()),
        events,
        log,
        closed: AtomicBool::new(false),
    });
    let id = chats.next.fetch_add(1, Ordering::Relaxed) + 1;
    chats
        .open
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, session.clone());

    match agent {
        AgentKind::Claude => {
            let _ = session.write(&json!({
                "type": "control_request",
                "request_id": "ava-init",
                "request": {"subtype": "initialize"},
            }));
            // The conversation is known before its first line: the id it was given, or the one it resumes.
            let conversation = extra
                .iter()
                .skip_while(|a| *a != "--resume" && *a != "--session-id")
                .nth(1)
                .cloned()
                .unwrap_or_default();
            session.emit(ChatEvent::Ready {
                conversation,
                model: None,
            });
            if let Some(text) = notice.filter(|n| !n.is_empty()) {
                session.emit(ChatEvent::Notice { text });
            }
        }
        _ => {
            let _ = session.request(
                "initialize",
                &json!({"clientInfo": {"name": "ava_code", "title": "AVA Code", "version": env!("CARGO_PKG_VERSION")}}),
                Rpc::Initialize,
            );
        }
    }

    let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let tail_reader = {
        let tail = tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(std::result::Result::ok) {
                let mut tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                if tail.len() == 5 {
                    tail.pop_front();
                }
                tail.push_back(line);
            }
        })
    };

    let started = crate::events::NewEvent {
        project_id: Some(project_id),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        runtime: Some(agent),
        kind: "started".into(),
        ..Default::default()
    };
    crate::events::record(&app, started.clone());

    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
            let parsed = if session.agent == AgentKind::Claude {
                parse_claude(&line)
            } else {
                parse_codex(&line)
            };
            for incoming in parsed {
                session.handle(incoming);
            }
        }
        // Stdout is closed: the process is ending. Give it a moment, then make sure.
        let code = {
            let mut child = session.child.lock().unwrap_or_else(|e| e.into_inner());
            let mut status = None;
            for _ in 0..40 {
                if let Ok(Some(s)) = child.try_wait() {
                    status = Some(s);
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            let status = status.or_else(|| {
                let _ = child.kill();
                child.wait().ok()
            });
            status.and_then(|s| s.code())
        };
        let _ = tail_reader.join();
        let chats = app.state::<Chats>();
        chats.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        if !session.closed.load(Ordering::Relaxed) {
            let error = tail
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .cloned()
                .collect::<Vec<_>>()
                .join("\n");
            session.emit(ChatEvent::Exit {
                code,
                error: (code != Some(0) && !error.is_empty()).then_some(error),
            });
        }
        crate::events::record(
            &app,
            crate::events::NewEvent {
                kind: "ended".into(),
                detail: code.map(|c| format!("exit code {c}")),
                ..started
            },
        );
    });
    Ok(id)
}

/// The user says something. (The page queues what is said while a turn runs.)
#[tauri::command]
pub fn chat_send(chats: State<'_, Chats>, id: u32, text: String) -> Result<()> {
    let session = chats.get(id)?;
    if session.agent == AgentKind::Claude {
        session.write(&json!({
            "type": "user",
            "message": {"role": "user", "content": [{"type": "text", "text": text}]},
        }))?;
    } else {
        let thread = session.shared().thread.clone().ok_or("The chat is not ready yet.")?;
        session.request(
            "turn/start",
            &json!({"threadId": thread, "input": [{"type": "text", "text": text}]}),
            Rpc::TurnStart,
        )?;
    }
    session.emit(ChatEvent::User { text });
    Ok(())
}

/// The user's answer to a permission card; `always` keeps allowing that tool for the rest of the chat.
#[tauri::command]
pub fn chat_answer(chats: State<'_, Chats>, id: u32, request: String, allow: bool, always: bool) -> Result<()> {
    let session = chats.get(id)?;
    let pending = session
        .shared()
        .pending
        .remove(&request)
        .ok_or("That question was already answered.")?;
    if allow
        && always
        && let Pending::Claude { tool, .. } = &pending
    {
        session.shared().always.insert(tool.clone());
    }
    session.write(&decision(&request, &pending, allow, always))?;
    session.emit(ChatEvent::Answered {
        request,
        allowed: allow,
    });
    Ok(())
}

/// Stops the turn in progress.
#[tauri::command]
pub fn chat_interrupt(chats: State<'_, Chats>, id: u32) -> Result<()> {
    let session = chats.get(id)?;
    if session.agent == AgentKind::Claude {
        let n = {
            let mut shared = session.shared();
            shared.interrupts += 1;
            shared.interrupts
        };
        session.write(&json!({
            "type": "control_request",
            "request_id": format!("ava-int-{n}"),
            "request": {"subtype": "interrupt"},
        }))
    } else {
        let (thread, turn) = {
            let shared = session.shared();
            (shared.thread.clone(), shared.turn.clone())
        };
        match (thread, turn) {
            (Some(thread), Some(turn)) => session.request(
                "turn/interrupt",
                &json!({"threadId": thread, "turnId": turn}),
                Rpc::Other,
            ),
            _ => Ok(()),
        }
    }
}

/// Ends the chat's process, and answers once it has gone: a conversation must not run twice.
#[tauri::command]
pub fn chat_close(chats: State<'_, Chats>, id: u32) -> Result<()> {
    let session = chats.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(session) = session {
        session.closed.store(true, Ordering::Relaxed);
        let mut child = session.child.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// What a chat has said so far, from its transcript.
#[tauri::command]
pub fn chat_history(app: AppHandle, chat_id: String) -> Result<Vec<ChatEvent>> {
    let path = log_path(&app, &chat_id)?;
    let Ok(text) = std::fs::read_to_string(path) else {
        return Ok(Vec::new());
    };
    Ok(text
        .lines()
        .filter_map(|l| serde_json::from_str::<ChatEvent>(l).ok())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(incoming: Vec<Incoming>) -> Vec<ChatEvent> {
        incoming
            .into_iter()
            .filter_map(|i| match i {
                Incoming::Event(e) => Some(e),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn claude_init_deltas_and_messages() {
        let init = r#"{"type":"system","subtype":"init","session_id":"abc","model":"claude-opus"}"#;
        assert_eq!(
            events(parse_claude(init)),
            vec![ChatEvent::Ready {
                conversation: "abc".into(),
                model: Some("claude-opus".into())
            }]
        );
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert_eq!(
            events(parse_claude(delta)),
            vec![ChatEvent::Delta { text: "Hi".into() }]
        );
        let message = r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls\nmore"}}]},"parent_tool_use_id":null}"#;
        assert_eq!(
            events(parse_claude(message)),
            vec![
                ChatEvent::Message { text: "Hello".into() },
                ChatEvent::Tool {
                    id: "t1".into(),
                    name: "Bash".into(),
                    summary: "ls".into(),
                    status: ToolStatus::Running,
                    output: None
                }
            ]
        );
    }

    #[test]
    fn claude_tool_results_and_turn_end() {
        let ok = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"out"}],"is_error":false}]}}"#;
        assert_eq!(
            events(parse_claude(ok)),
            vec![ChatEvent::Tool {
                id: "t1".into(),
                name: String::new(),
                summary: String::new(),
                status: ToolStatus::Done,
                output: Some("out".into())
            }]
        );
        let long = format!(
            r#"{{"type":"user","message":{{"content":[{{"type":"tool_result","tool_use_id":"t2","content":"{}","is_error":true}}]}}}}"#,
            "é".repeat(5000)
        );
        let ChatEvent::Tool { status, output, .. } = &events(parse_claude(&long))[0] else {
            panic!("a tool event");
        };
        assert_eq!(*status, ToolStatus::Failed);
        assert!(
            output
                .as_ref()
                .is_some_and(|o| o.len() <= OUTPUT_CAP + 3 && o.ends_with('…'))
        );
        let end = r#"{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.42,"result":"x"}"#;
        assert_eq!(
            events(parse_claude(end)),
            vec![ChatEvent::TurnEnd {
                error: None,
                cost: Some(0.42)
            }]
        );
        let failed = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Boom"}"#;
        assert_eq!(
            events(parse_claude(failed)),
            vec![ChatEvent::TurnEnd {
                error: Some("Boom".into()),
                cost: None
            }]
        );
    }

    #[test]
    fn claude_leaves_subagents_out_and_answers_other_requests() {
        let sub = r#"{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"text","text":"inner"}]}}"#;
        assert!(parse_claude(sub).is_empty());
        let other = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"hook_callback"}}"#;
        assert_eq!(
            parse_claude(other),
            vec![Incoming::Write(json!({
                "type": "control_response",
                "response": {"subtype": "error", "request_id": "r1", "error": "unsupported"}
            }))]
        );
        let ask = r#"{"type":"control_request","request_id":"r2","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{},"tool_use_id":"tu"}}"#;
        let [Incoming::Write(line)] = &parse_claude(ask)[..] else {
            panic!("a denial");
        };
        assert_eq!(line.pointer("/response/response/behavior"), Some(&json!("deny")));
    }

    #[test]
    fn claude_permission_requests_keep_their_input() {
        let line = r#"{"type":"control_request","request_id":"r3","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"touch a.txt","description":"d"},"tool_use_id":"tu1"}}"#;
        let [
            Incoming::Permission {
                request,
                pending,
                summary,
                ..
            },
        ] = &parse_claude(line)[..]
        else {
            panic!("a permission");
        };
        assert_eq!((request.as_str(), summary.as_str()), ("r3", "touch a.txt"));
        assert_eq!(
            decision(request, pending, true, false),
            json!({"type":"control_response","response":{"subtype":"success","request_id":"r3","response":{
                "behavior":"allow","updatedInput":{"command":"touch a.txt","description":"d"},"toolUseID":"tu1"}}})
        );
        assert_eq!(
            decision(request, pending, false, false).pointer("/response/response"),
            Some(&json!({"behavior":"deny","message":"The user declined.","toolUseID":"tu1"}))
        );
    }

    #[test]
    fn codex_notifications() {
        let delta = r#"{"method":"item/agentMessage/delta","params":{"threadId":"t","delta":"Guest "}}"#;
        assert_eq!(
            events(parse_codex(delta)),
            vec![ChatEvent::Delta { text: "Guest ".into() }]
        );
        let done = r#"{"method":"item/completed","params":{"item":{"type":"agentMessage","id":"m","text":"Guest codex reply."}}}"#;
        assert_eq!(
            events(parse_codex(done)),
            vec![ChatEvent::Message {
                text: "Guest codex reply.".into()
            }]
        );
        let command = r#"{"method":"item/completed","params":{"item":{"type":"commandExecution","id":"c","command":"pwd","aggregatedOutput":"/x\n","exitCode":1,"status":"failed"}}}"#;
        assert_eq!(
            events(parse_codex(command)),
            vec![ChatEvent::Tool {
                id: "c".into(),
                name: "Shell".into(),
                summary: "pwd".into(),
                status: ToolStatus::Failed,
                output: Some("/x\n".into())
            }]
        );
        let edit = r#"{"method":"item/started","params":{"item":{"type":"fileChange","id":"f","changes":[{"path":"a.ts"},{"path":"b.ts"}]}}}"#;
        let [
            ChatEvent::Tool {
                name, summary, status, ..
            },
        ] = &events(parse_codex(edit))[..]
        else {
            panic!("a tool");
        };
        assert_eq!(
            (name.as_str(), summary.as_str(), *status),
            ("Edit", "a.ts, b.ts", ToolStatus::Running)
        );
        let mcp = r#"{"method":"item/started","params":{"item":{"type":"mcpToolCall","id":"x","server":"ava","tool":"list_tasks"}}}"#;
        let [ChatEvent::Tool { name, .. }] = &events(parse_codex(mcp))[..] else {
            panic!("a tool");
        };
        assert_eq!(name, "ava.list_tasks");
        let unknown = r#"{"method":"item/started","params":{"item":{"type":"reasoning","id":"r"}}}"#;
        assert!(parse_codex(unknown).is_empty());
        let failed =
            r#"{"method":"turn/completed","params":{"turn":{"id":"t","status":"failed","error":{"message":"Nope"}}}}"#;
        assert_eq!(
            events(parse_codex(failed)),
            vec![ChatEvent::TurnEnd {
                error: Some("Nope".into()),
                cost: None
            }]
        );
        let interrupted = r#"{"method":"turn/completed","params":{"turn":{"id":"t","status":"interrupted"}}}"#;
        assert_eq!(
            events(parse_codex(interrupted)),
            vec![ChatEvent::TurnEnd {
                error: None,
                cost: None
            }]
        );
    }

    #[test]
    fn codex_requests_and_answers() {
        let approval = r#"{"id":"wsl-approval","method":"item/commandExecution/requestApproval","params":{"command":"pwd","reason":"r"}}"#;
        let [Incoming::Permission { request, pending, .. }] = &parse_codex(approval)[..] else {
            panic!("a permission");
        };
        assert_eq!(request, "\"wsl-approval\"");
        assert_eq!(
            decision(request, pending, true, true),
            json!({"id":"wsl-approval","result":{"decision":"acceptForSession"}})
        );
        assert_eq!(
            decision(request, pending, false, false),
            json!({"id":"wsl-approval","result":{"decision":"decline"}})
        );
        let other = r#"{"id":7,"method":"item/tool/call","params":{}}"#;
        assert_eq!(
            parse_codex(other),
            vec![Incoming::Write(
                json!({"id":7,"error":{"code":-32601,"message":"Not supported by AVA"}})
            )]
        );
        let response = r#"{"id":2,"result":{"thread":{"id":"th"},"model":"m"}}"#;
        assert!(matches!(
            &parse_codex(response)[..],
            [Incoming::Rpc { id: 2, error: None, .. }]
        ));
        let error = r#"{"id":3,"error":{"code":-1,"message":"no thread"}}"#;
        assert_eq!(
            parse_codex(error),
            vec![Incoming::Rpc {
                id: 3,
                result: None,
                error: Some("no thread".into())
            }]
        );
    }

    #[test]
    fn codex_modes() {
        assert_eq!(codex_policy("untrusted"), ("untrusted", "workspace-write"));
        assert_eq!(codex_policy("on-request"), ("on-request", "workspace-write"));
        assert_eq!(codex_policy("full-auto"), ("on-request", "workspace-write"));
        assert_eq!(codex_policy("never"), ("never", "danger-full-access"));
        assert_eq!(codex_policy(""), ("on-request", "workspace-write"));
    }

    #[test]
    fn events_round_trip_as_the_page_expects() {
        let line = serde_json::to_string(&ChatEvent::TurnEnd {
            error: None,
            cost: Some(0.5),
        })
        .unwrap_or_default();
        assert_eq!(line, r#"{"type":"turnEnd","error":null,"cost":0.5}"#);
        let back: ChatEvent = serde_json::from_str(r#"{"type":"ready","conversation":"c"}"#)
            .unwrap_or_else(|_| ChatEvent::Notice { text: "bad".into() });
        assert_eq!(
            back,
            ChatEvent::Ready {
                conversation: "c".into(),
                model: None
            }
        );
    }

    /// Reads lines of a child's stdout until `done` says so (or `seconds` pass), parsed by `parse`.
    fn read_until(
        stdout: std::process::ChildStdout,
        seconds: u64,
        parse: fn(&str) -> Vec<Incoming>,
        mut done: impl FnMut(&Incoming) -> bool + Send + 'static,
    ) -> Vec<Incoming> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
                for incoming in parse(&line) {
                    let last = done(&incoming);
                    let _ = tx.send(incoming);
                    if last {
                        return;
                    }
                }
            }
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(seconds);
        let mut seen = Vec::new();
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(incoming) => seen.push(incoming),
                Err(_) => break,
            }
        }
        seen
    }

    /// Costs a few cents: a real Claude Code, one turn. Run with `cargo test -- --ignored smoke_claude --nocapture`.
    #[test]
    #[ignore = "starts a real Claude Code and spends a few cents"]
    fn smoke_claude() {
        let dir = std::env::temp_dir().join(format!("ava-chat-smoke-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut child = Command::new("claude")
            .args([
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--permission-prompt-tool",
                "stdio",
                "--session-id",
                &uuid::Uuid::new_v4().to_string(),
            ])
            .current_dir(&dir)
            .env("PATH", crate::agents::program_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let init = json!({"type": "control_request", "request_id": "ava-init", "request": {"subtype": "initialize"}});
        let hi = json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": "Say hi in one word."}]}});
        writeln!(stdin, "{init}").unwrap();
        writeln!(stdin, "{hi}").unwrap();
        let seen = read_until(stdout, 120, parse_claude, |i| {
            matches!(i, Incoming::Event(ChatEvent::TurnEnd { .. }))
        });
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
        let events: Vec<&ChatEvent> = seen
            .iter()
            .filter_map(|i| match i {
                Incoming::Event(e) => Some(e),
                _ => None,
            })
            .collect();
        println!("{events:#?}");
        assert!(
            events
                .iter()
                .any(|e| matches!(e, ChatEvent::Ready { conversation, .. } if !conversation.is_empty()))
        );
        assert!(events.iter().any(|e| matches!(e, ChatEvent::Message { .. })));
        assert!(
            events
                .iter()
                .any(|e| matches!(e, ChatEvent::TurnEnd { error: None, .. }))
        );
    }

    /// A real Codex app-server: initialize and thread/start, no turn (free). Run with `--ignored smoke_codex`.
    #[test]
    #[ignore = "starts a real codex app-server"]
    fn smoke_codex() {
        let dir = std::env::temp_dir().join(format!("ava-chat-smoke-codex-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut child = Command::new("codex")
            .arg("app-server")
            .current_dir(&dir)
            .env("PATH", crate::agents::program_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let mut sent_start = false;
        let (policy, sandbox) = codex_policy("on-request");
        let cwd = dir.to_string_lossy().into_owned();
        writeln!(
            stdin,
            "{}",
            json!({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": "ava_code", "title": "AVA Code", "version": "test"}}})
        )
        .unwrap();
        // Answers are read on this thread, so the next request goes out as the first one is answered.
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
                let _ = tx.send(parse_codex(&line));
            }
        });
        let mut thread = None;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        while thread.is_none() {
            let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) else {
                break;
            };
            let Ok(batch) = rx.recv_timeout(left) else { break };
            for incoming in batch {
                println!("{incoming:?}");
                if let Incoming::Rpc { id: 1, error: None, .. } = incoming
                    && !sent_start
                {
                    sent_start = true;
                    writeln!(stdin, "{}", json!({"method": "initialized"})).unwrap();
                    writeln!(
                        stdin,
                        "{}",
                        json!({"id": 2, "method": "thread/start", "params": {"cwd": cwd, "approvalPolicy": policy, "sandbox": sandbox}})
                    )
                    .unwrap();
                } else if let Incoming::Rpc {
                    id: 2,
                    result: Some(result),
                    ..
                } = incoming
                {
                    thread = text_of(result.pointer("/thread/id"));
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(thread.is_some_and(|t| !t.is_empty()), "no thread id came back");
    }
}
