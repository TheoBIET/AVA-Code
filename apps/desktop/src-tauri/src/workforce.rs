//! The workforce's tools on the boards MCP server (WF-4, WF-5): who am I, the bots and the teams, claiming, assigning
//! and completing tasks, and the messages members, Hermes and the user send each other. AVA keeps the state; MCP is
//! only the way in. Every write is a task activity entry or a message, and an event (events.rs).
//!
//! Who may do what: a team member (its `X-AVA-Member` header) works in its project; Hermes (`X-AVA-Member: hermes`)
//! orchestrates every project unless the user turned that off; an agent the user started outside a team follows the
//! boards' rules. Only Hermes, or agents that are not team members, change bots and teams.

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::board::{self, Caller};
use crate::bots::{self, HERMES, MessageKind};
use crate::events::{self, NewEvent};
use crate::store::{Data, Project, Store};
use crate::tasks::{self, NewTask, Status, TaskFields};

type Result<T> = std::result::Result<T, String>;

/// The project setting that lets agents move their tasks to done themselves, not to review.
const AGENTS_FINISH: &str = "workforce.agentsFinish";

pub fn tools() -> Vec<Value> {
    let project = json!({ "type": "string", "description": "The project's id or name; yours when left out." });
    let task = json!({ "type": "string", "description": "The task's id (list_tasks)." });
    let member = |what: &str| json!({ "type": "string", "description": format!("{what}: a member id, or its bot's name (list_team).") });
    let tool = |name: &str, description: &str, properties: Value, required: &[&str]| {
        json!({
            "name": name,
            "description": description,
            "inputSchema": { "type": "object", "properties": properties, "required": required },
        })
    };
    let runtime = json!({ "type": "string", "enum": ["claude", "codex", "cursor", "antigravity"] });
    let bot_fields = json!({
        "project": { "type": "string", "description": "Makes the bot private to this project; left out, it is global." },
        "name": { "type": "string" },
        "role": { "type": "string", "description": "One line: \"Fullstack developer\"." },
        "description": { "type": "string", "description": "Markdown: who it is." },
        "instructions": { "type": "string", "description": "Markdown: how it works, given to the agent that runs it." },
        "skills": { "type": "array", "items": { "type": "string" } },
        "runtimes": { "type": "array", "items": runtime, "description": "The agents that may run it, the first by default." },
        "model": { "type": "string" },
        "emoji": { "type": "string" },
    });
    let mut update_bot = bot_fields.clone();
    update_bot["bot"] = json!({ "type": "string", "description": "The bot's id or name." });
    vec![
        tool(
            "whoami",
            "Who you are in AVA: your project, your team member and bot (identity, runtime), your memory folders in \
             the vault, your open tasks and unread messages. Hermes and agents outside a team get what applies.",
            json!({}),
            &[],
        ),
        tool(
            "list_bots",
            "The bots: global ones (usable in every project) and a project's private ones, with the projects whose \
             team each is in.",
            json!({ "project": project }),
            &[],
        ),
        tool(
            "get_bot",
            "One bot in full: identity, instructions, skills, runtimes, projects.",
            json!({ "bot": { "type": "string", "description": "Its id or name." }, "project": project }),
            &["bot"],
        ),
        tool(
            "create_bot",
            "Creates a bot, global or private to a project. For Hermes and agents outside a team.",
            bot_fields,
            &["name"],
        ),
        tool(
            "update_bot",
            "Changes a bot: every member of it changes with it. Fields left out stay as they are.",
            update_bot,
            &["bot"],
        ),
        tool(
            "list_team",
            "A project's team: each member with its bot, runtime, state now (working, waiting, blocked, idle, \
             offline), open tasks and sessions.",
            json!({ "project": project }),
            &[],
        ),
        tool(
            "add_to_team",
            "Adds a bot (global, or private to the project) to a project's team as a new member.",
            json!({ "project": project, "bot": { "type": "string", "description": "The bot's id or name." }, "runtime": runtime }),
            &["bot"],
        ),
        tool(
            "remove_from_team",
            "Takes a member out of a project's team; its tasks go back to nobody, its memory stays.",
            json!({ "project": project, "member": member("The member") }),
            &["member"],
        ),
        tool(
            "update_member",
            "Changes a member: its runtime, its instructions for this project, its autonomy, or disables it (AVA then \
             refuses its writes).",
            json!({
                "project": project, "member": member("The member"), "runtime": runtime,
                "instructions": { "type": "string", "description": "Markdown, on top of its bot's." },
                "autonomy": { "type": "string", "enum": ["ask", "edits", "full"] },
                "enabled": { "type": "boolean" }, "model": { "type": "string" },
            }),
            &["member"],
        ),
        tool(
            "claim_task",
            "Takes a task for yourself before working on it: you become its assignee and it moves to in progress. \
             Refused when another member has it, or while the tasks it waits on are not done.",
            json!({ "project": project, "task_id": task }),
            &["task_id"],
        ),
        tool(
            "assign_task",
            "Gives a task to a member, who is told in its messages.",
            json!({ "project": project, "task_id": task, "member": member("Who gets it"), "note": { "type": "string" } }),
            &["task_id", "member"],
        ),
        tool(
            "complete_task",
            "Says a task you worked on is done: your summary goes in its comments and Hermes's messages, and the \
             task moves to review (the user checks it), or to done where the project lets agents finish.",
            json!({ "project": project, "task_id": task, "summary": { "type": "string", "description": "Markdown: what changed, what was tested, what is left." } }),
            &["task_id", "summary"],
        ),
        tool(
            "send_message",
            "Writes to a member, every member of a bot (`bot:<name>`), the whole team (`team`), Hermes (`hermes`) or \
             the user (`you`).",
            json!({
                "project": project,
                "to": { "type": "string", "description": "A member id or bot name, bot:<name>, team, hermes or you." },
                "body": { "type": "string", "description": "Markdown." },
                "task_id": task,
            }),
            &["to", "body"],
        ),
        tool(
            "get_messages",
            "Your messages: unread ones by default, oldest first; reading marks them read. Hermes gets the messages \
             sent to Hermes in every project.",
            json!({
                "project": project,
                "all": { "type": "boolean", "description": "Also the ones already read." },
                "limit": { "type": "integer", "description": "50 by default." },
            }),
            &[],
        ),
        tool(
            "request_review",
            "Asks a member to review a task: the task moves to in review and the reviewer gets a message.",
            json!({ "project": project, "task_id": task, "reviewer": member("Who reviews"), "note": { "type": "string" } }),
            &["task_id", "reviewer"],
        ),
        tool(
            "report_blocker",
            "Says you are stuck or need a decision: Hermes and the user see it, the task is tagged blocked. Then wait \
             for an answer in your messages.",
            json!({ "project": project, "reason": { "type": "string", "description": "Markdown: what blocks you, what you need." }, "task_id": task }),
            &["reason"],
        ),
        tool(
            "delegate_task",
            "Creates a task (a sub-task of parent_id when given) and gives it to a member, who is told.",
            json!({
                "project": project,
                "to": member("Who does it"),
                "title": { "type": "string" },
                "description": { "type": "string", "description": "Markdown." },
                "parent_id": { "type": "string" },
                "priority": { "type": "string", "enum": ["urgent", "high", "medium", "low", "none"] },
                "blocked_by": { "type": "array", "items": { "type": "string" }, "description": "Tasks to finish first." },
            }),
            &["to", "title"],
        ),
        tool(
            "request_handoff",
            "Hands a task you hold over to another member, with what they need to go on.",
            json!({ "project": project, "task_id": task, "to": member("Who takes it"), "note": { "type": "string", "description": "Markdown: where it stands." } }),
            &["task_id", "to", "note"],
        ),
        tool(
            "list_active_agents",
            "The members at work now, in a project or all of them: their state, what they last did, how many agents \
             run for them, their task.",
            json!({ "project": project }),
            &[],
        ),
    ]
}

/// Runs one of the workforce's tools; `None` when `name` is not one.
pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Option<Result<String>> {
    let store = app.state::<Store>();
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let out = match name {
        "whoami" => whoami(app, &store, caller),
        "list_bots" => store.read(|d| {
            let project = optional_project(d, caller, text("project"))?;
            let bots: Vec<Value> = project
                .map(|p| p.team.bots.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|b| bot_json(d, b, "private", false))
                .chain(d.workforce.bots.iter().map(|b| bot_json(d, b, "global", false)))
                .collect();
            Ok(json!(bots).to_string())
        }),
        "get_bot" => store.read(|d| {
            let project = optional_project(d, caller, text("project"))?;
            let bot = bots::find_bot(d, project, &text("bot").unwrap_or_default())
                .ok_or("No bot is called that: see list_bots.")?;
            let scope = if d.workforce.bots.iter().any(|b| b.id == bot.id) {
                "global"
            } else {
                "private"
            };
            Ok(bot_json(d, bot, scope, true).to_string())
        }),
        "create_bot" | "update_bot" => save_bot(app, &store, caller, args, name == "create_bot"),
        "list_team" => store.read(|d| {
            let p = project_of(d, caller, text("project"))?;
            let states = live_states(app);
            Ok(json!(team_json(d, p, &states)).to_string())
        }),
        "add_to_team" => change_team(app, &store, caller, text("project"), |d, index| {
            let p = &d.projects[index];
            let bot = bots::find_bot(d, Some(p), &text("bot").unwrap_or_default())
                .ok_or("No bot is called that: see list_bots.")?;
            let bot_id = bot.id.clone();
            let runtime = text("runtime").map(|r| board::parse(&r)).transpose()?;
            let project_id = p.id.clone();
            let member = bots::add(d, &project_id, &bot_id, runtime)?;
            Ok(format!("Added; the member's id is {}.", member.id))
        }),
        "remove_from_team" => change_team(app, &store, caller, text("project"), |d, index| {
            let id = member_id(d, index, &text("member").unwrap_or_default())?;
            bots::remove_member(&mut d.projects[index], &id)?;
            Ok(format!("Removed member {id}."))
        }),
        "update_member" => change_team(app, &store, caller, text("project"), |d, index| {
            let p = &d.projects[index];
            let id = member_id(d, index, &text("member").unwrap_or_default())?;
            let member = p.team.members.iter().find(|m| m.id == id).ok_or("No such member.")?;
            let fields = bots::MemberFields {
                id: id.clone(),
                runtime: match text("runtime") {
                    Some(r) => Some(board::parse(&r)?),
                    None => member.runtime,
                },
                model: text("model").or_else(|| member.model.clone()),
                instructions: text("instructions").unwrap_or_else(|| member.instructions.clone()),
                autonomy: match text("autonomy") {
                    Some(a) => board::parse(&a)?,
                    None => member.autonomy,
                },
                enabled: args.get("enabled").and_then(Value::as_bool).unwrap_or(member.enabled),
            };
            let project_id = p.id.clone();
            bots::update_member(d, &project_id, fields)?;
            Ok(format!("Updated member {id}."))
        }),
        "claim_task" => claim(
            app,
            &store,
            caller,
            text("project"),
            &text("task_id").unwrap_or_default(),
        ),
        "assign_task" => assign(app, &store, caller, args),
        "complete_task" => complete(app, &store, caller, args),
        "send_message" => {
            let kind = MessageKind::Message;
            message(
                app,
                &store,
                caller,
                text("project"),
                &text("to").unwrap_or_default(),
                kind,
                text("task_id"),
                &text("body").unwrap_or_default(),
            )
            .map(|m| format!("Sent message {}.", m.id))
        }
        "get_messages" => inbox(&store, caller, text("project"), args),
        "request_review" => request_review(app, &store, caller, args),
        "report_blocker" => report_blocker(app, &store, caller, args),
        "delegate_task" => delegate(app, &store, caller, args),
        "request_handoff" => handoff(app, &store, caller, args),
        "list_active_agents" => store.read(|d| {
            let only = optional_project(d, caller, text("project"))?.map(|p| p.id.clone());
            let states = live_states(app);
            let active: Vec<Value> = d
                .projects
                .iter()
                .filter(|p| only.as_ref().is_none_or(|id| &p.id == id))
                .flat_map(|p| {
                    team_json(d, p, &states)
                        .into_iter()
                        .filter(|m| m["state"] != "offline")
                        .map(move |mut m| {
                            m["project"] = json!({ "id": p.id, "name": p.name });
                            m
                        })
                })
                .collect();
            Ok(json!(active).to_string())
        }),
        _ => return None,
    };
    Some(out)
}

// ---- Who and where -------------------------------------------------------------------------------------------------

/// The project named, or the caller's when left out.
fn project_of<'a>(d: &'a Data, caller: &Caller, key: Option<String>) -> Result<&'a Project> {
    optional_project(d, caller, key)?.ok_or_else(|| "Say which project (list_projects).".to_owned())
}

fn optional_project<'a>(d: &'a Data, caller: &Caller, key: Option<String>) -> Result<Option<&'a Project>> {
    match key.filter(|k| !k.trim().is_empty()).or_else(|| caller.project.clone()) {
        Some(key) => board::position(&d.projects, &key).map(|i| Some(&d.projects[i])),
        None => Ok(None),
    }
}

fn index_of(d: &Data, caller: &Caller, key: Option<String>) -> Result<usize> {
    let key = key
        .filter(|k| !k.trim().is_empty())
        .or_else(|| caller.project.clone())
        .ok_or("Say which project (list_projects).")?;
    board::position(&d.projects, &key)
}

fn member_id(d: &Data, index: usize, key: &str) -> Result<String> {
    let p = &d.projects[index];
    bots::find_member(d, p, key)
        .map(|m| m.id.clone())
        .ok_or_else(|| format!("{key} is not in {}'s team: see list_team.", p.name))
}

/// The calling member, in the project at `index`: refused for callers that are not one.
fn calling_member(d: &Data, caller: &Caller, index: usize) -> Result<String> {
    let member = caller
        .member_id()
        .ok_or("Only a team member started by AVA does this; Hermes assigns with assign_task.")?;
    if caller.project.as_deref() != Some(d.projects[index].id.as_str()) {
        return Err("You can only do this in your own project.".into());
    }
    Ok(member.to_owned())
}

/// Who a message from the caller is from.
fn sender(caller: &Caller) -> String {
    if caller.hermes() {
        HERMES.into()
    } else {
        caller.member_id().unwrap_or(tasks::AGENT).to_owned()
    }
}

/// Whether the caller may change bots and teams: Hermes (when allowed), or an agent that is not a team member and may
/// write to the board.
fn may_organise(d: &Data, caller: &Caller, project: Option<&str>) -> Result<()> {
    board::check_member(d, caller)?;
    if caller.member_id().is_some() {
        return Err("Team members do not change bots or teams: ask Hermes or the user (send_message).".into());
    }
    let allowed = match project {
        Some(p) => board::may_write(d, caller, p),
        None if caller.hermes() => d.settings.board_access.orchestrator,
        None => d.settings.board_access.outside || caller.project.is_some(),
    };
    if allowed {
        Ok(())
    } else {
        Err("The user does not let you change the teams here.".into())
    }
}

fn live_states(app: &AppHandle) -> std::collections::HashMap<String, events::MemberState> {
    app.try_state::<events::Events>()
        .map(|e| events::member_states(e))
        .unwrap_or_default()
}

fn whoami(app: &AppHandle, store: &Store, caller: &Caller) -> Result<String> {
    let member = caller.member_id().map(str::to_owned);
    let project_id = caller.project.clone();
    let memory = match (&project_id, &member) {
        (Some(p), Some(m)) => bots::memory_of(app, store, p, m),
        _ => None,
    };
    store.read(|d| {
        let project = project_id.as_ref().and_then(|id| d.projects.iter().find(|p| &p.id == id));
        let me = project.zip(member.as_ref()).and_then(|(p, m)| p.team.members.iter().find(|x| &x.id == m));
        let mut out = json!({
            "hermes": caller.hermes(),
            "project": project.map(|p| json!({ "id": p.id, "name": p.name, "folder": p.workspace.as_ref().or(p.path.as_ref()) })),
        });
        if let (Some(p), Some(m)) = (project, me) {
            let bot = bots::bot(d, p, &m.bot_id);
            out["member"] = json!({
                "id": m.id,
                "enabled": m.enabled,
                "runtime": bots::runtime(m, bot),
                "autonomy": m.autonomy,
                "instructions": m.instructions,
                "bot": bot.map(|b| json!({ "id": b.id, "name": b.name, "role": b.role, "skills": b.skills })),
            });
            let open: Vec<Value> = p
                .tasks
                .iter()
                .filter(|t| t.assignee.as_deref() == Some(m.id.as_str()) && t.status != Status::Done && !t.archived)
                .map(|t| json!({ "id": t.id, "title": t.title, "status": t.status }))
                .collect();
            out["tasks"] = json!(open);
            let unread = d
                .workforce
                .messages
                .iter()
                .filter(|x| x.project_id == p.id && bots::is_for(x, m) && !x.read_by.contains(&m.id))
                .count();
            out["unreadMessages"] = json!(unread);
        } else if caller.hermes() {
            let unread = d.workforce.messages.iter().filter(|x| x.to == HERMES && !x.read_by.iter().any(|r| r == HERMES)).count();
            out["unreadMessages"] = json!(unread);
            out["role"] = json!("You are Hermes, the orchestrator: you may create bots, change teams, assign tasks and \
                write to every board the user lets you.");
        } else if member.is_some() {
            out["warning"] = json!("Your member id is not in this project's team anymore.");
        }
        if let Some(memory) = &memory {
            out["memory"] = json!(memory);
        }
        Ok(out.to_string())
    })
}

fn bot_json(d: &Data, bot: &bots::Bot, scope: &str, full: bool) -> Value {
    let projects: Vec<&str> = d
        .projects
        .iter()
        .filter(|p| p.team.members.iter().any(|m| m.bot_id == bot.id))
        .map(|p| p.name.as_str())
        .collect();
    let mut out = json!({
        "id": bot.id, "name": bot.name, "role": bot.role, "scope": scope, "skills": bot.skills,
        "runtimes": bot.runtimes, "projects": projects,
    });
    if full {
        out["description"] = json!(bot.description);
        out["instructions"] = json!(bot.instructions);
        out["model"] = json!(bot.model);
    }
    out
}

fn team_json(d: &Data, p: &Project, states: &std::collections::HashMap<String, events::MemberState>) -> Vec<Value> {
    p.team
        .members
        .iter()
        .map(|m| {
            let bot = bots::bot(d, p, &m.bot_id);
            let state = states.get(&m.id);
            let tasks: Vec<Value> = p
                .tasks
                .iter()
                .filter(|t| t.assignee.as_deref() == Some(m.id.as_str()) && t.status != Status::Done && !t.archived)
                .map(|t| json!({ "id": t.id, "title": t.title, "status": t.status }))
                .collect();
            let sessions: Vec<Value> = p
                .sessions
                .iter()
                .filter(|s| s.member_id.as_deref() == Some(m.id.as_str()))
                .map(|s| json!({ "name": s.name, "branch": s.branch, "path": s.path }))
                .collect();
            json!({
                "id": m.id,
                "bot": bot.map(|b| json!({ "id": b.id, "name": b.name, "role": b.role, "skills": b.skills })),
                "runtime": bots::runtime(m, bot),
                "enabled": m.enabled,
                "autonomy": m.autonomy,
                "state": if m.enabled { state.map_or(json!("offline"), |s| json!(s.state)) } else { json!("disabled") },
                "lastEvent": state.and_then(|s| s.last.as_ref()).map(|e| json!({ "kind": e.kind, "detail": e.detail, "at": e.at })),
                "running": state.map_or(0, |s| s.running),
                "tasks": tasks,
                "sessions": sessions,
            })
        })
        .collect()
}

// ---- Changes -------------------------------------------------------------------------------------------------------

fn save_bot(app: &AppHandle, store: &Store, caller: &Caller, args: &Value, create: bool) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let list = |key: &str| {
        args.get(key).and_then(Value::as_array).map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
    };
    let bot = store.write(|d| {
        let project = match text("project").filter(|p| !p.trim().is_empty()) {
            Some(key) => Some(d.projects[board::position(&d.projects, &key)?].id.clone()),
            None => None,
        };
        may_organise(d, caller, project.as_deref())?;
        let mut input = if create {
            bots::BotInput::default()
        } else {
            let p = project.as_ref().and_then(|id| d.projects.iter().find(|p| &p.id == id));
            let bot = bots::find_bot(d, p, &text("bot").unwrap_or_default())
                .ok_or("No bot is called that: see list_bots.")?;
            bots::BotInput {
                id: Some(bot.id.clone()),
                name: bot.name.clone(),
                role: bot.role.clone(),
                emoji: bot.emoji.clone(),
                color: bot.color.clone(),
                description: bot.description.clone(),
                instructions: bot.instructions.clone(),
                skills: bot.skills.clone(),
                runtimes: bot.runtimes.clone(),
                model: bot.model.clone(),
            }
        };
        if let Some(v) = text("name") {
            input.name = v;
        }
        if let Some(v) = text("role") {
            input.role = v;
        }
        if let Some(v) = text("emoji") {
            input.emoji = v;
        }
        if let Some(v) = text("description") {
            input.description = v;
        }
        if let Some(v) = text("instructions") {
            input.instructions = v;
        }
        if let Some(v) = list("skills") {
            input.skills = v;
        }
        if let Some(v) = list("runtimes") {
            input.runtimes = v.iter().map(|r| board::parse(r)).collect::<Result<_>>()?;
        }
        if let Some(v) = text("model") {
            input.model = Some(v);
        }
        // A private bot is changed where it lives.
        let home = match &input.id {
            Some(id) if !d.workforce.bots.iter().any(|b| &b.id == id) => d
                .projects
                .iter()
                .find(|p| p.team.bots.iter().any(|b| &b.id == id))
                .map(|p| p.id.clone()),
            _ => project.clone(),
        };
        let bot = bots::save(d, home.as_deref(), input)?;
        let changed = home.and_then(|id| d.projects.iter().find(|p| p.id == id).cloned());
        Ok((bot, changed))
    })?;
    let (bot, project) = bot;
    match project {
        Some(project) => {
            let _ = app.emit("project-changed", &project);
        }
        None => bots::workforce_changed(app),
    }
    Ok(format!(
        "{} bot {} ({}).",
        if create { "Created" } else { "Updated" },
        bot.name,
        bot.id
    ))
}

/// Changes a project's team, for those who may: Hermes, or agents outside the team.
fn change_team(
    app: &AppHandle,
    store: &Store,
    caller: &Caller,
    project: Option<String>,
    f: impl FnOnce(&mut Data, usize) -> Result<String>,
) -> Result<String> {
    let (said, project) = store.write(|d| {
        let index = index_of(d, caller, project)?;
        may_organise(d, caller, Some(&d.projects[index].id.clone()))?;
        let said = f(d, index)?;
        Ok((said, d.projects[index].clone()))
    })?;
    // New members get their memory folders.
    for member in &project.team.members {
        let _ = bots::memory_of(app, store, &project.id, &member.id);
    }
    let _ = app.emit("project-changed", &project);
    Ok(said)
}

/// Writes to the project at `index` after the boards' checks, then tells the UI.
fn write_task<T>(
    app: &AppHandle,
    store: &Store,
    caller: &Caller,
    project: Option<String>,
    f: impl FnOnce(&mut Data, usize, &str) -> Result<T>,
) -> Result<T> {
    let (out, project) = store.write(|d| {
        let index = index_of(d, caller, project)?;
        board::guard(d, caller, index)?;
        let actor = board::actor(d, caller);
        let out = f(d, index, &actor)?;
        Ok((out, d.projects[index].clone()))
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(out)
}

fn event(
    app: &AppHandle,
    project: &str,
    member: Option<String>,
    kind: &str,
    task: Option<String>,
    detail: Option<String>,
) {
    events::record(
        app,
        NewEvent {
            project_id: Some(project.to_owned()),
            member_id: member,
            kind: kind.into(),
            task_id: task,
            detail,
            ..Default::default()
        },
    );
}

fn task_title(p: &Project, id: &str) -> Result<String> {
    p.tasks
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.title.clone())
        .ok_or_else(|| "No task has this id.".to_owned())
}

/// Sets a task's assignee and status through the usual update, so it is checked and logged.
fn set_task(
    p: &mut Project,
    id: &str,
    assignee: Option<Option<String>>,
    status: Option<Status>,
    tags: Option<Vec<String>>,
    actor: &str,
) -> Result<()> {
    let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
    let mut fields = TaskFields::of(task);
    if let Some(assignee) = assignee {
        fields.assignee = Some(assignee);
    }
    if let Some(status) = status {
        fields.status = status;
    }
    if tags.is_some() {
        fields.tags = tags;
    }
    tasks::update(p, id, fields, actor)
}

fn claim(app: &AppHandle, store: &Store, caller: &Caller, project: Option<String>, task_id: &str) -> Result<String> {
    let (project_id, member, title) = write_task(app, store, caller, project, |d, index, actor| {
        claim_in(d, caller, index, task_id, actor)
    })?;
    event(
        app,
        &project_id,
        Some(member),
        "claimed",
        Some(task_id.to_owned()),
        Some(title.clone()),
    );
    Ok(format!(
        "You have “{title}”. Complete it with complete_task when it is done."
    ))
}

/// The claim itself, in one write: the project, the member and the task's title.
fn claim_in(
    d: &mut Data,
    caller: &Caller,
    index: usize,
    task_id: &str,
    actor: &str,
) -> Result<(String, String, String)> {
    let me = calling_member(d, caller, index)?;
    let p = &d.projects[index];
    let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("No task has this id.")?;
    if let Some(other) = task.assignee.as_deref().filter(|a| *a != me)
        && p.team.members.iter().any(|m| m.id == other && m.enabled)
    {
        return Err(format!(
            "{} already has this task: ask them (send_message) or Hermes.",
            bots::display_name(d, p, other)
        ));
    }
    let waiting: Vec<String> = tasks::open_blockers(p, task).iter().map(|t| t.title.clone()).collect();
    if !waiting.is_empty() {
        return Err(format!("This task waits on {} first.", waiting.join(", ")));
    }
    let status = matches!(task.status, Status::Backlog | Status::Draft | Status::Todo).then_some(Status::InProgress);
    let title = task.title.clone();
    let project_id = p.id.clone();
    set_task(
        &mut d.projects[index],
        task_id,
        Some(Some(me.clone())),
        status,
        None,
        actor,
    )?;
    Ok((project_id, me, title))
}

fn assign(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").unwrap_or_default();
    let (message, project_id, member) = write_task(app, store, caller, text("project"), |d, index, actor| {
        let member = member_id(d, index, &text("member").unwrap_or_default())?;
        let title = task_title(&d.projects[index], &task_id)?;
        set_task(
            &mut d.projects[index],
            &task_id,
            Some(Some(member.clone())),
            None,
            None,
            actor,
        )?;
        let note = text("note").filter(|n| !n.trim().is_empty());
        let body = match note {
            Some(note) => format!("You have a task: “{title}”.\n\n{note}"),
            None => format!("You have a task: “{title}”."),
        };
        let project_id = d.projects[index].id.clone();
        let message = bots::post(
            d,
            &project_id,
            &sender(caller),
            &format!("member:{member}"),
            MessageKind::Delegation,
            Some(task_id.clone()),
            &body,
        )?;
        Ok((message, project_id, member))
    })?;
    bots::told(app, &message);
    event(app, &project_id, Some(member), "assigned", Some(task_id), None);
    Ok("Assigned; the member was told.".into())
}

fn complete(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").unwrap_or_default();
    let summary = text("summary").unwrap_or_default();
    let (message, project_id, status) = write_task(app, store, caller, text("project"), |d, index, actor| {
        let p = &d.projects[index];
        let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("No task has this id.")?;
        if let Some(me) = caller.member_id()
            && task.assignee.as_deref() != Some(me)
        {
            return Err("This task is not yours: claim it first (claim_task), or tell its assignee.".into());
        }
        let finish = p.settings.get(AGENTS_FINISH).and_then(Value::as_bool).unwrap_or(false);
        let status = if finish { Status::Done } else { Status::InReview };
        let title = task.title.clone();
        let project_id = p.id.clone();
        let p = &mut d.projects[index];
        tasks::comment(p, &task_id, &summary, actor)?;
        set_task(p, &task_id, None, Some(status), None, actor)?;
        let body = format!("Done: “{title}”.\n\n{}", summary.trim());
        let message = bots::post(
            d,
            &project_id,
            &sender(caller),
            HERMES,
            MessageKind::Result,
            Some(task_id.clone()),
            &body,
        )?;
        Ok((message, project_id, status))
    })?;
    bots::told(app, &message);
    event(
        app,
        &project_id,
        caller.member_id().map(str::to_owned),
        "completed",
        Some(task_id),
        None,
    );
    Ok(if status == Status::Done {
        "Done; Hermes was told.".into()
    } else {
        "Moved to review: the user checks it. Hermes was told.".into()
    })
}

#[allow(clippy::too_many_arguments)]
fn message(
    app: &AppHandle,
    store: &Store,
    caller: &Caller,
    project: Option<String>,
    to: &str,
    kind: MessageKind,
    task_id: Option<String>,
    body: &str,
) -> Result<bots::Message> {
    let message = store.write(|d| {
        let index = index_of(d, caller, project)?;
        board::check_member(d, caller)?;
        if caller.member_id().is_some() && caller.project.as_deref() != Some(d.projects[index].id.as_str()) {
            return Err("You can only write in your own project.".into());
        }
        let project_id = d.projects[index].id.clone();
        bots::post(d, &project_id, &sender(caller), to, kind, task_id, body)
    })?;
    bots::told(app, &message);
    Ok(message)
}

fn inbox(store: &Store, caller: &Caller, project: Option<String>, args: &Value) -> Result<String> {
    let all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .map_or(50, |n| n as usize)
        .clamp(1, 200);
    let me = if caller.hermes() {
        HERMES.to_owned()
    } else {
        caller
            .member_id()
            .ok_or("Only team members and Hermes have messages: AVA starts members from a project's Team tab.")?
            .to_owned()
    };
    store.write(|d| {
        let only = match project.filter(|p| !p.trim().is_empty()) {
            Some(key) => Some(d.projects[board::position(&d.projects, &key)?].id.clone()),
            None if caller.hermes() => None,
            None => caller.project.clone(),
        };
        let member = if caller.hermes() {
            None
        } else {
            let p = d
                .projects
                .iter()
                .find(|p| Some(&p.id) == caller.project.as_ref())
                .ok_or("Your project is gone.")?;
            Some(
                p.team
                    .members
                    .iter()
                    .find(|m| m.id == me)
                    .cloned()
                    .ok_or("You are not in this project's team anymore.")?,
            )
        };
        let names: std::collections::HashMap<String, String> = d
            .projects
            .iter()
            .flat_map(|p| {
                let mut who: Vec<(String, String)> = p
                    .team
                    .members
                    .iter()
                    .map(|m| (m.id.clone(), bots::display_name(d, p, &m.id)))
                    .collect();
                who.push((HERMES.into(), "Hermes".into()));
                who.push((bots::YOU.into(), "the user".into()));
                who
            })
            .collect();
        let project_names: std::collections::HashMap<&str, &str> =
            d.projects.iter().map(|p| (p.id.as_str(), p.name.as_str())).collect();
        let mut picked: Vec<usize> = d
            .workforce
            .messages
            .iter()
            .enumerate()
            .filter(|(_, m)| only.as_ref().is_none_or(|p| &m.project_id == p))
            .filter(|(_, m)| match &member {
                Some(member) => bots::is_for(m, member),
                None => m.to == HERMES,
            })
            .filter(|(_, m)| all || !m.read_by.contains(&me))
            .map(|(i, _)| i)
            .collect();
        if picked.len() > limit {
            picked.drain(..picked.len() - limit);
        }
        let out: Vec<Value> = picked
            .iter()
            .map(|&i| {
                let m = &d.workforce.messages[i];
                json!({
                    "id": m.id, "at": m.at, "kind": m.kind, "taskId": m.task_id, "body": m.body,
                    "from": { "id": m.from, "name": names.get(&m.from).cloned().unwrap_or_else(|| "an agent".into()) },
                    "project": project_names.get(m.project_id.as_str()),
                    "read": m.read_by.contains(&me),
                })
            })
            .collect();
        for &i in &picked {
            let read = &mut d.workforce.messages[i].read_by;
            if !read.contains(&me) {
                read.push(me.clone());
            }
        }
        Ok(if out.is_empty() {
            "No new messages.".to_owned()
        } else {
            json!(out).to_string()
        })
    })
}

fn request_review(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").unwrap_or_default();
    let message = write_task(app, store, caller, text("project"), |d, index, actor| {
        let reviewer = member_id(d, index, &text("reviewer").unwrap_or_default())?;
        if caller.member_id() == Some(reviewer.as_str()) {
            return Err("Ask another member to review your work.".into());
        }
        let title = task_title(&d.projects[index], &task_id)?;
        set_task(
            &mut d.projects[index],
            &task_id,
            None,
            Some(Status::InReview),
            None,
            actor,
        )?;
        let note = text("note").filter(|n| !n.trim().is_empty()).unwrap_or_default();
        let body = format!("Please review “{title}”.\n\n{note}").trim().to_owned();
        let project_id = d.projects[index].id.clone();
        bots::post(
            d,
            &project_id,
            &sender(caller),
            &format!("member:{reviewer}"),
            MessageKind::Review,
            Some(task_id.clone()),
            &body,
        )
    })?;
    bots::told(app, &message);
    Ok("The task is in review; the reviewer was asked.".into())
}

fn report_blocker(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").filter(|t| !t.is_empty());
    let reason = text("reason").unwrap_or_default();
    let message = write_task(app, store, caller, text("project"), |d, index, actor| {
        if let Some(id) = &task_id {
            let task = d.projects[index]
                .tasks
                .iter()
                .find(|t| &t.id == id)
                .ok_or("No task has this id.")?;
            let mut tags = task.tags.clone();
            tags.push("blocked".into());
            set_task(&mut d.projects[index], id, None, None, Some(tags), actor)?;
        }
        let project_id = d.projects[index].id.clone();
        bots::post(
            d,
            &project_id,
            &sender(caller),
            HERMES,
            MessageKind::Blocker,
            task_id.clone(),
            &reason,
        )
    })?;
    bots::told(app, &message);
    Ok("Hermes and the user see it. Wait for an answer in your messages (get_messages).".into())
}

fn delegate(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let (message, created, project_id, member) = write_task(app, store, caller, text("project"), |d, index, actor| {
        let member = member_id(d, index, &text("to").unwrap_or_default())?;
        let p = &mut d.projects[index];
        let task = NewTask {
            title: text("title").unwrap_or_default(),
            parent_id: text("parent_id").filter(|p| !p.is_empty()),
            status: Some(Status::Todo),
            service_id: None,
            priority: None,
            version: None,
        };
        tasks::create(p, task, crate::projects::now(), actor)?;
        let created = p.tasks.last().map(|t| t.id.clone()).unwrap_or_default();
        let new = p.tasks.last().ok_or("The task was not created.")?;
        let mut fields = TaskFields::of(new);
        fields.description = text("description").unwrap_or_default();
        fields.assignee = Some(Some(member.clone()));
        if let Some(priority) = board::priority(text("priority"))? {
            fields.priority = priority;
        }
        if let Some(ids) = args.get("blocked_by").and_then(Value::as_array) {
            fields.blocked_by = Some(ids.iter().filter_map(Value::as_str).map(str::to_owned).collect());
        }
        tasks::update(p, &created, fields, actor)?;
        let title = text("title").unwrap_or_default();
        let project_id = p.id.clone();
        let body = format!(
            "Over to you: “{}”.\n\n{}",
            title.trim(),
            text("description").unwrap_or_default()
        )
        .trim()
        .to_owned();
        let message = bots::post(
            d,
            &project_id,
            &sender(caller),
            &format!("member:{member}"),
            MessageKind::Delegation,
            Some(created.clone()),
            &body,
        )?;
        Ok((message, created, project_id, member))
    })?;
    bots::told(app, &message);
    event(app, &project_id, Some(member), "assigned", Some(created.clone()), None);
    Ok(format!("Created task {created} and gave it to the member."))
}

fn handoff(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").unwrap_or_default();
    let message = write_task(app, store, caller, text("project"), |d, index, actor| {
        let to = member_id(d, index, &text("to").unwrap_or_default())?;
        let task = d.projects[index]
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .ok_or("No task has this id.")?;
        if let Some(me) = caller.member_id()
            && task.assignee.as_deref() != Some(me)
        {
            return Err("Only the member who has a task hands it over.".into());
        }
        let title = task.title.clone();
        set_task(
            &mut d.projects[index],
            &task_id,
            Some(Some(to.clone())),
            None,
            None,
            actor,
        )?;
        let body = format!("Handing “{title}” over to you.\n\n{}", text("note").unwrap_or_default())
            .trim()
            .to_owned();
        let project_id = d.projects[index].id.clone();
        bots::post(
            d,
            &project_id,
            &sender(caller),
            &format!("member:{to}"),
            MessageKind::Handoff,
            Some(task_id.clone()),
            &body,
        )
    })?;
    bots::told(app, &message);
    Ok("Handed over; the member was told.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bots::BotInput;

    /// Matepedia with a Developer and a Reviewer, and two tasks, the second waiting on the first.
    fn data() -> (Data, String, String, String, String) {
        let mut d: Data = serde_json::from_str(
            r#"{"projects":[{"id":"a","name":"Matepedia","createdAt":1},{"id":"b","name":"AVA Code","createdAt":1}]}"#,
        )
        .unwrap();
        let dev = bots::save(
            &mut d,
            None,
            BotInput {
                name: "Developer".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let rev = bots::save(
            &mut d,
            None,
            BotInput {
                name: "Reviewer".into(),
                ..Default::default()
            },
        )
        .unwrap();
        let m1 = bots::add(&mut d, "a", &dev.id, None).unwrap().id;
        let m2 = bots::add(&mut d, "a", &rev.id, None).unwrap().id;
        let p = &mut d.projects[0];
        for title in ["First", "Second"] {
            let task = NewTask {
                title: title.into(),
                parent_id: None,
                status: None,
                service_id: None,
                priority: None,
                version: None,
            };
            tasks::create(p, task, 1, "you").unwrap();
        }
        let (t1, t2) = (p.tasks[0].id.clone(), p.tasks[1].id.clone());
        p.tasks[1].blocked_by = vec![t1.clone()];
        (d, m1, m2, t1, t2)
    }

    fn member(project: &str, id: &str) -> Caller {
        Caller {
            project: Some(project.into()),
            member: Some(id.into()),
        }
    }

    #[test]
    fn one_member_claims_a_task() {
        let (mut d, m1, m2, t1, t2) = data();
        let (_, who, title) = claim_in(&mut d, &member("a", &m1), 0, &t1, "Developer").unwrap();
        assert_eq!((who.as_str(), title.as_str()), (m1.as_str(), "First"));
        let task = &d.projects[0].tasks[0];
        assert_eq!(task.assignee.as_deref(), Some(m1.as_str()));
        assert_eq!(task.status, Status::InProgress);
        assert!(
            task.activity
                .iter()
                .any(|a| a.action == "assignee" && a.actor == "Developer")
        );
        let refused = claim_in(&mut d, &member("a", &m2), 0, &t1, "Reviewer").unwrap_err();
        assert!(refused.contains("Developer already has"), "{refused}");
        assert!(
            claim_in(&mut d, &member("a", &m1), 0, &t1, "Developer").is_ok(),
            "claiming again is fine"
        );
        let waiting = claim_in(&mut d, &member("a", &m2), 0, &t2, "Reviewer").unwrap_err();
        assert!(waiting.contains("waits on First"), "{waiting}");
        // Hermes and agents outside the team assign; they do not claim.
        let hermes = Caller {
            project: None,
            member: Some(HERMES.into()),
        };
        assert!(claim_in(&mut d, &hermes, 0, &t1, "Hermes").is_err());
        // A disabled holder frees the task.
        d.projects[0].team.members[0].enabled = false;
        assert!(claim_in(&mut d, &member("a", &m2), 0, &t1, "Reviewer").is_ok());
    }

    #[test]
    fn members_cannot_act_elsewhere_or_when_disabled() {
        let (mut d, m1, _, _, _) = data();
        let caller = member("a", &m1);
        assert!(board::guard(&d, &caller, 0).is_ok());
        assert!(board::guard(&d, &caller, 1).is_err(), "not its project's board");
        assert!(claim_in(&mut d, &member("b", &m1), 1, "x", "Developer").is_err());
        d.projects[0].team.members[0].enabled = false;
        let refused = board::guard(&d, &caller, 0).unwrap_err();
        assert!(refused.contains("disabled"), "{refused}");
        assert!(board::guard(&d, &member("a", "gone"), 0).is_err());
    }

    #[test]
    fn only_hermes_and_outside_agents_organise() {
        let (mut d, m1, _, _, _) = data();
        let hermes = Caller {
            project: None,
            member: Some(HERMES.into()),
        };
        assert!(may_organise(&d, &hermes, Some("b")).is_ok());
        assert!(may_organise(&d, &hermes, None).is_ok());
        assert!(may_organise(&d, &member("a", &m1), Some("a")).is_err());
        assert!(
            may_organise(&d, &Caller::default(), Some("a")).is_ok(),
            "outside agents, by default"
        );
        d.settings.board_access.orchestrator = false;
        assert!(may_organise(&d, &hermes, Some("b")).is_err());
        assert!(board::guard(&d, &hermes, 1).is_err());
        assert_eq!(board::actor(&d, &member("a", &m1)), "Developer");
        assert_eq!(board::actor(&d, &hermes), "Hermes");
        assert_eq!(board::actor(&d, &Caller::default()), tasks::AGENT);
    }
}
