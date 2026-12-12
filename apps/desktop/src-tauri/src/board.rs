//! The task boards as an MCP server, for Claude Code, Codex or any MCP client: `http://127.0.0.1:9130/mcp`
//! (streamable HTTP, plain JSON answers). It reads and writes through the store, as the UI does, and tells the UI so the
//! board follows. Only this Mac reaches it: it listens on 127.0.0.1, and refuses a request whose Host is not that
//! address (DNS rebinding) or that comes from a web page (an Origin header).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::store::{Data, Project, Store};
use crate::tasks::{self, NewTask, Priority, Size, Status, TaskFields, TaskType};

pub const PORT: u16 = 9130;

/// Starts the server; nothing when the port is taken (another AVA runs).
pub fn start(app: AppHandle) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", PORT)) else {
        return;
    };
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || serve(stream, &app));
        }
    });
}

/// The address an MCP client is given.
#[tauri::command]
pub fn board_mcp_url() -> String {
    format!("http://127.0.0.1:{PORT}/mcp")
}

/// The environment variable that carries the project an agent works in, sent to the server as a bearer token.
pub const PROJECT_VARIABLE: &str = "AVA_PROJECT_ID";
/// The agent AVA started in a terminal (`claude`, `codex`), sent as the `X-Ava-Agent` header.
pub const AGENT_VARIABLE: &str = "AVA_AGENT";
/// The git branch it started on, sent as the `X-Ava-Branch` header: claims on a shared board are by branch.
pub const BRANCH_VARIABLE: &str = "AVA_BRANCH";
/// The environment variable that carries the team member an agent runs as, sent in the `X-AVA-Member` header.
pub const MEMBER_VARIABLE: &str = "AVA_MEMBER_ID";
/// The header that says which team member calls (`bots::Member::id`), or `hermes`.
pub const MEMBER_HEADER: &str = "X-AVA-Member";

/// Who calls the server: the project an agent was launched in (bearer token) and the team member it runs as, or
/// Hermes. Both are empty for an agent started outside AVA.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Caller {
    pub project: Option<String>,
    pub member: Option<String>,
    /// The agent AVA started (`AVA_AGENT`): the author of its changes when it is no team member.
    pub agent: Option<String>,
    /// The git branch it started on (`AVA_BRANCH`): its claims on a shared board.
    pub branch: Option<String>,
}

impl Caller {
    pub fn hermes(&self) -> bool {
        self.member.as_deref() == Some(crate::bots::HERMES)
    }

    /// The project's orchestrator session (`X-AVA-Member: orchestrator`): it leads its project's board and team.
    pub fn orchestrator(&self) -> bool {
        self.project.is_some() && self.member.as_deref() == Some(crate::bots::ORCHESTRATOR)
    }

    /// The team member's id, Hermes and the orchestrator aside.
    pub fn member_id(&self) -> Option<&str> {
        self.member
            .as_deref()
            .filter(|m| *m != crate::bots::HERMES && *m != crate::bots::ORCHESTRATOR)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum McpState {
    Missing,
    Added,
    /// Added before agents said which project they work in: added again, it does.
    Outdated,
}

/// Whether an agent already has the boards among its MCP servers: its own CLI says (`mcp get ava-boards`).
#[tauri::command]
pub async fn board_mcp_status(
    store: tauri::State<'_, Store>,
    agent: crate::agents::AgentKind,
) -> Result<McpState, String> {
    use crate::agents::AgentKind;
    if !matches!(agent, AgentKind::Claude | AgentKind::Codex) {
        return Ok(McpState::Missing);
    }
    let (program, env) = crate::agents::active_launch(&store, agent)?;
    crate::github::blocking(move || {
        let mut command = std::process::Command::new(program);
        command.args(["mcp", "get", "ava-boards"]);
        for (key, value) in env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        let Some(out) = crate::agents::run(&mut command, std::time::Duration::from_secs(20)) else {
            return Ok(McpState::Missing);
        };
        if !out.status.success() {
            return Ok(McpState::Missing);
        }
        // Codex gets the project when AVA launches it (`codex_args`); Claude Code, from the headers added here.
        // Installs from before the agent header are outdated too.
        let said = String::from_utf8_lossy(&out.stdout);
        Ok(
            if agent == AgentKind::Claude
                && !(said.contains(PROJECT_VARIABLE)
                    && said.contains("X-Ava-Agent")
                    && said.contains(MEMBER_VARIABLE)
                    && said.contains("X-Ava-Branch"))
            {
                McpState::Outdated
            } else {
                McpState::Added
            },
        )
    })
    .await
}

/// Adds the boards to an agent's MCP servers, for every project (user scope), through its own CLI.
#[tauri::command]
pub fn board_mcp_install(store: tauri::State<'_, Store>, agent: crate::agents::AgentKind) -> Result<(), String> {
    use crate::agents::AgentKind;
    let url = board_mcp_url();
    let header = format!("Authorization: Bearer ${{{PROJECT_VARIABLE}:-}}");
    let agent_header = format!("X-Ava-Agent: ${{{AGENT_VARIABLE}:-}}");
    let member = format!("{MEMBER_HEADER}: ${{{MEMBER_VARIABLE}:-}}");
    let branch_header = format!("X-Ava-Branch: ${{{BRANCH_VARIABLE}:-}}");
    let args: Vec<&str> = match agent {
        AgentKind::Claude => vec![
            "mcp",
            "add",
            "--scope",
            "user",
            "--transport",
            "http",
            "ava-boards",
            &url,
            "--header",
            &header,
            "--header",
            &agent_header,
            "--header",
            &member,
            &branch_header,
        ],
        AgentKind::Codex => vec!["mcp", "add", "ava-boards", "--url", &url],
        _ => return Err("Only Claude Code and Codex are set up from AVA; give the address to the others.".into()),
    };
    let (program, env) = crate::agents::active_launch(&store, agent)?;
    let cli = |args: &[&str]| {
        let mut command = std::process::Command::new(&program);
        command.args(args);
        for (key, value) in &env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            };
        }
        command.output().map_err(|e| e.to_string())
    };
    // An older entry without the project header goes first.
    if agent == AgentKind::Claude {
        let _ = cli(&["mcp", "remove", "--scope", "user", "ava-boards"]);
    }
    let out = cli(&args)?;
    let said = String::from_utf8_lossy(&out.stderr).to_string() + &String::from_utf8_lossy(&out.stdout);
    // Already added: nothing to do.
    if out.status.success() || said.contains("already exists") {
        Ok(())
    } else {
        Err(said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("The agent refused.")
            .trim()
            .to_owned())
    }
}

/// What Codex is told when AVA launches it in a project: AVA's editor as an MCP server (`ava-ide`), and the project for
/// the boards, if it has them.
pub fn codex_args(codex_home: Option<&std::path::Path>) -> Vec<String> {
    let mut args = vec![
        "-c".to_owned(),
        format!("mcp_servers.ava-ide.url=\"http://127.0.0.1:{PORT}/ide\""),
    ];
    args.extend(board_args(codex_home));
    args
}

fn board_args(codex_home: Option<&std::path::Path>) -> Vec<String> {
    let home = codex_home.map_or_else(|| crate::agents::home().join(".codex"), std::path::Path::to_path_buf);
    let has_boards = std::fs::read_to_string(home.join("config.toml"))
        .is_ok_and(|config| config.contains("[mcp_servers.ava-boards]"));
    if has_boards {
        vec![
            "-c".into(),
            format!("mcp_servers.ava-boards.bearer_token_env_var=\"{PROJECT_VARIABLE}\""),
            "-c".into(),
            format!(
                "mcp_servers.ava-boards.env_http_headers={{ \"X-Ava-Agent\" = \"{AGENT_VARIABLE}\", \"{MEMBER_HEADER}\" = \"{MEMBER_VARIABLE}\", \"X-Ava-Branch\" = \"{BRANCH_VARIABLE}\" }}"
            ),
        ]
    } else {
        Vec::new()
    }
}

fn serve(mut stream: TcpStream, app: &AppHandle) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let Ok(reader_stream) = stream.try_clone() else { return };
    let mut reader = BufReader::new(reader_stream);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut words = line.split_whitespace();
    let method = words.next().unwrap_or_default().to_owned();
    // `/ide`: AVA's editor for Codex and other agents (ide.rs); `/events`, what agents do (events.rs); anything else,
    // the boards.
    let path = words.next().unwrap_or_default().to_owned();
    let under =
        |root: &str| path == root || path.starts_with(&format!("{root}/")) || path.starts_with(&format!("{root}?"));
    let (editor, events) = (under("/ide"), under("/events"));
    let (mut length, mut host, mut origin) = (0usize, String::new(), false);
    // The project an agent launched by AVA works in, sent as a bearer token (`AVA_PROJECT_ID`), and the member it runs
    // as (`AVA_MEMBER_ID`).
    let mut caller = Caller::default();
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
            break;
        }
        let Some((name, value)) = header.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.parse().unwrap_or(0),
            "host" => host = value.to_owned(),
            "origin" => origin = true,
            "x-ava-agent" => caller.agent = Some(value.to_owned()).filter(|v| !v.is_empty()),
            "x-ava-branch" => caller.branch = Some(value.to_owned()).filter(|v| !v.is_empty()),
            "authorization" => {
                caller.project = value
                    .strip_prefix("Bearer ")
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_owned);
            }
            "x-ava-member" => caller.member = Some(value.to_owned()).filter(|v| !v.is_empty()),
            _ => {}
        }
    }
    // This Mac, or Hermes in Docker reaching it (`host.docker.internal`). A page in a browser sends an Origin: refused.
    let local = [
        format!("127.0.0.1:{PORT}"),
        format!("localhost:{PORT}"),
        format!("host.docker.internal:{PORT}"),
    ];
    if origin || !local.contains(&host) {
        return reply(&mut stream, "403 Forbidden", None);
    }
    if method != "POST" {
        return reply(&mut stream, "405 Method Not Allowed", None);
    }
    // A hook's payload carries the file an agent writes: more room there.
    let limit = if events { 8 << 20 } else { 1 << 20 };
    let mut body = vec![0; length.min(limit)];
    if reader.read_exact(&mut body).is_err() {
        return;
    }
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return reply(&mut stream, "400 Bad Request", None);
    };
    if events {
        crate::events::posted(app, &request, caller.project.as_deref(), caller.member.as_deref());
        return reply(&mut stream, "202 Accepted", None);
    }
    let answered = if editor {
        crate::ide::mcp_answer(&request, app)
    } else {
        answer(&request, app, &caller)
    };
    match answered {
        Some(answer) => reply(&mut stream, "200 OK", Some(answer)),
        None => reply(&mut stream, "202 Accepted", None),
    }
}

fn reply(stream: &mut TcpStream, status: &str, body: Option<Value>) {
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
}

/// The JSON-RPC answer; `None` for a notification.
/// The author of an agent's changes: `agent/claude`, or `agent` when it did not say which it is.
fn actor_of(agent: Option<&str>) -> String {
    match agent {
        Some(kind) if kind.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') && kind.len() <= 32 => {
            format!("{}/{kind}", tasks::AGENT)
        }
        _ => tasks::AGENT.to_owned(),
    }
}

fn answer(request: &Value, app: &AppHandle, caller: &Caller) -> Option<Value> {
    let id = request.get("id")?.clone();
    let method = request.get("method").and_then(Value::as_str).unwrap_or_default();
    let result = match method {
        "initialize" => json!({
            "protocolVersion": request.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-03-26")),
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "ava-code-boards", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "The task boards of the projects in AVA Code and their teams of agents: the shared state \
                of the work, which tasks there are, who holds each one and what the team says to each other. The \
                user reads the same board and messages in AVA.",
        }),
        "tools/list" => {
            let mut all = tools();
            // A team member sees its own work; setting up teams and bots is for Hermes and the user's agents.
            let member = caller.member_id().is_some();
            all.extend(
                crate::workforce::tools()
                    .into_iter()
                    .filter(|t| !member || crate::workforce::MEMBER_TOOLS.contains(&t["name"].as_str().unwrap_or(""))),
            );
            json!({ "tools": all })
        }
        "tools/call" => {
            let name = request
                .pointer("/params/name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let args = request.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            match call(name, &args, app, caller) {
                Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }
        }
        "ping" => json!({}),
        _ => {
            return Some(json!({
                "jsonrpc": "2.0", "id": id,
                "error": { "code": -32601, "message": format!("{method} is not supported") },
            }));
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

const STATUSES: [&str; 8] = [
    "backlog",
    "draft",
    "todo",
    "inProgress",
    "inTesting",
    "inReview",
    "waitingForMerge",
    "done",
];

fn tools() -> Vec<Value> {
    let project = json!({ "type": "string", "description": "The project's id or name." });
    let status = json!({ "type": "string", "enum": STATUSES });
    let priority = json!({
        "type": "string",
        "enum": ["urgent", "high", "medium", "low", "none"],
        "description": "How pressing it is: the board sorts and the user triages by it. Set it.",
    });
    let services = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "The project's services (repositories, packages) the task is about, by id or name \
            (list_projects gives them); empty for none. Set it when the project has services: the board groups and \
            filters by them. A sub-task takes its parent's when left out.",
    });
    let tags = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "Free labels (design, payments, auth…), the area of the work: the user filters by them. The \
            whole list, empty for none. Never people: they are assignees. Never the task's type: it has its own \
            field. A sub-task takes its parent's when left out.",
    });
    let size = json!({
        "type": "string",
        "enum": ["XS", "S", "M", "L", "XL", "none"],
        "description": "How big it is, as a T-shirt size: XS up to 30 minutes of work, S up to 2 hours, M up to a \
            day, L up to 3 days, XL more (split an XL into sub-tasks). The user plans with it: set it. A parent's \
            sub-tasks add up as points, XS 1, S 2, M 3, L 5, XL 8 (`points` in list_tasks).",
    });
    let kind = json!({
        "type": "string",
        "enum": ["epic", "feature", "bug", "chore", "improvement"],
        "description": "What kind of work it is; feature by default, so say it when it is not one. An epic is a \
            large task split into sub-tasks.",
    });
    let assignees = json!({
        "type": "array",
        "items": { "type": "string" },
        "description": "Everyone on it, people and bots alike, by name or id (list_tasks and list_projects show \
            them): `you` for the user, a team member's bot name, a teammate's name (added to the project when new), \
            `Bot (Owner)` for someone's bot. The whole list, empty for nobody. Team members given a task are told. \
            A team member that starts a task (claim_task, or status inProgress) is added to it.",
    });
    vec![
        json!({
            "name": "list_projects",
            "description": "The projects in AVA Code: id, name, folder on this Mac, services, tasks per status, the people \
                and bots tasks can be assigned to (`people`), whether it is the project you were launched in (`yours`) \
                and whether you may write to its board (`writable`).",
            "inputSchema": { "type": "object", "properties": {} },
        }),
        json!({
            "name": "list_tasks",
            "description": "A project's board: every task with its id, key (STO-12), type, status, priority, size \
                (XS to XL; and `points`, its size with its sub-tasks' as points, for a parent), version, parent, links, \
                services, tags, assignees (by name), description, checklist progress and comments. Archived tasks are \
                left out unless `archived` is true, which lists only them.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "archived": { "type": "boolean", "description": "List the archived tasks instead." },
                },
                "required": ["project"],
            },
        }),
        json!({
            "name": "create_task",
            "description": "Adds a task to a project's board, or a sub-task under parent_id. Give it everything the \
                user plans and filters with, not only a title: type, priority, size, tags, assignees and services \
                (when the project has some). The answer lists what is still missing; set it with update_task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "title": { "type": "string" },
                    "description": { "type": "string", "description": "Markdown." },
                    "status": status,
                    "type": kind,
                    "priority": priority,
                    "version": { "type": "string", "description": "The version that ships it, e.g. 0.2.0." },
                    "services": services,
                    "tags": tags,
                    "assignees": assignees,
                    "size": size,
                    "parent_id": { "type": "string" },
                },
                "required": ["project", "title"],
            },
        }),
        json!({
            "name": "update_task",
            "description": "Changes a task: its status (to move it on the board), type, title, description, priority, \
                size, tags, services, pull request or issue link, assignees, parent. Fields left out stay as they are. \
                `task_id` takes the id, the key (STO-12) or the number (12): use the key in branch names and commits. \
                The description's `- [ ]` list is the task's checklist; tick items with `- [x]`. When you start a task \
                (inProgress), make sure it has a size and an assignee: the answer says what is still missing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "status": status,
                    "type": kind,
                    "title": { "type": "string" },
                    "description": { "type": "string", "description": "Markdown." },
                    "priority": priority,
                    "pull_request": { "type": "string", "description": "A URL, or empty to remove it." },
                    "issue": { "type": "string", "description": "A URL, or empty to remove it." },
                    "version": { "type": "string", "description": "The version that ships it, or empty to remove it." },
                    "due": { "type": "string", "description": "When it is due, YYYY-MM-DD, or empty to remove it." },
                    "services": services,
                    "tags": tags,
                    "size": size,
                    "blocked_by": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "The ids of the tasks that must be done before this one (it requires them); \
                            all of them, empty for none.",
                    },
                    "assignees": assignees,
                    "parent_id": {
                        "type": "string",
                        "description": "Moves the task under this one, with its sub-tasks; empty puts it back on the \
                            board.",
                    },
                },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "add_comment",
            "description": "Comments on a task (Markdown), as a teammate would: what you found, what is left, a question \
                for the user. It shows in the task's activity in AVA.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "body": { "type": "string", "description": "Markdown." },
                },
                "required": ["project", "task_id", "body"],
            },
        }),
        json!({
            "name": "archive_task",
            "description": "Takes a task and its sub-tasks off the board, kept to read again; `archived: false` \
                brings them back. Prefer it to delete_task for work that is finished or dropped.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "task_id": { "type": "string" },
                    "archived": { "type": "boolean", "description": "False to bring it back. Default true." },
                },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "delete_task",
            "description": "Deletes a task and its sub-tasks for good. Only when the user asks for it; otherwise \
                archive_task.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "task_id": { "type": "string" } },
                "required": ["project", "task_id"],
            },
        }),
        json!({
            "name": "release_task",
            "description": "Releases your claim on a shared board's task, when you are done or stop working on it.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "task_id": { "type": "string" } },
                "required": ["project", "task_id"],
            },
        }),
    ]
}

fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<String, String> {
    let store = app.state::<Store>();
    let by = |d: &Data| actor(d, caller);
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let changed = |project: Project| {
        let _ = app.emit("project-changed", &project);
        project
    };
    match name {
        "list_projects" => Ok(store.read(|d| {
            let projects: Vec<Value> = d
                .projects
                .iter()
                .map(|p| {
                    let mut counts = serde_json::Map::new();
                    for task in p.tasks.iter().filter(|t| !t.archived) {
                        let key = serde_json::to_value(task.status).unwrap_or_default();
                        let key = key.as_str().unwrap_or_default().to_owned();
                        let n = counts.get(&key).and_then(Value::as_u64).unwrap_or(0);
                        counts.insert(key, json!(n + 1));
                    }
                    let services: Vec<Value> = p
                        .services
                        .iter()
                        .map(|s| json!({ "id": s.id, "name": s.name }))
                        .collect();
                    json!({
                        "id": p.id,
                        "name": p.name,
                        "folder": p.workspace.as_ref().or(p.path.as_ref()),
                        "services": services,
                        "tasks": counts,
                        "yours": caller.project.as_deref() == Some(p.id.as_str()),
                        "writable": may_write(d, caller, &p.id),
                        "team": p.team.members.len(),
                        "people": crate::assignees::everyone(d, p),
                        "wipLimits": p.settings.get("board.wipLimits"),
                    })
                })
                .collect();
            json!(projects).to_string()
        })),
        "list_tasks" => {
            let project = text("project").unwrap_or_default();
            let archived = args.get("archived").and_then(Value::as_bool).unwrap_or(false);
            store.read(|d| {
                let p = resolve(&d.projects, &project)?;
                // The activity log stays in AVA: long, and the comments say what matters.
                let tasks: Vec<Value> = p
                    .tasks
                    .iter()
                    .filter(|t| t.archived == archived)
                    .map(|t| {
                        let mut task = json!(t);
                        if let Some(task) = task.as_object_mut() {
                            task.remove("activity");
                            task.remove("githubPeople");
                            let total = tasks::total_points(p, &t.id);
                            if total.is_some() && total != t.size.map(Size::points) {
                                task.insert("points".into(), json!(total));
                            }
                            let names: Vec<String> =
                                t.assignees.iter().map(|a| crate::assignees::name_of(d, p, a)).collect();
                            task.insert("assignees".into(), json!(names));
                            task.insert("key".into(), json!(tasks::key_of(p, t)));
                            let (done, total) = tasks::checklist(&t.description);
                            if total > 0 {
                                task.insert("checklist".into(), json!({ "done": done, "total": total }));
                            }
                            // Not to be started yet: the tasks it waits on.
                            let waiting: Vec<&str> = tasks::open_blockers(p, t).iter().map(|b| b.id.as_str()).collect();
                            if !waiting.is_empty() {
                                task.insert("waitingOn".into(), json!(waiting));
                            }
                        }
                        task
                    })
                    .collect();
                Ok(json!(tasks).to_string())
            })
        }
        "create_task" => {
            let project = text("project").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let assignees = assignees_of(d, index, args)?;
                let p = &mut d.projects[index];
                let task = NewTask {
                    title: text("title").unwrap_or_default(),
                    parent_id: text("parent_id"),
                    status: text("status").map(|s| parse::<Status>(&s)).transpose()?,
                    service_id: None,
                    priority: None,
                    version: None,
                    kind: text("type").map(|k| parse::<TaskType>(&k)).transpose()?,
                    tags: tags_of(args.get("tags")).unwrap_or_default(),
                    starter: starter(p, caller),
                };
                tasks::create(p, task, crate::projects::now(), &actor)?;
                let created = p.tasks.last().map(|t| t.id.clone()).unwrap_or_default();
                let description = text("description");
                let priority = priority(text("priority"))?;
                let version = text("version");
                let services = services_of(p, args.get("services"))?;
                let size = size_of(args)?;
                if description.is_some()
                    || priority.is_some()
                    || version.is_some()
                    || services.is_some()
                    || assignees.is_some()
                    || size.is_some()
                {
                    let task = p.tasks.last().ok_or("The task was not created.")?;
                    let mut fields = TaskFields::of(task);
                    fields.starter = starter(p, caller);
                    fields.description = description.unwrap_or_default();
                    fields.priority = priority.flatten();
                    fields.version = version;
                    if services.is_some() {
                        fields.service_ids = services;
                    }
                    if assignees.is_some() {
                        fields.assignees.clone_from(&assignees);
                    }
                    if let Some(size) = size {
                        fields.size = Some(size);
                    }
                    tasks::update(p, &created, fields, &actor)?;
                }
                let note = wip_note(p, &created) + &missing_note(p, &created, args.get("type").is_some(), false);
                let given = members_given(p, &created, &[]);
                Ok((p.clone(), created, given, note))
            })?;
            let (project, created, given, note) = project;
            let project_id = project.id.clone();
            changed(project);
            for member in given {
                crate::workforce::tell_assigned(app, caller, &project_id, &created, &member);
            }
            Ok(format!("Created task {created}.{note}"))
        }
        "update_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
                let mut fields = TaskFields::of(task);
                fields.starter = starter(p, caller);
                if let Some(status) = text("status") {
                    fields.status = parse(&status)?;
                    if fields.status == Status::Done
                        && task.status != Status::Done
                        && caller.member_id().is_some()
                        && !crate::workforce::agents_finish(p)
                    {
                        return Err("In this project the user moves tasks to done: send a `result` message \
                                    (send_message), the task goes to review."
                            .into());
                    }
                }
                if let Some(title) = text("title") {
                    fields.title = title;
                }
                if let Some(description) = text("description") {
                    fields.description = description;
                }
                if let Some(priority) = priority(text("priority"))? {
                    fields.priority = priority;
                }
                if let Some(url) = text("pull_request") {
                    fields.pull_request = Some(url);
                }
                if let Some(url) = text("issue") {
                    fields.issue = Some(url);
                }
                if let Some(version) = text("version") {
                    fields.version = Some(version);
                }
                if let Some(due) = text("due") {
                    fields.due = Some(due);
                }
                if let Some(services) = services_of(p, args.get("services"))? {
                    fields.service_ids = Some(services);
                }
                if let Some(tags) = tags_of(args.get("tags")) {
                    fields.tags = Some(tags);
                }
                if let Some(ids) = tags_of(args.get("blocked_by")) {
                    fields.blocked_by = Some(ids);
                }
                if let Some(size) = size_of(args)? {
                    fields.size = Some(size);
                }
                if let Some(kind) = text("type") {
                    fields.kind = Some(parse(&kind)?);
                }
                let before = d.projects[index]
                    .tasks
                    .iter()
                    .find(|t| t.id == id)
                    .map(|t| t.assignees.clone())
                    .unwrap_or_default();
                let was = d.projects[index].tasks.iter().find(|t| t.id == id).map(|t| t.status);
                if let Some(list) = assignees_of(d, index, args)? {
                    // `assignee` alone, from agents that knew only it, adds one.
                    fields.assignees = Some(if args.get("assignees").is_some() {
                        list
                    } else {
                        before.iter().chain(&list).cloned().collect()
                    });
                }
                let p = &mut d.projects[index];
                let starting = fields.status == Status::InProgress && was != Some(Status::InProgress);
                // A team member that starts a task takes it, unless it said who is on it.
                if starting
                    && args.get("assignees").is_none()
                    && let Some(me) = starter(p, caller)
                {
                    let mut list = fields.assignees.take().unwrap_or_else(|| before.clone());
                    if !list.contains(&me) {
                        list.push(me);
                    }
                    fields.assignees = Some(list);
                }
                tasks::update(p, &id, fields, &actor)?;
                let given = members_given(p, &id, &before);
                if let Some(parent) = text("parent_id") {
                    tasks::reparent(p, &id, Some(parent), &actor)?;
                }
                let mut note = if was == p.tasks.iter().find(|t| t.id == id).map(|t| t.status) {
                    String::new()
                } else {
                    wip_note(p, &id)
                };
                note += &missing_note(p, &id, true, !starting);
                Ok((p.clone(), given, id, note))
            })?;
            let (project, given, id, note) = project;
            let project_id = project.id.clone();
            changed(project);
            for member in given {
                crate::workforce::tell_assigned(app, caller, &project_id, &id, &member);
            }
            Ok(format!("Updated task {id}.{note}"))
        }
        "add_comment" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let body = text("body").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                tasks::comment(p, &id, &body, &actor)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("Commented on task {id}."))
        }
        "archive_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let archived = args.get("archived").and_then(Value::as_bool).unwrap_or(true);
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let actor = by(d);
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
                let mut fields = TaskFields::of(task);
                fields.archived = archived;
                tasks::update(p, &id, fields, &actor)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("{} task {id}.", if archived { "Archived" } else { "Restored" }))
        }
        "delete_task" => {
            let project = text("project").unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let project = store.write(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                let p = &mut d.projects[index];
                let id = tasks::task_id(p, &id).ok_or("No task has this id, key or number.")?;
                tasks::delete(p, &id)?;
                Ok(p.clone())
            })?;
            changed(project);
            Ok(format!("Deleted task {id} and its sub-tasks."))
        }
        // On a shared board, a claim is the team's, on its sync server; elsewhere `claim_task` is the workforce's.
        "claim_task" | "release_task"
            if name == "release_task"
                || store.read(|d| {
                    let project = text("project").or_else(|| caller.project.clone()).unwrap_or_default();
                    position(&d.projects, &project).is_ok_and(|i| d.projects[i].shared.is_some())
                }) =>
        {
            let project = text("project").or_else(|| caller.project.clone()).unwrap_or_default();
            let id = text("task_id").unwrap_or_default();
            let (project, actor) = store.read(|d| {
                let index = position(&d.projects, &project)?;
                guard(d, caller, index)?;
                Ok::<_, String>((d.projects[index].clone(), by(d)))
            })?;
            if !project.tasks.iter().any(|t| t.id == id) {
                return Err(format!("{} has no task {id}.", project.name));
            }
            if project.shared.is_none() {
                return Err("This board is not shared: there is no claim to release.".into());
            }
            if name != "claim_task" {
                return crate::sync::release(&project, &id);
            }
            let kind = caller.agent.clone().unwrap_or_default();
            let session = text("session")
                .or_else(|| caller.branch.clone())
                .ok_or("Say which git branch you work on: the session argument.")?;
            let said = crate::sync::claim(&project, &id, &kind, &session)?;
            // The claimer here: the team member the agent runs as, else the user whose agent it is.
            let claimer = starter(&project, caller).unwrap_or_else(|| tasks::YOU.to_owned());
            let project = start_claimed(&store, &project.id, &id, &claimer, &actor).map(changed)?;
            Ok(said + &missing_note(&project, &id, true, false))
        }
        _ => crate::workforce::call(name, args, app, caller)
            .unwrap_or_else(|| Err(format!("{name} is not a tool of AVA Code's boards."))),
    }
}

/// What to tell an agent whose task now sits in a column over its WIP limit.
fn wip_note(project: &Project, id: &str) -> String {
    let Some(status) = project.tasks.iter().find(|t| t.id == id).map(|t| t.status) else {
        return String::new();
    };
    let count = tasks::in_column(project, status);
    match tasks::wip_limit(project, status) {
        Some(limit) if count > limit as usize => format!(
            " Note: {} has {count} tasks, over its WIP limit of {limit}.",
            status.label()
        ),
        _ => String::new(),
    }
}

/// A `size` argument (XS to XL, `none` removes it): `None` when left out. Agents that still send an `estimate` in
/// hours (2, 1.5, "1h30", "45m") get the size it stands for.
fn size_of(args: &Value) -> Result<Option<Option<Size>>, String> {
    if let Some(value) = args.get("size").filter(|v| !v.is_null()) {
        let text = value.as_str().unwrap_or_default().trim();
        if text.is_empty() || text.eq_ignore_ascii_case("none") {
            return Ok(Some(None));
        }
        return Size::parse(text)
            .map(|s| Some(Some(s)))
            .ok_or_else(|| "The size is XS, S, M, L or XL (or none).".into());
    }
    let Some(value) = args.get("estimate").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    if let Some(size) = value.as_str().and_then(Size::parse) {
        return Ok(Some(Some(size)));
    }
    let minutes = match value {
        Value::Number(n) => n
            .as_f64()
            .filter(|h| h.is_finite() && *h >= 0.0 && *h <= f64::from(tasks::MAX_ESTIMATE / 60))
            .map(|h| (h * 60.0).round() as u32),
        Value::String(text) => tasks::duration(text),
        _ => None,
    }
    .ok_or("The size is XS, S, M, L or XL.")?;
    Ok(Some(Some(minutes).filter(|m| *m > 0).map(Size::of_minutes)))
}

/// What an agent left out of a task the user plans with, as a note for its answer: empty when nothing is, or when the
/// task is done or archived. `type_given`: whether it said the type (it defaults to feature). `light`: only the size
/// and the assignees, for an ordinary update.
pub(crate) fn missing_note(project: &Project, id: &str, type_given: bool, light: bool) -> String {
    let Some(task) = project.tasks.iter().find(|t| t.id == id) else {
        return String::new();
    };
    if task.status == Status::Done || task.archived {
        return String::new();
    }
    let mut missing = Vec::new();
    if !light && !type_given {
        missing.push("type");
    }
    if !light && task.priority.is_none() {
        missing.push("priority");
    }
    if task.size.is_none() {
        missing.push("size");
    }
    if !light && task.tags.is_empty() {
        missing.push("tags");
    }
    if task.assignees.is_empty() {
        missing.push("assignees");
    }
    if !light && task.service_ids.is_empty() && !project.services.is_empty() {
        missing.push("services");
    }
    if missing.is_empty() {
        return String::new();
    }
    format!(
        " Missing: {} — set {} with update_task.",
        missing.join(", "),
        if missing.len() == 1 { "it" } else { "them" }
    )
}

/// A claimed task has its claimer among its assignees, and one waiting (backlog, draft, to do) is now in progress.
fn start_claimed(
    store: &Store,
    project_id: &str,
    task_id: &str,
    claimer: &str,
    actor: &str,
) -> Result<Project, String> {
    store.write(|d| {
        let p = crate::projects::find(d, project_id)?;
        let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("The task is gone.")?;
        let waiting = matches!(task.status, Status::Backlog | Status::Draft | Status::Todo);
        let assigned = task.assignees.iter().any(|a| a == claimer);
        if waiting || !assigned {
            let mut fields = TaskFields::of(task);
            if waiting {
                fields.status = Status::InProgress;
            }
            if !assigned {
                fields.assignees = Some([task.assignees.clone(), vec![claimer.to_owned()]].concat());
            }
            tasks::update(p, task_id, fields, actor)?;
        }
        Ok(p.clone())
    })
}

/// Who takes a task the caller puts in progress with no one on it: the team member the agent runs as, when it is one
/// of the project's; `None` for the user whose agent it is.
fn starter(project: &Project, caller: &Caller) -> Option<String> {
    caller
        .member_id()
        .filter(|m| project.team.members.iter().any(|x| x.id == *m))
        .map(str::to_owned)
}

/// A `tags` argument: strings, or nothing when left out.
fn tags_of(value: Option<&Value>) -> Option<Vec<String>> {
    value?
        .as_array()
        .map(|tags| tags.iter().filter_map(Value::as_str).map(str::to_owned).collect())
}

/// Which boards agents may write to. An agent launched by AVA in a project writes to that project's board and the
/// boards linked from it; any other agent, as `outside` says. Reading is open to all.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardAccess {
    /// A project's agents may also write to these boards: `from` → `to`.
    #[serde(default)]
    pub links: Vec<BoardLink>,
    /// Agents not launched from a project in AVA (a terminal elsewhere) may write to every board.
    #[serde(default = "yes")]
    pub outside: bool,
    /// Hermes, the orchestrator, may write to every board and change the teams.
    #[serde(default = "yes")]
    pub orchestrator: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoardLink {
    pub from: String,
    pub to: String,
}

fn yes() -> bool {
    true
}

impl Default for BoardAccess {
    fn default() -> Self {
        Self {
            links: Vec::new(),
            outside: true,
            orchestrator: true,
        }
    }
}

impl BoardAccess {
    pub(crate) fn may_write(&self, caller: Option<&str>, target: &str, data: &Data) -> bool {
        match caller.filter(|c| data.projects.iter().any(|p| p.id == *c)) {
            Some(from) => from == target || self.links.iter().any(|l| l.from == from && l.to == target),
            None => self.outside,
        }
    }
}

/// Whether the caller may write to the target's board: Hermes as the orchestrator rule says, the others as the boards'.
pub(crate) fn may_write(data: &Data, caller: &Caller, target: &str) -> bool {
    let access = &data.settings.board_access;
    if caller.hermes() {
        return access.orchestrator;
    }
    access.may_write(caller.project.as_deref(), target, data)
}

/// The name written in a task's activity for the caller: its bot's name, Hermes, or "agent".
pub(crate) fn actor(data: &Data, caller: &Caller) -> String {
    if caller.hermes() {
        return "Hermes".into();
    }
    if caller.orchestrator() {
        return "Orchestrator".into();
    }
    caller
        .member_id()
        .and_then(|m| {
            let project = data.projects.iter().find(|p| Some(&p.id) == caller.project.as_ref())?;
            project.team.members.iter().any(|x| x.id == m).then_some(project)
        })
        .map_or_else(
            || actor_of(caller.agent.as_deref()),
            |project| crate::bots::display_name(data, project, caller.member_id().unwrap_or_default()),
        )
}

/// The `assignees` an agent names (or the one `assignee` of older agents), as ids: `None` when left out. New names
/// join the project's people.
fn assignees_of(data: &mut Data, index: usize, args: &Value) -> Result<Option<Vec<String>>, String> {
    let names: Vec<String> = match (args.get("assignees"), args.get("assignee").and_then(Value::as_str)) {
        (Some(list), _) => tags_of(Some(list)).ok_or("`assignees` is a list of names.")?,
        (None, Some(one)) => vec![one.to_owned()],
        (None, None) => return Ok(None),
    };
    names
        .iter()
        .filter(|n| !n.trim().is_empty())
        .map(|n| crate::assignees::resolve(data, index, n))
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// The team members on the task that were not among `before`: they are told.
fn members_given(project: &Project, task_id: &str, before: &[String]) -> Vec<String> {
    project
        .tasks
        .iter()
        .find(|t| t.id == task_id)
        .map(|t| {
            t.assignees
                .iter()
                .filter(|a| !before.contains(a) && project.team.members.iter().any(|m| &m.id == *a))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

/// A team member's writes need it to be in its project's team, and enabled.
pub(crate) fn check_member(data: &Data, caller: &Caller) -> Result<(), String> {
    let Some(member) = caller.member_id() else {
        return Ok(());
    };
    let found = data
        .projects
        .iter()
        .find(|p| Some(&p.id) == caller.project.as_ref())
        .and_then(|p| p.team.members.iter().find(|m| m.id == member));
    match found {
        Some(m) if m.enabled => Ok(()),
        Some(_) => Err("You are disabled in this project's team: AVA refuses your writes. Tell the user.".into()),
        None => Err("You are not in this project's team anymore: AVA refuses your writes.".into()),
    }
}

pub(crate) fn guard(data: &Data, caller: &Caller, index: usize) -> Result<(), String> {
    check_member(data, caller)?;
    let target = &data.projects[index];
    if may_write(data, caller, &target.id) {
        return crate::sync::check_writable(target);
    }
    if caller.hermes() {
        return Err(
            "Hermes may not write to the boards: the user turned it off in AVA, Settings, Integrations.".into(),
        );
    }
    let from = caller
        .project
        .as_deref()
        .and_then(|c| data.projects.iter().find(|p| p.id == c));
    Err(match from {
        Some(from) => format!(
            "You work in {}: you may write to its board, not to {}'s. The user links boards in AVA, Settings, \
             Integrations.",
            from.name, target.name
        ),
        None => format!(
            "Only agents launched from a project in AVA may write to the boards; {}'s is read-only here.",
            target.name
        ),
    })
}

#[tauri::command]
pub fn board_access(store: tauri::State<'_, Store>) -> BoardAccess {
    store.read(|d| d.settings.board_access.clone())
}

#[tauri::command]
pub fn set_board_access(store: tauri::State<'_, Store>, access: BoardAccess) -> Result<BoardAccess, String> {
    store.write(|d| {
        let mut access = access;
        let known = |id: &str| d.projects.iter().any(|p| p.id == id);
        access
            .links
            .retain(|l| l.from != l.to && known(&l.from) && known(&l.to));
        access.links.dedup();
        d.settings.board_access = access.clone();
        Ok(access)
    })
}

/// The services named, by id or name: `None` when not given.
fn services_of(project: &Project, value: Option<&Value>) -> Result<Option<Vec<String>>, String> {
    let Some(list) = value.and_then(Value::as_array) else {
        return Ok(None);
    };
    list.iter()
        .filter_map(Value::as_str)
        .map(|key| {
            project
                .services
                .iter()
                .find(|s| s.id == key || s.name.eq_ignore_ascii_case(key))
                .map(|s| s.id.clone())
                .ok_or_else(|| format!("No service is called {key}: see list_projects."))
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// `None`: not given; `Some(None)`: removed.
pub(crate) fn priority(value: Option<String>) -> Result<Option<Option<Priority>>, String> {
    match value.as_deref() {
        None => Ok(None),
        Some("" | "none") => Ok(Some(None)),
        Some(p) => parse(p).map(|p| Some(Some(p))),
    }
}

pub(crate) fn parse<T: serde::de::DeserializeOwned>(value: &str) -> Result<T, String> {
    serde_json::from_value(json!(value)).map_err(|_| format!("{value} is not one of the accepted values."))
}

pub(crate) fn position(projects: &[Project], key: &str) -> Result<usize, String> {
    projects
        .iter()
        .position(|p| p.id == key || p.name.eq_ignore_ascii_case(key))
        .ok_or_else(|| format!("No project is called {key}: see list_projects."))
}

fn resolve<'a>(projects: &'a [Project], key: &str) -> Result<&'a Project, String> {
    position(projects, key).map(|i| &projects[i])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_agent_that_changed_the_board() {
        assert_eq!(actor_of(Some("claude")), "agent/claude");
        assert_eq!(actor_of(Some("codex")), "agent/codex");
        assert_eq!(actor_of(None), "agent");
        // A header that is not a plain id is not trusted as one.
        assert_eq!(actor_of(Some("you\"/x")), "agent");
    }

    #[test]
    fn claim_moves_the_task_in_progress() {
        let dir = std::env::temp_dir().join(format!("ava-board-test-{}", uuid::Uuid::new_v4()));
        let store = Store::open(dir.join("ava.json")).unwrap();
        let project = crate::projects::new_project(&store, "P".into(), None).unwrap();
        store
            .write(|d| {
                let p = crate::projects::find(d, &project.id)?;
                let todo = NewTask {
                    title: "To do".into(),
                    ..Default::default()
                };
                tasks::create(p, todo, 1, tasks::YOU)?;
                let review = NewTask {
                    title: "In review".into(),
                    status: Some(Status::InReview),
                    ..Default::default()
                };
                tasks::create(p, review, 2, tasks::YOU)
            })
            .unwrap();
        let ids: Vec<String> = store.read(|d| d.projects[0].tasks.iter().map(|t| t.id.clone()).collect());
        let after = super::start_claimed(&store, &project.id, &ids[0], tasks::YOU, "agent/claude").unwrap();
        assert_eq!(after.tasks[0].status, Status::InProgress);
        assert_eq!(after.tasks[0].assignees, [tasks::YOU], "the claimer is assigned");
        assert_eq!(after.tasks[0].activity.last().unwrap().actor, "agent/claude");
        let after = super::start_claimed(&store, &project.id, &ids[1], tasks::YOU, "agent/claude").unwrap();
        assert_eq!(
            after.tasks[1].status,
            Status::InReview,
            "a task further along stays where it is"
        );
    }

    #[test]
    fn an_agent_that_starts_a_task_takes_it() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"team":{"members":[{"id":"m1","botId":"b","createdAt":1}]}}"#,
        )
        .unwrap();
        let bot = Caller {
            project: Some("p".into()),
            member: Some("m1".into()),
            ..Default::default()
        };
        let claude = Caller {
            agent: Some("claude".into()),
            ..Default::default()
        };
        let stranger = Caller {
            member: Some("m9".into()),
            ..Default::default()
        };
        assert_eq!(starter(&p, &bot).as_deref(), Some("m1"));
        assert_eq!(starter(&p, &claude), None);
        assert_eq!(
            starter(&p, &stranger),
            None,
            "a member of another project is no one here"
        );
        for (caller, expected) in [(&bot, "m1"), (&claude, tasks::YOU)] {
            // As update_task does it.
            let task = NewTask {
                title: "Cart".into(),
                ..Default::default()
            };
            tasks::create(&mut p, task, 1, "agent").unwrap();
            let task = p.tasks.last().unwrap();
            let id = task.id.clone();
            let mut fields = TaskFields::of(task);
            fields.starter = starter(&p, caller);
            fields.status = parse("inProgress").unwrap();
            tasks::update(&mut p, &id, fields, "agent").unwrap();
            assert_eq!(p.tasks.last().unwrap().assignees, [expected]);
        }
    }

    #[test]
    fn reads_sizes_and_the_old_estimates_in_hours() {
        assert_eq!(size_of(&json!({})), Ok(None));
        assert_eq!(size_of(&json!({ "size": "xl" })), Ok(Some(Some(Size::Xl))));
        assert_eq!(size_of(&json!({ "size": "none" })), Ok(Some(None)));
        assert!(size_of(&json!({ "size": "huge-ish" })).is_err());
        // Agents that still send hours get the size they stand for.
        assert_eq!(size_of(&json!({ "estimate": 1.5 })), Ok(Some(Some(Size::S))));
        assert_eq!(size_of(&json!({ "estimate": "3h" })), Ok(Some(Some(Size::M))));
        assert_eq!(size_of(&json!({ "estimate": "L" })), Ok(Some(Some(Size::L))));
        assert_eq!(size_of(&json!({ "estimate": 0 })), Ok(Some(None)));
    }

    #[test]
    fn tells_agents_what_a_task_is_missing() {
        let mut p: Project = serde_json::from_str(r#"{"id":"p","name":"P","createdAt":1}"#).unwrap();
        tasks::create(
            &mut p,
            NewTask {
                title: "Cart".into(),
                ..Default::default()
            },
            1,
            "agent",
        )
        .unwrap();
        let id = p.tasks[0].id.clone();
        assert_eq!(
            missing_note(&p, &id, false, false),
            " Missing: type, priority, size, tags, assignees — set them with update_task."
        );
        assert_eq!(
            missing_note(&p, &id, true, true),
            " Missing: size, assignees — set them with update_task."
        );
        let task = &mut p.tasks[0];
        task.size = Some(Size::M);
        task.priority = Some(Priority::High);
        task.tags = vec!["payments".into()];
        task.assignees = vec![tasks::YOU.into()];
        assert_eq!(missing_note(&p, &id, true, false), "");
        p.tasks[0].size = None;
        p.tasks[0].status = Status::Done;
        assert_eq!(missing_note(&p, &id, true, false), "", "nothing to say of a done task");
    }

    #[test]
    fn reads_statuses_and_priorities() {
        assert_eq!(parse::<Status>("inReview").ok(), Some(Status::InReview));
        assert!(parse::<Status>("doing").is_err());
        assert_eq!(priority(Some("none".into())).ok(), Some(Some(None)));
        assert_eq!(priority(Some("high".into())).ok(), Some(Some(Some(Priority::High))));
        assert_eq!(priority(None).ok(), Some(None));
        assert_eq!(STATUSES.len(), 8);
    }

    #[test]
    fn agents_write_to_their_project_and_linked_boards() {
        let data: Data = serde_json::from_str(
            r#"{"projects":[{"id":"a","name":"A","createdAt":1},{"id":"b","name":"B","createdAt":1},
               {"id":"c","name":"C","createdAt":1}]}"#,
        )
        .unwrap();
        let mut access = BoardAccess::default();
        access.links.push(BoardLink {
            from: "a".into(),
            to: "b".into(),
        });
        assert!(access.may_write(Some("a"), "a", &data));
        assert!(access.may_write(Some("a"), "b", &data));
        assert!(!access.may_write(Some("a"), "c", &data));
        assert!(!access.may_write(Some("b"), "a", &data), "links go one way");
        // Outside AVA, or from a project that is gone: the outside rule.
        assert!(access.may_write(None, "c", &data));
        assert!(access.may_write(Some("gone"), "c", &data));
        access.outside = false;
        assert!(!access.may_write(None, "c", &data));
        // An old ava.json, without the field: outside agents still write.
        let old: crate::store::Settings = serde_json::from_str("{}").unwrap();
        assert!(old.board_access.outside);
    }
}
