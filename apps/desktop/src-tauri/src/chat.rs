//! Chats with agents: every agent AVA knows as a conversation in a tab, not a terminal. Each chat is one long-lived
//! child process spoken to over JSON lines (Claude Code's stream-json, Codex's app-server, and ACP, the Agent Client
//! Protocol, for OpenCode, Kilo, Cursor and Antigravity: `acp`). What the agent says becomes `ChatEvent`s for the page,
//! and they are kept in `chats/<id>.jsonl` so a chat comes back after a restart.

mod acp;

use crate::wsl::Command;
use crate::wsl::{Child, ChildStdin, Stdio};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

use crate::agents::{AgentKind, ChatProtocol};
use crate::logging::LogErr;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What a tool's output may weigh in a chat (and in its transcript).
const OUTPUT_CAP: usize = 4 * 1024;
/// Why a chat's Claude Code may not use its own question form: the question goes to AVA's inbox through `ask_user`.
const ASK_INSTEAD: &str = "AVA doesn't draw this form in a chat: ask with ask_user (AVA's ava-ask MCP server) instead \
                           (2–4 options per question); the user answers from AVA's inbox. If it answers status \
                           pending, read the answer later with ask_answer and its id.";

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
        /// Files sent with the message (absolute paths): images go to the model as images, the others by their path.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
    },
    Delta {
        text: String,
    },
    Message {
        text: String,
    },
    /// What the model thought before answering (Claude's thinking, Codex's reasoning summary).
    Thinking {
        text: String,
    },
    Tool {
        id: String,
        name: String,
        summary: String,
        status: ToolStatus,
        #[serde(default)]
        output: Option<String>,
        /// The whole input, as JSON (Claude Code) or the command (Codex), for the expanded call.
        #[serde(default)]
        input: Option<String>,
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
    /// The slash commands the agent knows, for the composer's completion. Not kept in the transcript.
    Commands {
        commands: Vec<SlashCommand>,
    },
    /// The models the agent offers, with their reasoning efforts, and the permission mode and effort it runs with
    /// when it says: for the composer's pickers. Not kept in the transcript.
    Models {
        models: Vec<ChatModel>,
        #[serde(default)]
        mode: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        /// The agent's own modes when it has some (an ACP agent's `build` and `plan`): the composer offers them instead
        /// of Claude Code's permission modes or Codex's approval settings.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        modes: Vec<ChatMode>,
        /// The model the session runs, when the agent says it here (an ACP agent after a change).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model: Option<String>,
    },
    /// The model, effort and mode the conversation last ran with, kept in the transcript each time one changes: a
    /// conversation opened again goes on with them rather than the configured defaults.
    Settings {
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        effort: Option<String>,
        #[serde(default)]
        mode: Option<String>,
    },
    /// How much of the model's context the conversation fills, in tokens, and how much it holds; either may come
    /// alone.
    Usage {
        #[serde(default)]
        used: Option<u64>,
        #[serde(default)]
        window: Option<u64>,
    },
}

/// A model the composer offers: `value` is what the agent takes (`opus`, `gpt-5-codex`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatModel {
    pub value: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// The reasoning efforts it takes (`low` … `max`); empty when it takes none.
    #[serde(default)]
    pub efforts: Vec<String>,
    #[serde(default)]
    pub default_effort: Option<String>,
    /// The full model id an alias stands for (`opus` is `claude-opus-5-5`), to know which one the chat runs.
    #[serde(default)]
    pub resolved: Option<String>,
}

/// A mode an ACP agent offers (OpenCode's `build` and `plan`, Cursor's `agent`, `plan` and `ask`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMode {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub detail: String,
}

/// A command the composer offers after `/`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommand {
    name: String,
    description: String,
    /// What it takes after its name, as the agent words it (`<file>`, `[low|high]`).
    #[serde(default)]
    hint: String,
    /// Where it comes from: `built-in`, `user`, `project`, a plugin, `skill`, `prompt`.
    #[serde(default)]
    source: String,
    /// What the composer gets instead of `/name ` (a Codex prompt's text, a Codex skill's `$name`).
    #[serde(default)]
    insert: Option<String>,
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
    /// An ACP agent's `session/request_permission`: its id, and the options it offers (`optionId`, `kind`).
    Acp { id: Value, options: Vec<(String, String)> },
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

pub(crate) fn cap(text: &str) -> String {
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
pub(crate) fn tool_summary(input: &Value) -> String {
    ["command", "file_path", "path", "pattern", "url", "query", "description"]
        .iter()
        .find_map(|key| input.get(key).and_then(Value::as_str))
        .map(|s| s.lines().next().unwrap_or_default().chars().take(200).collect())
        .unwrap_or_default()
}

/// A tool's whole input, as readable JSON.
pub(crate) fn tool_input(input: &Value) -> Option<String> {
    match input {
        Value::Null => None,
        Value::Object(map) if map.is_empty() => None,
        _ => serde_json::to_string_pretty(input).ok().map(|s| cap(&s)),
    }
}

/// The commands of Claude Code's answer to `initialize`: built-ins, the user's and the project's commands, skills,
/// plugins. Their descriptions end with where they come from (" (user)"), taken off into `source`.
fn claude_commands(response: &Value) -> Vec<SlashCommand> {
    response
        .get("commands")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let name = text_of(c.get("name"))?;
            let ending = text_of(c.get("descriptionEnding")).unwrap_or_default();
            let description = text_of(c.get("description")).unwrap_or_default();
            let description = description
                .strip_suffix(&ending)
                .unwrap_or(&description)
                .trim()
                .to_owned();
            let source = ending.trim().trim_start_matches('(').trim_end_matches(')').to_owned();
            let source = if !source.is_empty() {
                source
            } else if let Some((plugin, _)) = name.split_once(':') {
                plugin.to_owned()
            } else {
                String::new()
            };
            Some(SlashCommand {
                description,
                hint: text_of(c.get("argumentHint")).unwrap_or_default(),
                source,
                insert: None,
                name,
            })
        })
        .filter(|c| !c.name.starts_with("__"))
        .collect()
}

/// The models of Claude Code's answer to `initialize`, as its `/model` lists them.
fn claude_models(response: &Value) -> Vec<ChatModel> {
    response
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| {
            Some(ChatModel {
                value: text_of(m.get("value"))?,
                name: text_of(m.get("displayName")).unwrap_or_default(),
                description: text_of(m.get("description")).unwrap_or_default(),
                efforts: m
                    .get("supportedEffortLevels")
                    .and_then(Value::as_array)
                    .map(|levels| levels.iter().filter_map(Value::as_str).map(str::to_owned).collect())
                    .unwrap_or_default(),
                default_effort: None,
                resolved: text_of(m.get("resolvedModel")),
            })
        })
        .collect()
}

/// The models of Codex's `model/list`, without the hidden ones.
fn codex_models(result: &Value) -> Vec<ChatModel> {
    result
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|m| m.get("hidden").and_then(Value::as_bool) != Some(true))
        .filter_map(|m| {
            let value = text_of(m.get("model")).or_else(|| text_of(m.get("id")))?;
            Some(ChatModel {
                name: text_of(m.get("displayName")).unwrap_or_else(|| value.clone()),
                description: text_of(m.get("description")).unwrap_or_default(),
                efforts: m
                    .get("supportedReasoningEfforts")
                    .and_then(Value::as_array)
                    .map(|e| e.iter().filter_map(|o| text_of(o.get("reasoningEffort"))).collect())
                    .unwrap_or_default(),
                default_effort: text_of(m.get("defaultReasoningEffort")),
                resolved: Some(value.clone()),
                value,
            })
        })
        .collect()
}

/// The tokens of Claude's message usage: what the conversation fills of the context after it.
fn claude_used(usage: &Value) -> Option<u64> {
    let tokens = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
    usage.get("input_tokens")?;
    Some(
        tokens("input_tokens")
            + tokens("cache_creation_input_tokens")
            + tokens("cache_read_input_tokens")
            + tokens("output_tokens"),
    )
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
        // Forms AVA does not draw in a chat: a question goes to the inbox through ask_user, a plan into the conversation.
        if tool == "AskUserQuestion" || tool == "ExitPlanMode" {
            let message = if tool == "AskUserQuestion" {
                ASK_INSTEAD
            } else {
                "Ask the user in the chat instead."
            };
            return vec![Incoming::Write(claude_decision(
                request,
                json!({"behavior": "deny", "message": message, "toolUseID": tool_use_id}),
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
    if kind == "control_response" {
        let response = frame.get("response").unwrap_or(&Value::Null);
        if response.get("request_id").and_then(Value::as_str) == Some("ava-init")
            && let Some(body) = response.get("response")
        {
            return vec![
                Incoming::Event(ChatEvent::Commands {
                    commands: claude_commands(body),
                }),
                Incoming::Event(ChatEvent::Models {
                    models: claude_models(body),
                    mode: text_of(body.get("current_permission_mode")),
                    effort: None,
                    modes: Vec::new(),
                    model: None,
                }),
            ];
        }
        return Vec::new();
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
            if let Some(used) = frame.pointer("/message/usage").and_then(claude_used) {
                out.push(Incoming::Event(ChatEvent::Usage {
                    used: Some(used),
                    window: None,
                }));
            }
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
                    Some("thinking") => {
                        if let Some(text) = text_of(block.get("thinking")).filter(|t| !t.trim().is_empty()) {
                            out.push(Incoming::Event(ChatEvent::Thinking { text }));
                        }
                    }
                    Some("tool_use") => {
                        let input = block.get("input").unwrap_or(&Value::Null);
                        out.push(Incoming::Event(ChatEvent::Tool {
                            id: text_of(block.get("id")).unwrap_or_default(),
                            name: text_of(block.get("name")).unwrap_or_default(),
                            summary: tool_summary(input),
                            status: ToolStatus::Running,
                            output: None,
                            input: tool_input(input),
                        }));
                    }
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
                        input: None,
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
            let window = frame.get("modelUsage").and_then(Value::as_object).and_then(|models| {
                models
                    .values()
                    .filter_map(|m| m.get("contextWindow").and_then(Value::as_u64))
                    .max()
            });
            if window.is_some() {
                out.push(Incoming::Event(ChatEvent::Usage { used: None, window }));
            }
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
        "webSearch" => ("WebSearch".to_owned(), text_of(item.get("query")).unwrap_or_default()),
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
    let input = match item.get("type").and_then(Value::as_str) {
        Some("mcpToolCall") => item.get("arguments").and_then(tool_input),
        Some("fileChange") => item.get("changes").and_then(tool_input),
        _ => None,
    };
    Some(ChatEvent::Tool {
        id,
        name,
        summary,
        status,
        output: text_of(item.get("aggregatedOutput"))
            .filter(|o| !o.is_empty())
            .map(|o| cap(&o)),
        input: if finished { None } else { input },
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
            match item.get("type").and_then(Value::as_str) {
                Some("agentMessage") => text_of(item.get("text"))
                    .filter(|t| !t.trim().is_empty())
                    .map(|text| ChatEvent::Message { text }),
                // A review's findings arrive as the item that ends review mode.
                Some("exitedReviewMode") => text_of(item.get("review"))
                    .filter(|t| !t.trim().is_empty())
                    .map(|text| ChatEvent::Message { text }),
                Some("contextCompaction") => Some(ChatEvent::Notice {
                    text: "The conversation was compacted.".into(),
                }),
                Some("reasoning") => {
                    let parts = |key: &str| {
                        item.get(key)
                            .and_then(Value::as_array)
                            .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n"))
                            .unwrap_or_default()
                    };
                    let summary = parts("summary");
                    let text = if summary.trim().is_empty() {
                        parts("content")
                    } else {
                        summary
                    };
                    (!text.trim().is_empty()).then_some(ChatEvent::Thinking { text })
                }
                _ => codex_tool(item, true),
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
        "thread/tokenUsage/updated" => {
            let usage = params.get("tokenUsage").unwrap_or(&Value::Null);
            Some(ChatEvent::Usage {
                used: usage.pointer("/last/totalTokens").and_then(Value::as_u64),
                window: usage.get("modelContextWindow").and_then(Value::as_u64),
            })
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
    Skills,
    Models,
    /// ACP: `initialize`, then a session (`new`, or `resume`/`load` of the one given), a prompt, a setting changed.
    AcpInitialize,
    AcpSession {
        resumed: bool,
    },
    AcpPrompt,
    AcpConfigure,
    Other,
}

/// Codex's own commands that work over the app-server: AVA carries them out (see `chat_send`).
fn codex_builtins() -> Vec<SlashCommand> {
    [
        ("init", "Create an AGENTS.md file with instructions for Codex"),
        ("compact", "Summarize the conversation to free up context"),
        ("review", "Review the uncommitted changes"),
    ]
    .map(|(name, description)| SlashCommand {
        name: name.into(),
        description: description.into(),
        source: "built-in".into(),
        ..SlashCommand::default()
    })
    .to_vec()
}

/// What `/init` asks Codex, as its own command does.
const CODEX_INIT: &str = "Generate a file named AGENTS.md that serves as a contributor guide for this repository. \
Look at the project's structure, its build, test and lint commands, its coding style and naming conventions, and how \
commits and pull requests are written, then write a concise, well-organised guide (200 to 400 words) with a heading \
per topic. If an AGENTS.md exists, improve it instead.";

/// The user's Codex prompts (`$CODEX_HOME/prompts/*.md`): picked, their text fills the composer, as in Codex.
fn codex_prompts(codex_home: &std::path::Path) -> Vec<SlashCommand> {
    let Ok(entries) = std::fs::read_dir(codex_home.join("prompts")) else {
        return Vec::new();
    };
    let mut prompts: Vec<SlashCommand> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("md") {
                return None;
            }
            let name = path.file_stem()?.to_string_lossy().into_owned();
            let text = std::fs::read_to_string(&path).ok()?;
            let (front, body) = match text.strip_prefix("---\n").and_then(|rest| rest.split_once("\n---")) {
                Some((front, body)) => (front, body.trim_start_matches('-').trim_start()),
                None => ("", text.as_str()),
            };
            let field = |key: &str| {
                front
                    .lines()
                    .find_map(|l| l.strip_prefix(key)?.trim_start().strip_prefix(':'))
                    .map(|v| v.trim().trim_matches('"').to_owned())
            };
            let description = field("description")
                .or_else(|| body.lines().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_owned()))
                .unwrap_or_default();
            Some(SlashCommand {
                name: format!("prompts:{name}"),
                description,
                hint: field("argument-hint").unwrap_or_default(),
                source: "prompt".into(),
                insert: Some(body.trim().to_owned()),
            })
        })
        .collect();
    prompts.sort_by(|a, b| a.name.cmp(&b.name));
    prompts
}

/// Codex's skills from `skills/list`, offered as `$name` (how Codex mentions a skill); their paths, to send them.
fn codex_skills(result: &Value) -> (Vec<SlashCommand>, HashMap<String, String>) {
    let mut commands = Vec::new();
    let mut paths = HashMap::new();
    for skill in result
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.get("skills").and_then(Value::as_array))
        .flatten()
    {
        let Some(name) = text_of(skill.get("name")) else {
            continue;
        };
        if skill.get("enabled").and_then(Value::as_bool) == Some(false) || paths.contains_key(&name) {
            continue;
        }
        paths.insert(name.clone(), text_of(skill.get("path")).unwrap_or_default());
        commands.push(SlashCommand {
            description: text_of(skill.get("shortDescription"))
                .or_else(|| text_of(skill.get("description")))
                .unwrap_or_default(),
            source: "skill".into(),
            insert: Some(format!("${name} ")),
            name,
            ..SlashCommand::default()
        });
    }
    (commands, paths)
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
    /// Codex's skills by name: a `$name` in a message sends the skill with it.
    skills: HashMap<String, String>,
    /// What Claude's last message filled of the context, until its turn says how much the context holds.
    used: Option<u64>,
    /// Codex's reasoning effort, as its thread started.
    effort: Option<String>,
    /// The model, effort and permission mode picked in the chat: Codex takes them with each turn.
    picked: Picked,
    /// An ACP agent's conversation as it goes (chat/acp.rs).
    acp: acp::Acp,
    /// The model, effort and mode last kept in the transcript (`ChatEvent::Settings`).
    settings: Picked,
}

/// What the composer's pickers chose; `None` leaves the agent's own.
#[derive(Default, Clone, Debug, PartialEq)]
struct Picked {
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
}

struct Session {
    agent: AgentKind,
    /// The chat it is in: its transcript's name.
    chat: String,
    /// When something was last said in it (milliseconds), by the user or by AVA; 0 when nothing was since it started.
    said_at: AtomicU64,
    project: Option<String>,
    cwd: PathBuf,
    resume: Option<String>,
    policy: (&'static str, &'static str),
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    shared: Mutex<Shared>,
    /// The page that shows the chat: the one that opened it, or a pop-out window that took it over (`chat_attach`).
    events: Mutex<Channel<ChatEvent>>,
    log: PathBuf,
    closed: AtomicBool,
    /// The user's Codex prompts, read when the chat opened.
    prompts: Vec<SlashCommand>,
    /// ACP: AVA's MCP servers for the session (`mcpServers`), for an agent that got none in its own config.
    mcp: Vec<Value>,
    /// ACP: what an agent without a system prompt is told before its first message (AVA's rules, the lead's role).
    preamble: Option<String>,
}

impl Session {
    fn emit(&self, event: ChatEvent) {
        // Streamed text is in the reply that follows it, and the commands are asked again: only the rest is kept.
        // A usage without the context's size is not worth keeping: a later one has both.
        let passing = matches!(
            event,
            ChatEvent::Delta { .. }
                | ChatEvent::Commands { .. }
                | ChatEvent::Models { .. }
                | ChatEvent::Usage { window: None, .. }
        );
        if !passing {
            self.keep(&event);
        }
        match &event {
            ChatEvent::Ready { model, .. } => self.note_settings(model.clone(), None, None),
            ChatEvent::Models {
                model, effort, mode, ..
            } => self.note_settings(model.clone(), effort.clone(), mode.clone()),
            _ => {}
        }
        let _ = self.events.lock().unwrap_or_else(|e| e.into_inner()).send(event);
    }

    /// The model, effort or mode the conversation runs with now (a `None` leaves that one as it was): kept in the
    /// transcript when it changed, so the conversation opened again goes on with them.
    fn note_settings(&self, model: Option<String>, effort: Option<String>, mode: Option<String>) {
        let noted = {
            let mut shared = self.shared();
            let next = Picked {
                model: model
                    .filter(|m| !m.is_empty())
                    .or_else(|| shared.settings.model.clone()),
                effort: effort
                    .filter(|e| !e.is_empty())
                    .or_else(|| shared.settings.effort.clone()),
                mode: mode.filter(|m| !m.is_empty()).or_else(|| shared.settings.mode.clone()),
            };
            if next == shared.settings {
                return;
            }
            shared.settings = next.clone();
            next
        };
        self.keep(&ChatEvent::Settings {
            model: noted.model,
            effort: noted.effort,
            mode: noted.mode,
        });
    }

    /// Appends the event to the transcript, with the time it happened (`at`, milliseconds since the epoch).
    fn keep(&self, event: &ChatEvent) {
        let Ok(mut line) = serde_json::to_value(event) else {
            return;
        };
        line["at"] = json!(now_ms());
        if let Some(dir) = self.log.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&self.log) {
            writeln!(file, "{line}").log_err("could not write the chat's transcript");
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
        let mut line = json!({"id": id, "method": method, "params": params});
        if self.acp() {
            line["jsonrpc"] = json!("2.0");
        }
        self.write(&line)
    }

    /// Whether it speaks ACP (chat/acp.rs).
    fn acp(&self) -> bool {
        self.agent.chat_protocol() == ChatProtocol::Acp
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
                // Claude says what its messages fill, then at the turn's end what the context holds: together.
                let event = match event {
                    ChatEvent::Usage {
                        used: Some(used),
                        window: None,
                    } => {
                        self.shared().used = Some(used);
                        event
                    }
                    ChatEvent::Usage { used: None, window } => ChatEvent::Usage {
                        used: self.shared().used,
                        window,
                    },
                    event => event,
                };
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
                        {
                            let mut shared = self.shared();
                            shared.thread = Some(thread.clone());
                            shared.effort = result.and_then(|r| text_of(r.get("reasoningEffort")));
                        }
                        self.emit(ChatEvent::Ready {
                            conversation: thread,
                            model: result.and_then(|r| text_of(r.get("model"))),
                        });
                        let mut commands = codex_builtins();
                        commands.extend(self.prompts.iter().cloned());
                        self.emit(ChatEvent::Commands { commands });
                        let _ = self.request(
                            "skills/list",
                            &json!({"cwds": [self.cwd.to_string_lossy()]}),
                            Rpc::Skills,
                        );
                        let _ = self.request("model/list", &json!({}), Rpc::Models);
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
            Rpc::Skills => {
                let (skills, paths) = result.map(codex_skills).unwrap_or_default();
                self.shared().skills = paths;
                let mut commands = codex_builtins();
                commands.extend(self.prompts.iter().cloned());
                commands.extend(skills);
                self.emit(ChatEvent::Commands { commands });
            }
            Rpc::Models => {
                let effort = self.shared().effort.clone();
                self.emit(ChatEvent::Models {
                    models: result.map(codex_models).unwrap_or_default(),
                    mode: None,
                    effort,
                    modes: Vec::new(),
                    model: None,
                });
            }
            Rpc::AcpInitialize | Rpc::AcpSession { .. } | Rpc::AcpPrompt | Rpc::AcpConfigure => {
                self.acp_answered(purpose, result, error);
            }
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
        Pending::Acp { id, options } => acp::decision(id, options, allow, always),
    }
}

#[derive(Default)]
pub struct Chats {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Arc<Session>>>,
}

impl Chats {
    /// The open chat `chat`, and when something was last said in it since it started.
    pub(crate) fn by_chat(&self, chat: &str) -> Option<(u32, Option<u64>)> {
        let open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        open.iter().find(|(_, s)| s.chat == chat).map(|(id, s)| {
            let said = s.said_at.load(Ordering::Relaxed);
            (*id, (said > 0).then_some(said))
        })
    }

    fn get(&self, id: u32) -> Result<Arc<Session>> {
        self.open
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| "This chat has closed.".to_owned())
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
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
/// takes (Claude Code) or ignored (Codex picks its own). Events arrive on `events`. Without a project it is Home's chat:
/// the lead, the user's agent across every project, in `workspace` or the home folder, on `account` when given.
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
    model: Option<String>,
    effort: Option<String>,
    events: Channel<ChatEvent>,
    ticket: Option<u64>,
    account: Option<String>,
    default_mode: Option<String>,
) -> Result<u32> {
    let protocol = agent.chat_protocol();
    let log = log_path(&app, &chat_id)?;
    let cwd = match workspace
        .filter(|w| !w.is_empty())
        .map(PathBuf::from)
        .filter(|w| w.is_dir())
    {
        Some(workspace) => workspace,
        None if project_id.is_empty() => crate::agents::home(),
        None => crate::files::root(&store, &project_id)?,
    };
    let conversation = conversation.filter(|c| !c.is_empty());
    let resume = resume.unwrap_or(false);
    // A conversation opened again goes on with the model, effort and mode it last ran with, unless the composer says.
    let last = if resume && conversation.is_some() {
        last_settings(&std::fs::read_to_string(&log).unwrap_or_default())
    } else {
        Picked::default()
    };
    let model = model.filter(|m| !m.is_empty()).or(last.model);
    let effort = effort.filter(|e| !e.is_empty()).or(last.effort);
    let mode = mode
        .filter(|m| !m.is_empty())
        .or(last.mode)
        .or(default_mode.filter(|m| !m.is_empty()))
        .unwrap_or_default();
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
            if let Some(model) = model.as_ref().filter(|m| !m.is_empty() && *m != "default") {
                extra.extend(["--model".into(), model.clone()]);
            }
            if let Some(effort) = effort.as_ref().filter(|e| !e.is_empty()) {
                extra.extend(["--effort".into(), effort.clone()]);
            }
            match (&conversation, resume) {
                (Some(id), true) => extra.extend(["--resume".into(), id.clone()]),
                (Some(id), false) => extra.extend(["--session-id".into(), id.clone()]),
                (None, _) => extra.extend(["--session-id".into(), uuid::Uuid::new_v4().to_string()]),
            }
            extra
        }
        AgentKind::Codex => vec!["app-server".into()],
        // ACP: the model, effort and mode are the session's settings, set once it has started (chat/acp.rs).
        _ => vec!["acp".into()],
    };
    let member = project_id.is_empty().then_some(crate::bots::LEAD);
    let account = account.filter(|a| !a.is_empty());
    let launch = crate::terminal::agent_command_as(
        &app,
        &store,
        &project_id,
        agent,
        member,
        extra.clone(),
        ticket,
        account.as_deref(),
        crate::asks::Seat::Chat,
    )?;
    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args)
        .current_dir(&cwd)
        .env("PATH", crate::agents::program_path())
        .env_remove("NO_COLOR")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // A group of its own, ended whole (`end`): a CLI that is a wrapper (Kilo's node launcher) or that starts helpers
    // (Cursor's worker server) leaves nothing running when the chat closes.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    crate::terminal::apply_env(
        &mut command,
        launch.env.iter().chain(&crate::isolation::env_for(&store, &cwd)),
    );
    let mut child = command
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", agent.name()))?;
    let stdin = child.stdin.take().ok_or("No input to the agent.")?;
    let stdout = child.stdout.take().ok_or("No output from the agent.")?;
    let stderr = child.stderr.take().ok_or("No error output from the agent.")?;

    let session = Arc::new(Session {
        agent,
        chat: chat_id.clone(),
        said_at: AtomicU64::new(0),
        project: Some(project_id.clone()).filter(|p| !p.is_empty()),
        cwd: cwd.clone(),
        resume: if resume && agent != AgentKind::Claude {
            conversation.clone()
        } else {
            None
        },
        policy: codex_policy(&mode),
        stdin: Mutex::new(stdin),
        child: Mutex::new(child),
        shared: Mutex::new(Shared {
            // Codex takes the chat's model and effort with each turn, an ACP agent once its session has started;
            // Claude Code had them as flags.
            picked: Picked {
                model: model
                    .filter(|_| agent != AgentKind::Claude)
                    .or_else(|| acp::default_model(&store, &project_id, agent)),
                effort: effort.filter(|_| agent != AgentKind::Claude),
                mode: Some(mode.clone()).filter(|m| protocol == ChatProtocol::Acp && !m.is_empty()),
            },
            ..Shared::default()
        }),
        events: Mutex::new(events),
        log,
        closed: AtomicBool::new(false),
        prompts: if agent == AgentKind::Codex {
            let home = launch
                .env
                .iter()
                .find(|(variable, _)| variable == "CODEX_HOME")
                .and_then(|(_, value)| value.clone())
                .map_or_else(|| crate::agents::home().join(".codex"), PathBuf::from);
            codex_prompts(&home)
        } else {
            Vec::new()
        },
        mcp: if protocol == ChatProtocol::Acp {
            let vault = app
                .try_state::<crate::user_settings::SettingsPath>()
                .is_some_and(|s| crate::memory::vault(&s.0).is_some());
            acp::mcp_servers(&store, &project_id, agent, member, vault)
        } else {
            Vec::new()
        },
        preamble: (protocol == ChatProtocol::Acp && !resume)
            .then(|| acp::preamble(&store, &project_id, agent, member))
            .flatten(),
    });
    let id = chats.next.fetch_add(1, Ordering::Relaxed) + 1;
    chats
        .open
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, session.clone());

    // Claude Code's conversation is known before its first line: the id it was given, or the one it resumes.
    let named = extra
        .iter()
        .skip_while(|a| *a != "--resume" && *a != "--session-id")
        .nth(1)
        .cloned();
    match agent {
        AgentKind::Claude => {
            let _ = session.write(&json!({
                "type": "control_request",
                "request_id": "ava-init",
                "request": {"subtype": "initialize"},
            }));
            session.emit(ChatEvent::Ready {
                conversation: named.clone().unwrap_or_default(),
                model: None,
            });
            if let Some(text) = notice.filter(|n| !n.is_empty()) {
                session.emit(ChatEvent::Notice { text });
            }
        }
        AgentKind::Codex => {
            let _ = session.request(
                "initialize",
                &json!({"clientInfo": {"name": "ava_code", "title": "AVA Code", "version": env!("CARGO_PKG_VERSION")}}),
                Rpc::Initialize,
            );
        }
        _ => {
            if let Some(text) = notice.filter(|n| !n.is_empty()) {
                session.emit(ChatEvent::Notice { text });
            }
            session.acp_start();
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
        project_id: Some(project_id.clone()).filter(|p| !p.is_empty()),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        runtime: Some(agent),
        kind: "started".into(),
        ..Default::default()
    };
    crate::events::record(&app, started.clone());

    // What is needed to pick the chat up again after a usage limit (limit_resume.rs); Home's chat is in no project.
    let limit_account = (!project_id.is_empty())
        .then(|| crate::agents::account_id_for(&store, agent, account.as_deref(), Some(&project_id)));
    std::thread::spawn(move || {
        // The limit message the agent said in this turn, if any: it is what stopped it once the turn ends.
        let mut limit: Option<String> = None;
        for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
            let parsed = match protocol {
                ChatProtocol::StreamJson => parse_claude(&line),
                ChatProtocol::AppServer => parse_codex(&line),
                ChatProtocol::Acp => session.shared().acp.read(&line),
            };
            for incoming in parsed {
                let hit = match &incoming {
                    Incoming::Event(event) => limit_in(event, &mut limit),
                    _ => None,
                };
                session.handle(incoming);
                if let (Some(message), Some(account)) = (hit, &limit_account) {
                    let conversation = match protocol {
                        ChatProtocol::AppServer => session.shared().thread.clone(),
                        ChatProtocol::Acp => session.shared().acp.session.clone(),
                        ChatProtocol::StreamJson => named.clone(),
                    };
                    let seat = crate::limit_resume::Seat::Chat {
                        chat: session.chat.clone(),
                        conversation,
                    };
                    let hit = crate::limits::Hit {
                        project_id: started.project_id.clone(),
                        cwd: cwd.to_string_lossy().into_owned(),
                        runtime: agent,
                        member: None,
                        account: Some(account.clone()),
                        message,
                    };
                    crate::limits::record_stop(&app, hit, seat, false);
                }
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
                end(&mut child);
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

/// The image types a model reads, by extension.
pub(crate) fn image_type(path: &str) -> Option<&'static str> {
    let extension = path.rsplit('.').next()?.to_ascii_lowercase();
    match extension.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// The message with the attachments that are not images named after it: the agent reads them by their path.
pub(crate) fn with_files(text: &str, attachments: &[String]) -> String {
    let files: Vec<&String> = attachments.iter().filter(|a| image_type(a).is_none()).collect();
    if files.is_empty() {
        return text.to_owned();
    }
    let list = files.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n");
    format!("{text}\n\nAttached files:\n{list}").trim_start().to_owned()
}

/// The usage limit that ended a turn, from the chat's events: its error, or the message (a single line) it ends on,
/// kept in `said` until the turn does.
fn limit_in(event: &ChatEvent, said: &mut Option<String>) -> Option<String> {
    match event {
        ChatEvent::Message { text } | ChatEvent::Notice { text } => {
            *said = (text.trim().lines().count() == 1)
                .then(|| crate::limits::detect(text))
                .flatten();
            None
        }
        ChatEvent::TurnEnd { error, .. } => {
            let said = said.take();
            error.as_deref().and_then(crate::limits::detect).or(said)
        }
        _ => None,
    }
}

/// The user says something, with files. (The page queues what is said while a turn runs.)
#[tauri::command]
pub fn chat_send(
    app: AppHandle,
    chats: State<'_, Chats>,
    id: u32,
    text: String,
    attachments: Option<Vec<String>>,
) -> Result<()> {
    use base64::Engine as _;
    let session = chats.get(id)?;
    let attachments = attachments.unwrap_or_default();
    let said = with_files(&text, &attachments);
    if session.agent == AgentKind::Claude {
        let mut content = vec![json!({"type": "text", "text": said})];
        for path in &attachments {
            let Some(media) = image_type(path) else { continue };
            let bytes = std::fs::read(path).map_err(|e| format!("Could not read {path}: {e}"))?;
            content.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": media,
                    "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                },
            }));
        }
        session.write(&json!({
            "type": "user",
            "message": {"role": "user", "content": content},
        }))?;
    } else if session.acp() {
        session.acp_prompt(&text, &attachments)?;
    } else {
        let thread = session.shared().thread.clone().ok_or("The chat is not ready yet.")?;
        // Codex's TUI carries out its own commands; over the app-server, AVA does.
        match text.trim() {
            "/compact" => session.request("thread/compact/start", &json!({"threadId": thread}), Rpc::TurnStart)?,
            "/review" => session.request(
                "review/start",
                &json!({"threadId": thread, "target": {"type": "uncommittedChanges"}}),
                Rpc::TurnStart,
            )?,
            typed => {
                let said = if typed == "/init" { CODEX_INIT } else { said.as_str() };
                let mut input = vec![json!({"type": "text", "text": said})];
                input.extend(codex_skill_inputs(said, &session.shared().skills));
                input.extend(
                    attachments
                        .iter()
                        .filter(|a| image_type(a).is_some())
                        .map(|path| json!({"type": "localImage", "path": path})),
                );
                let mut params = json!({"threadId": thread, "input": input});
                codex_overrides(&mut params, &session.shared().picked);
                session.request("turn/start", &params, Rpc::TurnStart)?;
            }
        }
    }
    session.said_at.store(now_ms(), Ordering::Relaxed);
    // OpenCode's and Kilo's events plugin says so for them (opencode/).
    if session.agent == AgentKind::Codex || (session.acp() && !session.agent.opencode_family()) {
        // Claude Code's hooks say it was prompted; Codex's chat has none, and its folder would stay limited.
        crate::events::record(
            &app,
            crate::events::NewEvent {
                project_id: session.project.clone(),
                cwd: Some(session.cwd.to_string_lossy().into_owned()),
                runtime: Some(session.agent),
                kind: "prompt".into(),
                detail: Some(text.lines().next().unwrap_or_default().chars().take(120).collect()),
                ..Default::default()
            },
        );
    }
    session.emit(ChatEvent::User { text, attachments });
    Ok(())
}

/// What the chat picked, as overrides of a Codex turn (they hold for the turns after it too).
fn codex_overrides(params: &mut Value, picked: &Picked) {
    if let Some(model) = &picked.model {
        params["model"] = json!(model);
    }
    if let Some(effort) = &picked.effort {
        params["effort"] = json!(effort);
    }
    if let Some(mode) = &picked.mode {
        let (approval, sandbox) = codex_policy(mode);
        params["approvalPolicy"] = json!(approval);
        params["sandboxPolicy"] = if sandbox == "danger-full-access" {
            json!({"type": "dangerFullAccess"})
        } else {
            json!({"type": "workspaceWrite", "writableRoots": [], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false})
        };
    }
}

/// The composer's pickers changed the model, the effort or the permission mode: Claude Code takes them at once,
/// Codex with its next turn. A `None` leaves that one as it is.
#[tauri::command]
pub fn chat_configure(
    chats: State<'_, Chats>,
    id: u32,
    model: Option<String>,
    effort: Option<String>,
    mode: Option<String>,
) -> Result<()> {
    let session = chats.get(id)?;
    // What the agent does not echo back (Claude Code's model, Codex's next turn) is kept as it was picked.
    session.note_settings(model.clone(), effort.clone(), mode.clone());
    if session.acp() {
        return session.acp_configure(model, effort, mode);
    }
    if session.agent != AgentKind::Claude {
        let mut shared = session.shared();
        shared.picked.model = model.or(shared.picked.model.take());
        shared.picked.effort = effort.or(shared.picked.effort.take());
        shared.picked.mode = mode.or(shared.picked.mode.take());
        return Ok(());
    }
    let requests = [
        model.map(|model| json!({"subtype": "set_model", "model": model})),
        effort.map(|effort| json!({"subtype": "apply_flag_settings", "settings": {"effortLevel": effort}})),
        mode.map(|mode| json!({"subtype": "set_permission_mode", "mode": mode})),
    ];
    for request in requests.into_iter().flatten() {
        let n = {
            let mut shared = session.shared();
            shared.interrupts += 1;
            shared.interrupts
        };
        session.write(&json!({
            "type": "control_request",
            "request_id": format!("ava-set-{n}"),
            "request": request,
        }))?;
    }
    Ok(())
}

/// A file dropped or pasted in the composer, kept in a temporary folder: its path, to send with the message.
#[tauri::command]
pub fn chat_stage_file(request: tauri::ipc::Request<'_>) -> Result<String> {
    crate::terminal::stage_file(&request).map(|path| path.to_string_lossy().into_owned())
}

/// This Mac's name as its owner gave it (`Mac mini de Théo`), for the composer's footer.
#[tauri::command]
pub async fn machine_name() -> Result<String> {
    crate::github::blocking(|| {
        let run = |program: &str, args: &[&str]| {
            Command::new(program)
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
                .filter(|name| !name.is_empty())
        };
        run("scutil", &["--get", "ComputerName"])
            .or_else(|| run("hostname", &["-s"]))
            .ok_or_else(|| "No name for this Mac.".to_owned())
    })
    .await
}

/// The skills a Codex message names with `$name`, as inputs of their own (how Codex's TUI sends them).
fn codex_skill_inputs(text: &str, skills: &HashMap<String, String>) -> Vec<Value> {
    let mut named: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '.' | ';' | ')' | '('))
        .filter_map(|word| word.strip_prefix('$'))
        .filter(|name| skills.contains_key(*name))
        .collect();
    named.dedup();
    named
        .into_iter()
        .map(|name| json!({"type": "skill", "name": name, "path": skills[name]}))
        .collect()
}

/// A process the chat's agent runs, for the side panel.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatProcess {
    pid: u32,
    command: String,
    /// Percent of one core.
    cpu: f64,
    /// Resident memory in bytes.
    memory: u64,
    /// Seconds since it started.
    elapsed: u64,
    /// 0 for the agent, 1 for what it started, and so on.
    depth: usize,
}

/// The chat's agent and everything it started, parents before children.
#[tauri::command]
pub async fn chat_processes(chats: State<'_, Chats>, id: u32) -> Result<Vec<ChatProcess>> {
    let root = chats.get(id)?.child.lock().unwrap_or_else(|e| e.into_inner()).id();
    tauri::async_runtime::spawn_blocking(move || process_tree(root, crate::status::processes()))
        .await
        .map_err(|e| e.to_string())
}

fn process_tree(root: u32, procs: Vec<crate::status::Proc>) -> Vec<ChatProcess> {
    let mut children: HashMap<u32, Vec<&crate::status::Proc>> = HashMap::new();
    for p in &procs {
        if p.pid != p.ppid {
            children.entry(p.ppid).or_default().push(p);
        }
    }
    let mut out = Vec::new();
    let mut stack: Vec<(&crate::status::Proc, usize)> =
        procs.iter().filter(|p| p.pid == root).map(|p| (p, 0)).collect();
    while let Some((p, depth)) = stack.pop() {
        if out.len() >= 200 {
            break;
        }
        out.push(ChatProcess {
            pid: p.pid,
            command: p.command.clone(),
            cpu: p.cpu,
            memory: p.rss_kb * 1024,
            elapsed: p.elapsed,
            depth,
        });
        if let Some(kids) = children.get(&p.pid) {
            stack.extend(kids.iter().rev().map(|k| (*k, depth + 1)));
        }
    }
    out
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
    } else if session.acp() {
        session.acp_cancel()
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

/// Sends the chat's events to another page from now on: a pop-out window that shows it, or the main window when it
/// comes back. What was said before is in the chat's transcript (`chat_history`); the agent keeps running.
#[tauri::command]
pub fn chat_attach(chats: State<'_, Chats>, id: u32, events: Channel<ChatEvent>) -> Result<()> {
    let session = chats.get(id)?;
    *session.events.lock().unwrap_or_else(|e| e.into_inner()) = events;
    Ok(())
}

/// Ends the chat's process, and answers once it has gone: a conversation must not run twice.
#[tauri::command]
pub fn chat_close(chats: State<'_, Chats>, id: u32) -> Result<()> {
    let session = chats.open.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(session) = session {
        session.closed.store(true, Ordering::Relaxed);
        let mut child = session.child.lock().unwrap_or_else(|e| e.into_inner());
        end(&mut child);
        let _ = child.wait();
    }
    Ok(())
}

/// Ends a chat's process and every one it started: its process group (made at spawn), or its tree on Windows.
fn end(child: &mut Child) {
    #[cfg(unix)]
    if let Ok(pid) = i32::try_from(child.id())
        && pid > 0
    {
        // SAFETY: `kill` with a negative pid signals the process group the chat's child leads (`process_group(0)` at
        // spawn); it touches no memory of ours, and a group already gone is an error we ignore.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }
    #[cfg(windows)]
    crate::wsl::kill_tree(child.id());
    let _ = child.kill();
}

/// What a chat has said so far, from its transcript: events with the time they happened (`at`), when known. A chat
/// with no transcript yet that continues a Claude Code conversation (begun in a terminal) starts from that
/// conversation's own log, so what was said there shows.
#[tauri::command]
pub fn chat_history(
    app: AppHandle,
    store: State<'_, Store>,
    chat_id: String,
    project_id: Option<String>,
    agent: Option<AgentKind>,
    conversation: Option<String>,
) -> Result<Vec<Value>> {
    let path = log_path(&app, &chat_id)?;
    if let Ok(text) = std::fs::read_to_string(&path)
        && !text.trim().is_empty()
    {
        return Ok(text.lines().filter_map(history_line).collect());
    }
    let (Some(AgentKind::Claude), Some(conversation)) = (agent, conversation) else {
        return Ok(Vec::new());
    };
    let Some(log) = claude_log(&store, project_id.as_deref(), &conversation) else {
        return Ok(Vec::new());
    };
    let events = claude_import(&std::fs::read_to_string(log).unwrap_or_default());
    if !events.is_empty() {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let lines: String = events.iter().map(|e| format!("{e}\n")).collect();
        std::fs::write(&path, lines).log_err("could not keep the imported conversation");
    }
    Ok(events)
}

/// Where Claude Code keeps a conversation (`<config>/projects/<folder>/<id>.jsonl`), in the project's account or the
/// default one.
fn claude_log(store: &Store, project_id: Option<&str>, conversation: &str) -> Option<PathBuf> {
    if conversation.is_empty() || !conversation.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return None;
    }
    let mut dirs: Vec<PathBuf> = crate::agents::launch_for(store, AgentKind::Claude, project_id)
        .ok()
        .and_then(|(_, env)| {
            env.into_iter()
                .find(|(variable, _)| variable == "CLAUDE_CONFIG_DIR")
                .and_then(|(_, value)| value.map(PathBuf::from))
        })
        .into_iter()
        .collect();
    dirs.push(crate::agents::home().join(".claude"));
    let file = format!("{conversation}.jsonl");
    dirs.iter().find_map(|dir| {
        std::fs::read_dir(dir.join("projects"))
            .ok()?
            .flatten()
            .map(|entry| entry.path().join(&file))
            .find(|path| path.is_file())
    })
}

/// What the user typed in a Claude Code log line, as the chat shows it: a slash command as `/name args`; nothing for
/// what Claude Code adds itself (tool results, reminders, notifications, interruptions, summaries).
fn claude_user_text(frame: &Value) -> Option<String> {
    if frame.get("isMeta").and_then(Value::as_bool) == Some(true)
        || frame.get("isCompactSummary").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let content = frame.pointer("/message/content")?;
    let text = match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => {
            if blocks
                .iter()
                .any(|b| b.get("type").and_then(Value::as_str) != Some("text"))
            {
                return None;
            }
            blocks
                .iter()
                .filter_map(|b| text_of(b.get("text")))
                .collect::<Vec<_>>()
                .join("\n")
        }
        _ => return None,
    };
    let text = text.trim();
    let tag = |name: &str| {
        let open = format!("<{name}>");
        let start = text.find(&open)? + open.len();
        let end = text[start..].find(&format!("</{name}>"))? + start;
        Some(text[start..end].trim().to_owned())
    };
    if let Some(command) = tag("command-name") {
        let args = tag("command-args").unwrap_or_default();
        return Some(format!("{command} {args}").trim().to_owned());
    }
    let added = ["<", "[Request interrupted", "Caveat:"];
    (!text.is_empty() && !added.iter().any(|a| text.starts_with(a))).then(|| text.to_owned())
}

/// A Claude Code conversation's log as chat events, each with its time: the user's messages, what the agent said,
/// thought and ran, a turn's end before each new message. A subagent's lines stay out, as in a chat.
fn claude_import(text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let mut turn = false;
    let mut push = |event: ChatEvent, at: Option<i64>| {
        if let Ok(mut value) = serde_json::to_value(event) {
            if let Some(at) = at {
                value["at"] = json!(at);
            }
            out.push(value);
        }
    };
    let end = || ChatEvent::TurnEnd {
        error: None,
        cost: None,
    };
    for line in text.lines() {
        let Ok(frame) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if frame.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let at = frame
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| t.timestamp_millis());
        match frame.get("type").and_then(Value::as_str) {
            Some("user") => {
                if let Some(text) = claude_user_text(&frame) {
                    if turn {
                        push(end(), at);
                    }
                    turn = false;
                    push(
                        ChatEvent::User {
                            text,
                            attachments: Vec::new(),
                        },
                        at,
                    );
                    continue;
                }
            }
            Some("assistant") => turn = true,
            _ => continue,
        }
        for incoming in parse_claude(line) {
            if let Incoming::Event(event) = incoming
                && !matches!(event, ChatEvent::Usage { .. })
            {
                push(event, at);
            }
        }
    }
    if turn {
        push(end(), None);
    }
    out
}

/// The model, effort and mode a transcript last noted (`ChatEvent::Settings`), else the model its agent said it ran.
fn last_settings(transcript: &str) -> Picked {
    let mut model = None;
    for line in transcript.lines().rev() {
        if !line.contains("\"settings\"") && !line.contains("\"ready\"") {
            continue;
        }
        match serde_json::from_str::<ChatEvent>(line) {
            Ok(ChatEvent::Settings { model, effort, mode }) => return Picked { model, effort, mode },
            Ok(ChatEvent::Ready { model: Some(said), .. }) if model.is_none() => model = Some(said),
            _ => {}
        }
    }
    Picked {
        model,
        ..Picked::default()
    }
}

/// A transcript line the page can read: a known event, its `at` kept.
fn history_line(line: &str) -> Option<Value> {
    let value = serde_json::from_str::<Value>(line).ok()?;
    serde_json::from_value::<ChatEvent>(value.clone()).ok()?;
    Some(value)
}

/// A file this chat's agent read or wrote, read only: how the chat's side panel shows one outside the project's folder.
/// Any other path is refused, so the page cannot read the disk through it.
#[tauri::command]
pub async fn chat_file(app: AppHandle, chat_id: String, path: String) -> Result<crate::code::FileContent> {
    let log = log_path(&app, &chat_id)?;
    crate::github::blocking(move || {
        let transcript = std::fs::read_to_string(log).unwrap_or_default();
        if !touched(&transcript, &path) {
            return Err(format!(
                "{path} is outside the project's folder, and this chat's agent did not open it. Add its repository to \
                 the project to work on it here."
            ));
        }
        crate::code::read_content(std::path::Path::new(&path), &path)
    })
    .await
}

/// Whether the transcript has the agent reading or writing that file (an absolute path, as the tool was given it).
fn touched(transcript: &str, path: &str) -> bool {
    let file = std::path::Path::new(path);
    let plain = file.components().all(|c| !matches!(c, std::path::Component::ParentDir));
    file.is_absolute()
        && plain
        && transcript
            .lines()
            .filter_map(|line| serde_json::from_str::<ChatEvent>(line).ok())
            .any(|event| match event {
                ChatEvent::Tool { name, summary, .. } => summary == path && file_tool(&name),
                _ => false,
            })
}

/// A tool that reads or writes a file (Read, Edit, Write, MultiEdit, NotebookEdit, Codex's file changes).
fn file_tool(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(name.as_str(), "read" | "view" | "cat" | "read_file")
        || ["edit", "write", "patch", "notebook"].iter().any(|k| name.contains(k))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chat's CLI may be a wrapper around the real program (Kilo's node launcher) or start helpers (Cursor's worker
    /// server): closing the chat ends them too, not only the process AVA started.
    #[cfg(unix)]
    #[test]
    fn closing_a_chat_ends_what_its_process_started() {
        use std::io::BufRead as _;
        let mut command = Command::new("sh");
        command
            .args(["-c", "sleep 30 & echo $!; wait"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command.spawn().unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let helper: i32 = line.trim().parse().unwrap();
        end(&mut child);
        let _ = child.wait();
        let gone = (0..40).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(50));
            // SAFETY: signal 0 only asks whether the process exists.
            let alive = unsafe { libc::kill(helper, 0) } == 0;
            !alive
        });
        assert!(gone, "the helper outlived the chat");
    }

    #[test]
    fn opens_only_the_files_the_agent_touched() {
        let tool = |name: &str, summary: &str| {
            serde_json::to_string(&ChatEvent::Tool {
                id: "t".into(),
                name: name.into(),
                summary: summary.into(),
                status: ToolStatus::Done,
                output: None,
                input: None,
            })
            .unwrap()
        };
        let transcript = [
            tool("Edit", "/Users/jules/ui-lib/src/Button.tsx"),
            tool("Read", "/Users/jules/ui-lib/package.json"),
            tool("Bash", "/Users/jules/secrets.sh"),
        ]
        .join("\n");
        assert!(touched(&transcript, "/Users/jules/ui-lib/src/Button.tsx"));
        assert!(touched(&transcript, "/Users/jules/ui-lib/package.json"));
        assert!(!touched(&transcript, "/Users/jules/secrets.sh"));
        assert!(!touched(&transcript, "/Users/jules/ui-lib/README.md"));
        assert!(!touched(&transcript, "src/Button.tsx"));
    }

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
                    output: None,
                    input: Some("{\n  \"command\": \"ls\\nmore\"\n}".into())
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
                output: Some("out".into()),
                input: None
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
        assert_eq!(line.pointer("/response/response/message"), Some(&json!(ASK_INSTEAD)));
        assert!(ASK_INSTEAD.contains("ask_user"), "{ASK_INSTEAD}");
        let plan = r#"{"type":"control_request","request_id":"r4","request":{"subtype":"can_use_tool","tool_name":"ExitPlanMode","input":{},"tool_use_id":"tu"}}"#;
        let [Incoming::Write(line)] = &parse_claude(plan)[..] else {
            panic!("a denial");
        };
        assert_eq!(
            line.pointer("/response/response/message"),
            Some(&json!("Ask the user in the chat instead."))
        );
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
                output: Some("/x\n".into()),
                input: None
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
        let reasoning = r#"{"method":"item/completed","params":{"item":{"type":"reasoning","id":"r","summary":["Look at **invoice.ts**"],"content":[]}}}"#;
        assert_eq!(
            events(parse_codex(reasoning)),
            vec![ChatEvent::Thinking {
                text: "Look at **invoice.ts**".into()
            }]
        );
        let review = r#"{"method":"item/completed","params":{"item":{"type":"exitedReviewMode","id":"v","review":"No issues."}}}"#;
        assert_eq!(
            events(parse_codex(review)),
            vec![ChatEvent::Message {
                text: "No issues.".into()
            }]
        );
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
    fn claude_thinking_and_commands() {
        let thinking = r#"{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"Where is the total?"}]},"parent_tool_use_id":null}"#;
        assert_eq!(
            events(parse_claude(thinking)),
            vec![ChatEvent::Thinking {
                text: "Where is the total?".into()
            }]
        );
        let init = r#"{"type":"control_response","response":{"subtype":"success","request_id":"ava-init","response":{"commands":[
            {"name":"compact","description":"Free up context","argumentHint":"<instructions>"},
            {"name":"ava-board","description":"Keep the board in step. (user)","argumentHint":"","descriptionEnding":" (user)"},
            {"name":"stripe:test-cards","description":"(stripe) Test cards","argumentHint":"[scenario]"},
            {"name":"__internal","description":"x"}],"pid":42,"current_permission_mode":"auto",
            "models":[{"value":"opus","resolvedModel":"claude-opus-5-5","displayName":"Opus 5.5","description":"For complex work","supportedEffortLevels":["low","high"]}]}}}"#;
        let [ChatEvent::Commands { commands }, ChatEvent::Models { models, mode, .. }] =
            &events(parse_claude(init))[..]
        else {
            panic!("commands and models");
        };
        assert_eq!(mode.as_deref(), Some("auto"));
        assert_eq!(
            models
                .first()
                .map(|m| (m.value.as_str(), m.resolved.as_deref(), m.efforts.len())),
            Some(("opus", Some("claude-opus-5-5"), 2))
        );
        assert_eq!(
            commands
                .iter()
                .map(|c| (
                    c.name.as_str(),
                    c.description.as_str(),
                    c.hint.as_str(),
                    c.source.as_str()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("compact", "Free up context", "<instructions>", ""),
                ("ava-board", "Keep the board in step.", "", "user"),
                ("stripe:test-cards", "(stripe) Test cards", "[scenario]", "stripe"),
            ]
        );
        let other = r#"{"type":"control_response","response":{"subtype":"success","request_id":"ava-int-1"}}"#;
        assert!(parse_claude(other).is_empty());
    }

    #[test]
    fn codex_prompts_skills_and_builtins() {
        let home = std::env::temp_dir().join(format!("ava-codex-prompts-{}", std::process::id()));
        let prompts = home.join("prompts");
        let _ = std::fs::create_dir_all(&prompts);
        let _ = std::fs::write(
            prompts.join("ship.md"),
            "---\ndescription: \"Ship the branch\"\nargument-hint: [branch]\n---\nPush $1 and open a PR.\n",
        );
        let _ = std::fs::write(prompts.join("plain.md"), "\nTidy the imports.\n");
        let _ = std::fs::write(prompts.join("notes.txt"), "not a prompt");
        let found = codex_prompts(&home);
        let _ = std::fs::remove_dir_all(&home);
        assert_eq!(
            found
                .iter()
                .map(|c| (
                    c.name.as_str(),
                    c.description.as_str(),
                    c.hint.as_str(),
                    c.insert.as_deref()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("prompts:plain", "Tidy the imports.", "", Some("Tidy the imports.")),
                (
                    "prompts:ship",
                    "Ship the branch",
                    "[branch]",
                    Some("Push $1 and open a PR.")
                ),
            ]
        );
        let listed = json!({"data": [{"cwd": "/p", "errors": [], "skills": [
            {"name": "gitmoji", "description": "Commits", "enabled": true, "path": "/s/gitmoji/SKILL.md", "scope": "user"},
            {"name": "off", "description": "x", "enabled": false, "path": "/s/off/SKILL.md", "scope": "user"}]}]});
        let (skills, paths) = codex_skills(&listed);
        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].insert.as_deref(), Some("$gitmoji "));
        assert_eq!(
            codex_skill_inputs("Commit with $gitmoji, not $unknown.", &paths),
            vec![json!({"type": "skill", "name": "gitmoji", "path": "/s/gitmoji/SKILL.md"})]
        );
        assert!(codex_builtins().iter().any(|c| c.name == "review"));
    }

    #[test]
    fn process_tree_follows_children() {
        let proc = |pid, ppid, command: &str| crate::status::Proc {
            pid,
            ppid,
            cpu: 1.5,
            rss_kb: 2,
            elapsed: 3,
            command: command.into(),
        };
        let tree = process_tree(
            10,
            vec![
                proc(1, 0, "launchd"),
                proc(10, 1, "claude"),
                proc(11, 10, "zsh -c pnpm test"),
                proc(12, 11, "node vitest"),
                proc(13, 10, "rg invoice"),
                proc(20, 1, "other"),
            ],
        );
        assert_eq!(
            tree.iter().map(|p| (p.pid, p.depth)).collect::<Vec<_>>(),
            vec![(10, 0), (11, 1), (12, 2), (13, 1)]
        );
        assert_eq!(tree[0].memory, 2048);
    }

    #[test]
    fn a_terminal_conversation_becomes_the_chat_s_history() {
        let log = [
            r#"{"type":"permission-mode","permissionMode":"default"}"#,
            r#"{"type":"user","timestamp":"2026-12-11T10:00:00.000Z","message":{"role":"user","content":"Fix the login"}}"#,
            r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"<local-command-caveat>x</local-command-caveat>"}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-11T10:00:01.000Z","message":{"content":[{"type":"text","text":"Looking."}],"usage":{"input_tokens":3}}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"/a/login.ts"}}]}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"A subagent"}]}}"#,
            r#"{"type":"user","message":{"role":"user","content":"<command-message>draft</command-message>\n<command-name>/draft</command-name>\n<command-args>an idea</command-args>"}}"#,
            r#"{"type":"user","message":{"role":"user","content":"<task-notification>done</task-notification>"}}"#,
            r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#,
            "not json",
        ]
        .join("\n");
        let events = claude_import(&log);
        let kinds: Vec<&str> = events.iter().map(|e| e["type"].as_str().unwrap()).collect();
        assert_eq!(
            kinds,
            ["user", "message", "tool", "tool", "turnEnd", "user"],
            "{events:?}"
        );
        assert_eq!(events[0]["text"], "Fix the login");
        assert_eq!(events[0]["at"], 1_796_983_200_000_i64);
        assert_eq!(events[5]["text"], "/draft an idea");
        // The page reads them back as its own transcript.
        for line in events.iter().map(Value::to_string) {
            assert!(history_line(&line).is_some(), "{line}");
        }
    }

    #[test]
    fn a_conversation_goes_on_with_the_settings_it_last_ran_with() {
        let transcript = [
            r#"{"type":"ready","conversation":"c","model":"opencode/big-pickle","at":1}"#,
            r#"{"type":"settings","model":"opencode/big-pickle","at":2}"#,
            r#"{"type":"user","text":"hi","at":3}"#,
            r#"{"type":"settings","model":"internal/llm-1","effort":"high","mode":"plan","at":4}"#,
            r#"{"type":"turnEnd","at":5}"#,
        ]
        .join("\n");
        assert_eq!(
            last_settings(&transcript),
            Picked {
                model: Some("internal/llm-1".into()),
                effort: Some("high".into()),
                mode: Some("plan".into()),
            }
        );
        // An older transcript has only the model its agent said it ran.
        let older = r#"{"type":"ready","conversation":"c","model":"claude-opus-5-5","at":1}"#;
        assert_eq!(last_settings(older).model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(last_settings(""), Picked::default());
    }

    #[test]
    fn history_keeps_times_and_skips_unknown_lines() {
        let line = r#"{"type":"user","text":"Hi","at":1765000000000}"#;
        assert_eq!(
            history_line(line).and_then(|v| v["at"].as_u64()),
            Some(1_765_000_000_000)
        );
        assert!(history_line(r#"{"type":"nope"}"#).is_none());
        assert!(history_line("garbage").is_none());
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
        stdout: crate::wsl::ChildStdout,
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
