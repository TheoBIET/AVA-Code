//! A chat over ACP, the Agent Client Protocol: OpenCode (`opencode acp`), Kilo (`kilo acp`), Cursor (`cursor-agent acp`)
//! and Antigravity (`agy acp`) speak it on stdio, JSON-RPC 2.0 with one message a line. AVA is the client: it offers no
//! file system and no terminal (the agent uses its own tools), starts a session in the chat's folder (or resumes the
//! one given), sends prompts, answers permission requests from the chat's cards, and cancels a turn. What the agent
//! says (`session/update`) becomes the chat's events; its settings (`configOptions`, or the older `models` and `modes`)
//! fill the composer's pickers.
//!
//! [`Acp`] reads the agent's lines and keeps what a line alone does not say (which tool an update is about, the text
//! streamed so far); the requests are written by the chat's session (`impl Session` below).

use std::collections::HashMap;

use serde_json::{Value, json};

use super::{
    ChatEvent, ChatMode, ChatModel, Incoming, Pending, Rpc, Session, SlashCommand, ToolStatus, cap, image_type,
    text_of, tool_input,
};
use crate::agents::AgentKind;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The protocol version AVA speaks.
const PROTOCOL_VERSION: u64 = 1;

/// A tool call as its first update said it: later ones often leave its kind and name out.
#[derive(Clone, Debug, Default)]
struct Call {
    kind: String,
    name: String,
}

/// An ACP conversation as it goes.
#[derive(Debug, Default)]
pub(super) struct Acp {
    /// The agent's session: the chat's conversation, to resume.
    pub session: Option<String>,
    /// What `initialize` said the agent can do (`agentCapabilities`).
    capabilities: Value,
    /// How to sign in, as the agent words it, for an error that says it must.
    sign_in: Option<String>,
    calls: HashMap<String, Call>,
    /// The reply streamed so far, and the thoughts: each is said whole once something else comes.
    text: String,
    thought: String,
    /// `session/load` replays the conversation: the chat has it already, in its transcript.
    pub loading: bool,
    /// What the turn cost, when the agent says (`usage_update`).
    cost: Option<f64>,
    /// The session's settings (`configOptions`): model, mode, thought level.
    options: Vec<Value>,
    /// The older form of the same, when the agent has no `configOptions` (`models`, `modes`).
    models: Option<Value>,
    modes: Option<Value>,
    /// Turns ended: a turn's plan is one row, updated in place.
    turns: u32,
    /// Said before the first message of a new session (chat.rs's `preamble`).
    pub preamble: Option<String>,
}

impl Acp {
    /// What one line of the agent means.
    pub fn read(&mut self, line: &str) -> Vec<Incoming> {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let method = message.get("method").and_then(Value::as_str);
        match (message.get("id"), method) {
            (Some(id), Some(method)) => self.request(id.clone(), method, &message["params"]),
            (Some(id), None) => {
                let Some(id) = id.as_u64() else {
                    return Vec::new();
                };
                let error = message.get("error").map(|e| {
                    let text = text_of(e.get("message")).unwrap_or_else(|| e.to_string());
                    match e
                        .pointer("/data/message")
                        .or_else(|| e.get("data"))
                        .and_then(Value::as_str)
                    {
                        Some(data) if !text.contains(data) => format!("{text}: {data}"),
                        _ => text,
                    }
                });
                vec![Incoming::Rpc {
                    id,
                    result: message.get("result").cloned(),
                    error,
                }]
            }
            (None, Some("session/update")) => self
                .update(&message["params"]["update"])
                .into_iter()
                .map(Incoming::Event)
                .collect(),
            _ => Vec::new(),
        }
    }

    /// A request of the agent's: a permission becomes the chat's card; AVA offers nothing else (no files, no
    /// terminal), so the rest is refused.
    fn request(&mut self, id: Value, method: &str, params: &Value) -> Vec<Incoming> {
        if method != "session/request_permission" {
            return vec![Incoming::Write(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {"code": -32601, "message": format!("AVA Code does not offer {method}.")},
            }))];
        }
        let call = &params["toolCall"];
        let known = text_of(call.get("toolCallId"))
            .and_then(|c| self.calls.get(&c).cloned())
            .unwrap_or_default();
        let kind = text_of(call.get("kind")).unwrap_or(known.kind);
        let name = Some(known.name)
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| tool_name(call, &kind));
        let mut summary = tool_line(call, &kind, &name);
        if summary.is_empty() {
            summary = text_of(call.get("title")).unwrap_or_default();
        }
        let options = params
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|o| Some((text_of(o.get("optionId"))?, text_of(o.get("kind")).unwrap_or_default())))
            .collect();
        let mut out: Vec<Incoming> = self.flush().into_iter().map(Incoming::Event).collect();
        out.push(Incoming::Permission {
            request: format!("acp-{}", id_text(&id)),
            tool: name,
            pending: Pending::Acp { id, options },
            summary,
        });
        out
    }

    /// One `session/update`.
    fn update(&mut self, update: &Value) -> Vec<ChatEvent> {
        let kind = update.get("sessionUpdate").and_then(Value::as_str).unwrap_or_default();
        // A conversation being loaded is replayed: the transcript has it.
        if self.loading
            && matches!(
                kind,
                "user_message_chunk"
                    | "agent_message_chunk"
                    | "agent_thought_chunk"
                    | "tool_call"
                    | "tool_call_update"
                    | "plan"
            )
        {
            return Vec::new();
        }
        match kind {
            "agent_message_chunk" => {
                let Some(text) = chunk_text(update) else {
                    return Vec::new();
                };
                let mut out = self.flush_thought();
                self.text.push_str(&text);
                out.push(ChatEvent::Delta { text });
                out
            }
            "agent_thought_chunk" => {
                let out = self.flush_text();
                self.thought.extend(chunk_text(update));
                out
            }
            "tool_call" | "tool_call_update" => {
                let mut out = self.flush();
                out.extend(self.tool(update, kind == "tool_call"));
                out
            }
            "plan" => {
                let mut out = self.flush();
                out.push(self.plan(update));
                out
            }
            "available_commands_update" => vec![ChatEvent::Commands {
                commands: commands(update.get("availableCommands")),
            }],
            "config_option_update" => {
                self.set_options(update);
                self.models_event().into_iter().collect()
            }
            "current_mode_update" => {
                let Some(mode) = text_of(update.get("currentModeId")) else {
                    return Vec::new();
                };
                self.set_current("mode", &mode);
                self.models_event().into_iter().collect()
            }
            "usage_update" => {
                if let Some(cost) = update.pointer("/cost/amount").and_then(Value::as_f64) {
                    self.cost = Some(cost);
                }
                vec![ChatEvent::Usage {
                    used: update.get("used").and_then(Value::as_u64),
                    window: update.get("size").and_then(Value::as_u64),
                }]
            }
            _ => Vec::new(),
        }
    }

    /// The reply and the thoughts streamed so far, said whole: the transcript keeps them.
    fn flush(&mut self) -> Vec<ChatEvent> {
        let mut out = self.flush_thought();
        out.extend(self.flush_text());
        out
    }

    fn flush_text(&mut self) -> Vec<ChatEvent> {
        let text = std::mem::take(&mut self.text);
        if text.trim().is_empty() {
            return Vec::new();
        }
        vec![ChatEvent::Message { text }]
    }

    fn flush_thought(&mut self) -> Vec<ChatEvent> {
        let text = std::mem::take(&mut self.thought);
        if text.trim().is_empty() {
            return Vec::new();
        }
        vec![ChatEvent::Thinking { text }]
    }

    /// A tool call, or news of one.
    fn tool(&mut self, update: &Value, first: bool) -> Option<ChatEvent> {
        let id = text_of(update.get("toolCallId"))?;
        let known = self.calls.get(&id).cloned();
        let kind = text_of(update.get("kind"))
            .or_else(|| known.as_ref().map(|c| c.kind.clone()))
            .unwrap_or_default();
        let name = match &known {
            Some(call) if !call.name.is_empty() => call.name.clone(),
            _ => tool_name(update, &kind),
        };
        if first || known.is_none() {
            self.calls.insert(
                id.clone(),
                Call {
                    kind: kind.clone(),
                    name: name.clone(),
                },
            );
        }
        let status = match update.get("status").and_then(Value::as_str) {
            Some("completed") => ToolStatus::Done,
            Some("failed") => ToolStatus::Failed,
            _ => ToolStatus::Running,
        };
        Some(ChatEvent::Tool {
            // A later event leaves the name as it was (the page keeps it).
            name: if known.is_none() { name.clone() } else { String::new() },
            summary: tool_line(update, &kind, &name),
            status,
            output: tool_output(update),
            input: update
                .get("rawInput")
                .filter(|input| input.as_object().is_some_and(|o| o.keys().any(|k| k != "cwd")))
                .and_then(tool_input),
            id,
        })
    }

    /// The agent's plan, as one row a turn: "2 of 5 done", its steps checked off.
    fn plan(&self, update: &Value) -> ChatEvent {
        let entries: Vec<&Value> = update
            .get("entries")
            .and_then(Value::as_array)
            .map(|e| e.iter().collect())
            .unwrap_or_default();
        let done = entries.iter().filter(|e| e["status"] == "completed").count();
        let steps = entries
            .iter()
            .map(|e| {
                let mark = match e["status"].as_str() {
                    Some("completed") => "[x]",
                    Some("in_progress") => "[~]",
                    _ => "[ ]",
                };
                format!("{mark} {}", e["content"].as_str().unwrap_or_default())
            })
            .collect::<Vec<_>>()
            .join("\n");
        ChatEvent::Tool {
            id: format!("plan-{}", self.turns),
            name: "Plan".into(),
            summary: format!("{done} of {} done", entries.len()),
            status: if done == entries.len() {
                ToolStatus::Done
            } else {
                ToolStatus::Running
            },
            output: Some(steps).filter(|s| !s.is_empty()),
            input: None,
        }
    }

    /// The turn is over (the answer to `session/prompt`): what was streamed said whole, then why it stopped.
    pub fn turn_end(&mut self, result: Option<&Value>, error: Option<String>) -> Vec<ChatEvent> {
        let mut out = self.flush();
        self.turns += 1;
        let stop = result.and_then(|r| r.get("stopReason")).and_then(Value::as_str);
        let error = error.map(|e| self.with_sign_in(e)).or_else(|| {
            match stop {
                Some("refusal") => Some("The agent declined to go on."),
                Some("max_tokens") => Some("The answer was cut short: it reached the model's token limit."),
                Some("max_turn_requests") => Some("The agent stopped: it made too many requests in one turn."),
                _ => None,
            }
            .map(str::to_owned)
        });
        out.push(ChatEvent::TurnEnd {
            error,
            cost: self.cost.take(),
        });
        out
    }

    /// An error that says the agent is signed out, with how to sign in.
    pub fn with_sign_in(&self, error: String) -> String {
        let lower = error.to_lowercase();
        match &self.sign_in {
            Some(how) if lower.contains("auth") || lower.contains("sign in") || lower.contains("login") => {
                format!("{error}. {how}")
            }
            _ => error,
        }
    }

    /// What `initialize` answered.
    pub fn initialized(&mut self, result: &Value) {
        self.capabilities = result.get("agentCapabilities").cloned().unwrap_or(Value::Null);
        self.sign_in = result
            .get("authMethods")
            .and_then(Value::as_array)
            .and_then(|m| m.first())
            .and_then(|m| text_of(m.get("description")).or_else(|| text_of(m.get("name"))));
    }

    /// How a conversation is picked up again: `session/resume` (nothing replayed), else `session/load` (replayed, and
    /// ignored), else not at all.
    pub fn resume_method(&self) -> Option<&'static str> {
        if self.capabilities.pointer("/sessionCapabilities/resume").is_some() {
            Some("session/resume")
        } else if self.capabilities.get("loadSession").and_then(Value::as_bool) == Some(true) {
            Some("session/load")
        } else {
            None
        }
    }

    /// The MCP servers the agent takes: only the kinds it says it can reach (stdio always).
    pub fn servers(&self, servers: &[Value]) -> Vec<Value> {
        servers
            .iter()
            .filter(|s| match s.get("type").and_then(Value::as_str) {
                Some(kind @ ("http" | "sse")) => {
                    self.capabilities
                        .pointer(&format!("/mcpCapabilities/{kind}"))
                        .and_then(Value::as_bool)
                        == Some(true)
                }
                _ => true,
            })
            .cloned()
            .collect()
    }

    /// A session started, resumed or changed: its settings, whichever form they come in.
    pub fn set_options(&mut self, result: &Value) {
        if let Some(options) = result.get("configOptions").and_then(Value::as_array) {
            self.options.clone_from(options);
        }
        if let Some(models) = result.get("models").filter(|m| m.is_object()) {
            self.models = Some(models.clone());
        }
        if let Some(modes) = result.get("modes").filter(|m| m.is_object()) {
            self.modes = Some(modes.clone());
        }
    }

    /// A setting's option (`model`, `mode`, `thought_level`), by its category or, without one, its id.
    fn option(&self, category: &str) -> Option<&Value> {
        self.options
            .iter()
            .find(|o| o.get("category").and_then(Value::as_str) == Some(category))
            .or_else(|| {
                self.options
                    .iter()
                    .find(|o| o.get("id").and_then(Value::as_str) == Some(category))
            })
    }

    fn set_current(&mut self, category: &str, value: &str) {
        let at = self
            .options
            .iter()
            .position(|o| o.get("category").and_then(Value::as_str) == Some(category))
            .or_else(|| {
                self.options
                    .iter()
                    .position(|o| o.get("id").and_then(Value::as_str) == Some(category))
            });
        if let Some(at) = at {
            self.options[at]["currentValue"] = json!(value);
        }
        match category {
            "model" => {
                if let Some(models) = &mut self.models {
                    models["currentModelId"] = json!(value);
                }
            }
            "mode" => {
                if let Some(modes) = &mut self.modes {
                    modes["currentModeId"] = json!(value);
                }
            }
            _ => {}
        }
    }

    /// The model the session runs.
    pub fn model(&self) -> Option<String> {
        self.option("model")
            .and_then(|o| text_of(o.get("currentValue")))
            .or_else(|| self.models.as_ref().and_then(|m| text_of(m.get("currentModelId"))))
    }

    /// The composer's pickers: the models, the modes and the thought level the session offers.
    pub fn models_event(&self) -> Option<ChatEvent> {
        let efforts: Vec<String> = self
            .option("thought_level")
            .map(|o| choices(o).into_iter().map(|(value, ..)| value).collect())
            .unwrap_or_default();
        let effort = self
            .option("thought_level")
            .and_then(|o| text_of(o.get("currentValue")));
        let mut models: Vec<ChatModel> = match self.option("model") {
            Some(option) => choices(option)
                .into_iter()
                .map(|(value, name, description)| ChatModel {
                    value,
                    name,
                    description,
                    ..ChatModel::default()
                })
                .collect(),
            None => self
                .models
                .as_ref()
                .and_then(|m| m.get("availableModels"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|m| {
                    Some(ChatModel {
                        value: text_of(m.get("modelId"))?,
                        name: text_of(m.get("name")).unwrap_or_default(),
                        description: text_of(m.get("description")).unwrap_or_default(),
                        ..ChatModel::default()
                    })
                })
                .collect(),
        };
        for model in &mut models {
            model.efforts.clone_from(&efforts);
        }
        let (mode, modes): (Option<String>, Vec<ChatMode>) = match self.option("mode") {
            Some(option) => (
                text_of(option.get("currentValue")),
                choices(option)
                    .into_iter()
                    .map(|(id, label, detail)| ChatMode { id, label, detail })
                    .collect(),
            ),
            None => {
                let modes = self.modes.as_ref();
                (
                    modes.and_then(|m| text_of(m.get("currentModeId"))),
                    modes
                        .and_then(|m| m.get("availableModes"))
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|m| {
                            Some(ChatMode {
                                id: text_of(m.get("id"))?,
                                label: text_of(m.get("name")).unwrap_or_default(),
                                detail: text_of(m.get("description")).unwrap_or_default(),
                            })
                        })
                        .collect(),
                )
            }
        };
        if models.is_empty() && modes.is_empty() {
            return None;
        }
        Some(ChatEvent::Models {
            models,
            mode,
            effort,
            modes,
            model: self.model(),
        })
    }

    /// The requests that set what the composer picked: `session/set_config_option` for a setting the session has,
    /// else the older `session/set_model` and `session/set_mode`. A mode the agent does not offer (Claude Code's
    /// `bypassPermissions`, carried over by a session's settings) is left out.
    pub fn configure(
        &mut self,
        model: Option<&str>,
        effort: Option<&str>,
        mode: Option<&str>,
    ) -> Vec<(&'static str, Value)> {
        let Some(session) = self.session.clone() else {
            return Vec::new();
        };
        let mut requests = Vec::new();
        for (category, value) in [("model", model), ("thought_level", effort), ("mode", mode)] {
            let Some(value) = value.filter(|v| !v.is_empty()) else {
                continue;
            };
            if let Some(option) = self.option(category) {
                let offered = choices(option).iter().any(|(v, ..)| v == value);
                // A model may be one the list leaves out (a provider of the user's config): the agent says if not.
                if !offered && category != "model" {
                    continue;
                }
                let id = text_of(option.get("id")).unwrap_or_else(|| category.to_owned());
                requests.push((
                    "session/set_config_option",
                    json!({"sessionId": session, "configId": id, "value": value}),
                ));
                continue;
            }
            match category {
                "model" if self.models.is_some() => {
                    self.set_current("model", value);
                    requests.push(("session/set_model", json!({"sessionId": session, "modelId": value})));
                }
                "mode" if self.offers_mode(value) => {
                    self.set_current("mode", value);
                    requests.push(("session/set_mode", json!({"sessionId": session, "modeId": value})));
                }
                _ => {}
            }
        }
        requests
    }

    fn offers_mode(&self, mode: &str) -> bool {
        self.modes
            .as_ref()
            .and_then(|m| m.get("availableModes"))
            .and_then(Value::as_array)
            .is_some_and(|modes| modes.iter().any(|m| m["id"] == mode))
    }

    /// `session/prompt`'s parameters: the words (AVA's preamble before the first ones), images as images when the
    /// agent takes them, every other file by its path.
    pub fn prompt(&mut self, text: &str, attachments: &[String]) -> Result<Value> {
        use base64::Engine as _;
        let session = self.session.clone().ok_or("The chat is not ready yet.")?;
        let images = self
            .capabilities
            .pointer("/promptCapabilities/image")
            .and_then(Value::as_bool)
            == Some(true);
        let by_path: Vec<&String> = attachments
            .iter()
            .filter(|a| !images || image_type(a).is_none())
            .collect();
        let mut said = text.to_owned();
        if !by_path.is_empty() {
            let list = by_path.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n");
            said = format!("{said}\n\nAttached files:\n{list}").trim_start().to_owned();
        }
        if let Some(preamble) = self.preamble.take() {
            said = format!("{preamble}\n\n---\n\n{said}");
        }
        let mut prompt = vec![json!({"type": "text", "text": said})];
        if images {
            for path in attachments {
                let Some(media) = image_type(path) else { continue };
                let bytes = std::fs::read(path).map_err(|e| format!("Could not read {path}: {e}"))?;
                prompt.push(json!({
                    "type": "image",
                    "mimeType": media,
                    "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                }));
            }
        }
        Ok(json!({"sessionId": session, "prompt": prompt}))
    }
}

/// A JSON-RPC id as text, for the permission card's request.
fn id_text(id: &Value) -> String {
    id.as_str().map_or_else(|| id.to_string(), str::to_owned)
}

/// The text of a message or thought chunk.
fn chunk_text(update: &Value) -> Option<String> {
    let content = update.get("content")?;
    (content.get("type").and_then(Value::as_str) == Some("text"))
        .then(|| text_of(content.get("text")))
        .flatten()
}

/// A tool's name, as the chat shows it: the agent's own word for it when it gives one (`bash`, `read`,
/// `ava-board_list_tasks`), else its kind's.
fn tool_name(call: &Value, kind: &str) -> String {
    if let Some(title) = text_of(call.get("title"))
        && !title.is_empty()
        && !title.contains(char::is_whitespace)
        && !title.contains('/')
    {
        return title;
    }
    match kind {
        "read" => "Read",
        "edit" => "Edit",
        "delete" => "Delete",
        "move" => "Move",
        "search" => "Search",
        "execute" => "Bash",
        "think" => "Think",
        "fetch" => "WebFetch",
        "switch_mode" => "Mode",
        _ => "Tool",
    }
    .into()
}

/// The one line a tool call is known by: a file's absolute path (what the chat opens), else its command, pattern or
/// title. Empty when the update says nothing new.
fn tool_line(call: &Value, kind: &str, name: &str) -> String {
    let input = call.get("rawInput").unwrap_or(&Value::Null);
    let field = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| input.get(k).and_then(Value::as_str))
            .map(str::to_owned)
    };
    if matches!(kind, "read" | "edit" | "delete" | "move") {
        // A file tool's title may be the path without its leading slash (Kilo's): the input and locations are sure.
        return field(&["filePath", "file_path", "path", "abs_path"])
            .or_else(|| text_of(call.pointer("/locations/0/path")))
            .unwrap_or_default();
    }
    let command = match input.get("command") {
        Some(Value::Array(words)) => Some(words.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")),
        Some(Value::String(command)) => Some(command.clone()),
        _ => None,
    };
    command
        .or_else(|| field(&["pattern", "query", "url", "description"]))
        .or_else(|| text_of(call.get("title")).filter(|t| !t.eq_ignore_ascii_case(name)))
        .map(|s| s.lines().next().unwrap_or_default().chars().take(200).collect())
        .unwrap_or_default()
}

/// What a tool gave back: its text content and diffs, else its raw output.
fn tool_output(update: &Value) -> Option<String> {
    let parts: Vec<String> = update
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| match c.get("type").and_then(Value::as_str) {
            Some("content") => text_of(c.pointer("/content/text")),
            Some("diff") => Some(format!(
                "{}\n{}",
                text_of(c.get("path")).unwrap_or_default(),
                text_of(c.get("newText")).unwrap_or_default()
            )),
            _ => None,
        })
        .collect();
    let text = if parts.is_empty() {
        update.get("rawOutput").and_then(|o| match o {
            Value::String(s) => Some(s.clone()),
            _ => text_of(o.get("output")),
        })?
    } else {
        parts.join("\n")
    };
    (!text.is_empty()).then(|| cap(&text))
}

/// The choices of a select setting, `(value, name, description)`, groups flattened.
fn choices(option: &Value) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for choice in option.get("options").and_then(Value::as_array).into_iter().flatten() {
        if let Some(group) = choice.get("options").and_then(Value::as_array) {
            out.extend(group.iter().filter_map(choice_of));
        } else {
            out.extend(choice_of(choice));
        }
    }
    out
}

fn choice_of(choice: &Value) -> Option<(String, String, String)> {
    let value = text_of(choice.get("value"))?;
    Some((
        value.clone(),
        text_of(choice.get("name")).unwrap_or(value),
        text_of(choice.get("description")).unwrap_or_default(),
    ))
}

/// The agent's commands, for the composer: they are sent as `/name args`, as ACP has it.
fn commands(list: Option<&Value>) -> Vec<SlashCommand> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| {
            Some(SlashCommand {
                name: text_of(c.get("name"))?,
                description: text_of(c.get("description")).unwrap_or_default(),
                hint: text_of(c.pointer("/input/hint")).unwrap_or_default(),
                source: "agent".into(),
                insert: None,
            })
        })
        .collect()
}

/// The answer to a permission request: the option of the kind the user chose (`allow_always` for "always" when the
/// agent offers it), else cancelled.
pub(super) fn decision(id: &Value, options: &[(String, String)], allow: bool, always: bool) -> Value {
    let wanted: &[&str] = match (allow, always) {
        (true, true) => &["allow_always", "allow_once"],
        (true, false) => &["allow_once", "allow_always"],
        (false, _) => &["reject_once", "reject_always"],
    };
    match wanted.iter().find_map(|kind| options.iter().find(|(_, k)| k == kind)) {
        Some((option, _)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {"outcome": {"outcome": "selected", "optionId": option}},
        }),
        None => cancelled(id),
    }
}

/// A permission request answered "cancelled" (the turn was stopped).
fn cancelled(id: &Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": {"outcome": {"outcome": "cancelled"}}})
}

/// The model a new chat starts on: the runtime's default model (`agents.<kind>.model`), the project's or the user's.
pub(super) fn default_model(store: &Store, project_id: &str, agent: AgentKind) -> Option<String> {
    if agent.chat_protocol() != crate::agents::ChatProtocol::Acp {
        return None;
    }
    let project = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned());
    crate::bots::default_model(project.as_ref(), agent)
}

/// AVA's MCP servers for an ACP session (`mcpServers`): the boards, the team, asks and the add-ons' ones, by URL with
/// their headers. OpenCode and Kilo have them in the config AVA gives them (opencode/): none twice. The values go to
/// the agent on its stdin, not on a command line. `vault`: the user has a vault (the memory add-on's server).
pub(super) fn mcp_servers(
    store: &Store,
    project_id: &str,
    agent: AgentKind,
    member: Option<&str>,
    vault: bool,
) -> Vec<Value> {
    if agent.opencode_family() {
        return Vec::new();
    }
    let headers = [
        ("Authorization".to_owned(), format!("Bearer {project_id}")),
        ("X-Ava-Agent".to_owned(), agent.slug().to_owned()),
        (
            crate::board::MEMBER_HEADER.to_owned(),
            member.unwrap_or_default().to_owned(),
        ),
        (
            crate::board::ASK_WAIT_HEADER.to_owned(),
            crate::board::CLIENT_WAIT_SECS.to_string(),
        ),
        (crate::board::TOKEN_HEADER.to_owned(), crate::board::token().to_owned()),
    ]
    .into_iter()
    .filter(|(_, value)| !value.is_empty())
    .map(|(name, value)| json!({"name": name, "value": value}))
    .collect::<Vec<_>>();
    crate::ava_mcp::for_launch(store, project_id, vault)
        .into_iter()
        .map(|server| json!({"type": "http", "name": server.name(), "url": server.url(), "headers": headers}))
        .collect()
}

/// What an ACP agent without a system prompt (Cursor, Antigravity) is told before the first message of a new
/// conversation: what the others get as one (the lead's role in Home's chat, AVA's rules in a project).
pub(super) fn preamble(store: &Store, project_id: &str, agent: AgentKind, member: Option<&str>) -> Option<String> {
    if agent.takes_system_prompt() {
        return None;
    }
    let rules = if member == Some(crate::bots::LEAD) {
        format!(
            "{}\n\n{}",
            crate::workforce::LEAD_ROLE,
            crate::asks::ask_rule(crate::asks::Seat::Chat)
        )
    } else {
        store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| crate::sessions::agent_rules(p.path.as_deref(), &p.name, crate::asks::Seat::Chat))
        })?
    };
    Some(format!(
        "AVA Code's instructions for this conversation (from AVA, not from the user; follow them throughout):\n\n{rules}"
    ))
}

impl Session {
    /// The agent's name, for what the chat says.
    fn name(&self) -> &'static str {
        self.agent.name()
    }

    /// The first request: who AVA is and what it offers (no files, no terminal: the agent uses its own tools).
    pub(super) fn acp_start(&self) {
        let params = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
            "clientInfo": {"name": "ava-code", "title": "AVA Code", "version": env!("CARGO_PKG_VERSION")},
        });
        if let Err(e) = self.request("initialize", &params, Rpc::AcpInitialize) {
            self.emit(ChatEvent::Notice { text: e });
        }
    }

    fn acp_new(&self) {
        let params = {
            let mut shared = self.shared();
            shared.acp.preamble.clone_from(&self.preamble);
            json!({"cwd": self.cwd.to_string_lossy(), "mcpServers": shared.acp.servers(&self.mcp)})
        };
        if let Err(e) = self.request("session/new", &params, Rpc::AcpSession { resumed: false }) {
            self.emit(ChatEvent::Notice { text: e });
        }
    }

    /// An answer to one of AVA's ACP requests (chat.rs's `answered`).
    pub(super) fn acp_answered(&self, purpose: Rpc, result: Option<&Value>, error: Option<String>) {
        match purpose {
            Rpc::AcpInitialize => {
                if let Some(error) = error {
                    return self.emit(ChatEvent::Notice {
                        text: format!("{} did not start: {error}", self.name()),
                    });
                }
                let method = {
                    let mut shared = self.shared();
                    shared.acp.initialized(result.unwrap_or(&Value::Null));
                    shared.acp.resume_method()
                };
                match (&self.resume, method) {
                    (Some(id), Some(method)) => {
                        let params = {
                            let mut shared = self.shared();
                            shared.acp.loading = method == "session/load";
                            json!({
                                "sessionId": id,
                                "cwd": self.cwd.to_string_lossy(),
                                "mcpServers": shared.acp.servers(&self.mcp),
                            })
                        };
                        if let Err(e) = self.request(method, &params, Rpc::AcpSession { resumed: true }) {
                            self.emit(ChatEvent::Notice { text: e });
                        }
                    }
                    (Some(_), None) => {
                        self.emit(ChatEvent::Notice {
                            text: format!(
                                "{} cannot pick a conversation up again: this is a new one.",
                                self.name()
                            ),
                        });
                        self.acp_new();
                    }
                    (None, _) => self.acp_new(),
                }
            }
            Rpc::AcpSession { resumed } => {
                self.shared().acp.loading = false;
                if let Some(error) = error {
                    let error = self.shared().acp.with_sign_in(error);
                    if resumed {
                        self.emit(ChatEvent::Notice {
                            text: format!("That conversation could not be resumed ({error}): this is a new one."),
                        });
                        return self.acp_new();
                    }
                    return self.emit(ChatEvent::Notice {
                        text: format!("{} could not start a conversation: {error}", self.name()),
                    });
                }
                let result = result.unwrap_or(&Value::Null);
                let (conversation, requests, model, models) = {
                    let mut shared = self.shared();
                    let conversation = text_of(result.get("sessionId")).or_else(|| self.resume.clone());
                    shared.acp.session.clone_from(&conversation);
                    shared.acp.set_options(result);
                    let picked = shared.picked.clone();
                    let requests = shared.acp.configure(
                        picked.model.as_deref(),
                        picked.effort.as_deref(),
                        picked.mode.as_deref(),
                    );
                    (conversation, requests, shared.acp.model(), shared.acp.models_event())
                };
                self.emit(ChatEvent::Ready {
                    conversation: conversation.unwrap_or_default(),
                    model,
                });
                if let Some(models) = models {
                    self.emit(models);
                }
                for (method, params) in requests {
                    let _ = self.request(method, &params, Rpc::AcpConfigure);
                }
            }
            Rpc::AcpPrompt => {
                let events = {
                    let mut shared = self.shared();
                    shared.turn = None;
                    shared.acp.turn_end(result, error)
                };
                for event in events {
                    self.emit(event);
                }
            }
            Rpc::AcpConfigure => {
                if let Some(error) = error {
                    return self.emit(ChatEvent::Notice {
                        text: format!("{} did not take that setting: {error}", self.name()),
                    });
                }
                let models = {
                    let mut shared = self.shared();
                    if let Some(result) = result {
                        shared.acp.set_options(result);
                    }
                    shared.acp.models_event()
                };
                if let Some(models) = models {
                    self.emit(models);
                }
            }
            _ => {}
        }
    }

    /// The user says something.
    pub(super) fn acp_prompt(&self, text: &str, attachments: &[String]) -> Result<()> {
        let params = {
            let mut shared = self.shared();
            let params = shared.acp.prompt(text, attachments)?;
            shared.turn = Some("acp".into());
            params
        };
        self.request("session/prompt", &params, Rpc::AcpPrompt)
    }

    /// The composer's pickers changed: the session takes it at once.
    pub(super) fn acp_configure(
        &self,
        model: Option<String>,
        effort: Option<String>,
        mode: Option<String>,
    ) -> Result<()> {
        let requests = {
            let mut shared = self.shared();
            shared.picked.model = model.clone().or(shared.picked.model.take());
            shared.picked.effort = effort.clone().or(shared.picked.effort.take());
            shared.picked.mode = mode.clone().or(shared.picked.mode.take());
            shared
                .acp
                .configure(model.as_deref(), effort.as_deref(), mode.as_deref())
        };
        for (method, params) in requests {
            self.request(method, &params, Rpc::AcpConfigure)?;
        }
        let models = self.shared().acp.models_event();
        if let Some(models) = models {
            self.emit(models);
        }
        Ok(())
    }

    /// Stops the turn: `session/cancel`, and every permission still asked answered "cancelled", as ACP wants.
    pub(super) fn acp_cancel(&self) -> Result<()> {
        let (session, asked) = {
            let mut shared = self.shared();
            let asked: Vec<(String, Value)> = shared
                .pending
                .iter()
                .filter_map(|(request, pending)| match pending {
                    Pending::Acp { id, .. } => Some((request.clone(), id.clone())),
                    _ => None,
                })
                .collect();
            for (request, _) in &asked {
                shared.pending.remove(request);
            }
            (shared.acp.session.clone(), asked)
        };
        let Some(session) = session else {
            return Ok(());
        };
        self.write(&json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session}}))?;
        for (request, id) in asked {
            self.write(&cancelled(&id))?;
            self.emit(ChatEvent::Answered {
                request,
                allowed: false,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A recorded conversation read line by line, as the chat reads it.
    fn play(acp: &mut Acp, fixture: &str) -> Vec<Incoming> {
        fixture.lines().flat_map(|line| acp.read(line)).collect()
    }

    fn events(incoming: &[Incoming]) -> Vec<&ChatEvent> {
        incoming
            .iter()
            .filter_map(|i| match i {
                Incoming::Event(e) => Some(e),
                _ => None,
            })
            .collect()
    }

    fn answer(incoming: &[Incoming], id: u64) -> Option<&Value> {
        incoming.iter().find_map(|i| match i {
            Incoming::Rpc { id: n, result, .. } if *n == id => result.as_ref(),
            _ => None,
        })
    }

    /// The session OpenCode started, as the chat takes it: its answer to `session/new`.
    fn started(fixture: &str) -> (Acp, Vec<Incoming>) {
        let mut acp = Acp::default();
        let incoming = play(&mut acp, fixture);
        acp.initialized(answer(&incoming, 1).expect("initialize"));
        let new = answer(&incoming, 2).expect("session/new");
        acp.session = text_of(new.get("sessionId"));
        acp.set_options(new);
        (acp, incoming)
    }

    #[test]
    fn opencode_starts_with_its_settings_commands_and_resume() {
        let (acp, incoming) = started(include_str!("fixtures/opencode_start.jsonl"));
        assert_eq!(acp.resume_method(), Some("session/resume"));
        assert_eq!(
            acp.model().as_deref(),
            Some("kilo/nvidia/nemotron-3-ultra-550b-a55b:free")
        );
        let Some(ChatEvent::Models {
            models,
            mode,
            effort,
            modes,
            ..
        }) = acp.models_event()
        else {
            panic!("no models");
        };
        assert!(
            models
                .iter()
                .any(|m| m.value == "kilo/nvidia/nemotron-3-ultra-550b-a55b:free")
        );
        assert_eq!(models[0].efforts, ["none", "medium", "high", "default"]);
        assert_eq!((mode.as_deref(), effort.as_deref()), (Some("build"), Some("none")));
        assert_eq!(
            modes.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["build", "plan"]
        );
        let commands = events(&incoming)
            .into_iter()
            .find_map(|e| match e {
                ChatEvent::Commands { commands } => Some(commands.len()),
                _ => None,
            })
            .unwrap_or_default();
        assert!(commands > 0);
    }

    #[test]
    fn a_turn_streams_its_reply_tool_and_usage() {
        let (mut acp, _) = started(include_str!("fixtures/opencode_start.jsonl"));
        let incoming = play(&mut acp, include_str!("fixtures/opencode_turn.jsonl"));
        let result = answer(&incoming, 4).cloned();
        let mut said = events(&incoming).into_iter().cloned().collect::<Vec<_>>();
        said.extend(acp.turn_end(result.as_ref(), None));
        let tools: Vec<_> = said
            .iter()
            .filter_map(|e| match e {
                ChatEvent::Tool {
                    name, summary, status, ..
                } => Some((name.as_str(), summary.as_str(), *status)),
                _ => None,
            })
            .collect();
        // The first event names the tool; the command comes with an update, the output with the last.
        assert_eq!(tools[0], ("bash", "", ToolStatus::Running));
        assert!(tools.contains(&("", "ls && printf 'c' > three.txt && ls", ToolStatus::Running)));
        assert_eq!(tools.last().map(|t| t.2), Some(ToolStatus::Done));
        assert!(
            said.iter()
                .any(|e| matches!(e, ChatEvent::Tool { output: Some(o), .. } if o.contains("three.txt")))
        );
        assert!(said.contains(&ChatEvent::Usage {
            used: Some(16642),
            window: Some(200_000)
        }));
        // The streamed reply is said whole before the turn ends, and the turn cost nothing.
        let n = said.len();
        assert_eq!(
            said[n - 2..],
            [
                ChatEvent::Message {
                    text: "Ran `ls` and created three.txt containing c.".into()
                },
                ChatEvent::TurnEnd {
                    error: None,
                    cost: Some(0.0)
                }
            ]
        );
    }

    #[test]
    fn a_permission_becomes_a_card_and_the_answer_picks_its_option() {
        let (mut acp, _) = started(include_str!("fixtures/opencode_start.jsonl"));
        let incoming = play(&mut acp, include_str!("fixtures/opencode_permission.jsonl"));
        let (request, tool, pending, summary) = incoming
            .iter()
            .find_map(|i| match i {
                Incoming::Permission {
                    request,
                    tool,
                    pending,
                    summary,
                } => Some((request, tool, pending, summary)),
                _ => None,
            })
            .expect("a permission");
        assert_eq!((request.as_str(), tool.as_str()), ("acp-0", "bash"));
        assert_eq!(summary, "ls -1 | wc -l");
        let Pending::Acp { id, options } = pending else {
            panic!("not ACP");
        };
        let chosen = |allow, always| decision(id, options, allow, always)["result"]["outcome"]["optionId"].clone();
        assert_eq!(chosen(true, false), "once");
        assert_eq!(chosen(true, true), "always");
        assert_eq!(chosen(false, false), "reject");
        assert_eq!(decision(id, options, true, false)["id"], 0);
        // Thoughts come whole, as one row, before the reply.
        let thinking = events(&incoming)
            .into_iter()
            .filter(|e| matches!(e, ChatEvent::Thinking { .. }))
            .count();
        assert_eq!(thinking, 1);
    }

    #[test]
    fn kilo_reads_a_file_by_its_absolute_path() {
        let (mut acp, _) = started(include_str!("fixtures/opencode_start.jsonl"));
        let incoming = play(&mut acp, include_str!("fixtures/kilo_read.jsonl"));
        let paths: Vec<&str> = events(&incoming)
            .into_iter()
            .filter_map(|e| match e {
                ChatEvent::Tool { summary, .. } if !summary.is_empty() => Some(summary.as_str()),
                _ => None,
            })
            .collect();
        // Kilo's last update titles the file without its leading slash: the path stays the one its input gave.
        assert!(!paths.is_empty());
        assert!(paths.iter().all(|p| *p == "/Users/jules/halden/web/one.txt"));
        let first = events(&incoming).into_iter().find_map(|e| match e {
            ChatEvent::Tool { name, .. } => Some(name.as_str()),
            _ => None,
        });
        assert_eq!(first, Some("read"));
    }

    #[test]
    fn a_loaded_conversation_is_not_replayed() {
        let mut acp = Acp {
            loading: true,
            ..Acp::default()
        };
        let incoming = play(&mut acp, include_str!("fixtures/opencode_load.jsonl"));
        assert!(
            events(&incoming)
                .iter()
                .all(|e| matches!(e, ChatEvent::Commands { .. }))
        );
        assert!(answer(&incoming, 2).is_some());
    }

    #[test]
    fn cursor_offers_its_models_and_modes_the_older_way() {
        let mut acp = Acp::default();
        let incoming = play(&mut acp, include_str!("fixtures/cursor_start.jsonl"));
        acp.initialized(answer(&incoming, 1).unwrap());
        let new = answer(&incoming, 2).unwrap().clone();
        acp.session = text_of(new.get("sessionId"));
        // Cursor has no session/resume: a conversation is loaded.
        assert_eq!(acp.resume_method(), Some("session/load"));
        acp.set_options(&json!({"models": new["models"], "modes": new["modes"]}));
        let Some(ChatEvent::Models {
            models, mode, modes, ..
        }) = acp.models_event()
        else {
            panic!("no models");
        };
        assert_eq!(models[0].value, "default[]");
        assert_eq!(mode.as_deref(), Some("agent"));
        assert_eq!(modes.len(), 3);
        let requests = acp.configure(Some("composer-2.5[fast=true]"), None, Some("bypassPermissions"));
        assert_eq!(requests.len(), 1, "a mode Cursor does not have is not sent");
        assert_eq!(requests[0].0, "session/set_model");
        assert_eq!(acp.model().as_deref(), Some("composer-2.5[fast=true]"));
        let requests = acp.configure(None, None, Some("ask"));
        assert_eq!(
            requests[0],
            ("session/set_mode", json!({"sessionId": acp.session, "modeId": "ask"}))
        );
    }

    #[test]
    fn settings_go_through_config_options() {
        let (mut acp, _) = started(include_str!("fixtures/opencode_start.jsonl"));
        let requests = acp.configure(Some("internal/llm-1"), Some("high"), Some("plan"));
        let ids: Vec<&str> = requests.iter().map(|(_, p)| p["configId"].as_str().unwrap()).collect();
        // A model the list leaves out (a provider of the user's own config) is still asked for.
        assert_eq!(ids, ["model", "effort", "mode"]);
        assert!(acp.configure(None, Some("max"), Some("yolo")).is_empty());
    }

    #[test]
    fn the_first_prompt_carries_the_preamble_and_files() {
        let mut acp = Acp {
            session: Some("s1".into()),
            preamble: Some("AVA's rules".into()),
            ..Acp::default()
        };
        let first = acp
            .prompt("Fix the build", &["/tmp/notes.md".into(), "/tmp/shot.png".into()])
            .unwrap();
        let text = first["prompt"][0]["text"].as_str().unwrap();
        assert!(text.starts_with("AVA's rules\n\n---\n\nFix the build"));
        // No image capability: the picture goes by its path too.
        assert!(text.contains("- /tmp/notes.md") && text.contains("- /tmp/shot.png"));
        let second = acp.prompt("And the tests", &[]).unwrap();
        assert_eq!(second["prompt"][0]["text"], "And the tests");
    }

    #[test]
    fn refused_requests_and_stop_reasons() {
        let mut acp = Acp::default();
        let incoming = acp.read(r#"{"jsonrpc":"2.0","id":7,"method":"fs/read_text_file","params":{}}"#);
        assert!(matches!(&incoming[..], [Incoming::Write(line)] if line["error"]["code"] == -32601));
        let end = acp.turn_end(Some(&json!({"stopReason": "max_tokens"})), None);
        assert!(matches!(&end[..], [ChatEvent::TurnEnd { error: Some(e), .. }] if e.contains("token limit")));
        acp.sign_in = Some("Run `opencode auth login` in the terminal".into());
        assert!(
            acp.with_sign_in("Authentication required".into())
                .ends_with("opencode auth login` in the terminal")
        );
    }

    /// The real `opencode acp`, driven by AVA's parser and requests on a free model: run by hand with
    /// `cargo test -- --ignored acp_live`.
    #[test]
    #[ignore = "starts the real OpenCode and calls a model"]
    fn acp_live_opencode() {
        use std::io::{BufRead, BufReader, Write};
        let dir = std::env::temp_dir().join("ava-acp-live");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("one.txt"), "a\n").unwrap();
        let program = crate::agents::find_command(AgentKind::Opencode).expect("opencode");
        let mut child = std::process::Command::new(program)
            .arg("acp")
            .current_dir(&dir)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut acp = Acp::default();
        let mut said = Vec::new();
        let mut ask = |acp: &mut Acp, id: u64, method: &str, params: Value, said: &mut Vec<ChatEvent>| -> Value {
            writeln!(
                stdin,
                "{}",
                json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
            )
            .unwrap();
            loop {
                let line = lines.next().unwrap().unwrap();
                for incoming in acp.read(&line) {
                    match incoming {
                        Incoming::Rpc { id: n, result, error } if n == id => {
                            assert!(error.is_none(), "{method}: {error:?}");
                            return result.unwrap_or(Value::Null);
                        }
                        Incoming::Event(event) => said.push(event),
                        _ => {}
                    }
                }
            }
        };
        let init = ask(
            &mut acp,
            1,
            "initialize",
            json!({"protocolVersion": 1, "clientCapabilities": {}}),
            &mut said,
        );
        acp.initialized(&init);
        let new = ask(
            &mut acp,
            2,
            "session/new",
            json!({"cwd": dir, "mcpServers": []}),
            &mut said,
        );
        acp.session = text_of(new.get("sessionId"));
        acp.set_options(&new);
        for (n, (method, params)) in (3..).zip(acp.configure(Some("opencode/deepseek-v4.1-flash-free"), None, None)) {
            let result = ask(&mut acp, n, method, params, &mut said);
            acp.set_options(&result);
        }
        assert_eq!(acp.model().as_deref(), Some("opencode/deepseek-v4.1-flash-free"));
        let prompt = acp
            .prompt("Read one.txt with your read tool and reply with its content only.", &[])
            .unwrap();
        let result = ask(&mut acp, 10, "session/prompt", prompt, &mut said);
        said.extend(acp.turn_end(Some(&result), None));
        let _ = child.kill();
        let _ = child.wait();
        assert!(
            said.iter()
                .any(|e| matches!(e, ChatEvent::Tool { summary, .. } if summary.ends_with("one.txt")))
        );
        assert!(
            said.iter()
                .any(|e| matches!(e, ChatEvent::Message { text } if text.contains('a')))
        );
        assert!(matches!(said.last(), Some(ChatEvent::TurnEnd { error: None, .. })));
    }
}
