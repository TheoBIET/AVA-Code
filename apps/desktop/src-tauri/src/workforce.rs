//! The workforce's tools on the boards MCP server (WF-4, WF-5): who am I, the bots and the teams, claiming, assigning
//! and completing tasks, and the messages members, the lead and the user send each other. AVA keeps the state; MCP is
//! only the way in. Every write is a task activity entry or a message, and an event (events.rs).
//!
//! Who may do what: a team member (its `X-AVA-Member` header) works in its project; the lead (`X-AVA-Member: lead`,
//! the user's agent in Home's chat) orchestrates every project unless the user turned that off; a project's orchestrator session
//! (`X-AVA-Member: orchestrator`) leads its project, and the boards linked to it; an agent the user started outside a
//! team follows the boards' rules. Only the lead, orchestrators, or agents that are not team members, change bots and
//! teams and start members.

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::board::{self, Caller};
use crate::bots::{self, LEAD, MessageKind, ORCHESTRATOR};
use crate::events::{self, NewEvent};
use crate::store::{Data, Project, Store};
use crate::tasks::{self, Status, TaskFields};
use crate::workflow;

type Result<T> = std::result::Result<T, String>;

/// The project setting that lets agents move their tasks to done themselves, not to review.
const AGENTS_FINISH: &str = "workforce.agentsFinish";

/// Whether the project lets its agents move their tasks to done.
pub(crate) fn agents_finish(p: &Project) -> bool {
    p.settings.get(AGENTS_FINISH).and_then(Value::as_bool).unwrap_or(false)
}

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
    let mut save_fields = bot_fields;
    save_fields["bot"] = json!({
        "type": "string",
        "description": "The bot to change, by id or name; left out, a new bot is created (name required then).",
    });
    vec![
        tool(
            "whoami",
            "Who you are in AVA: your project, your team member and bot (identity, runtime), your memory folders in \
             the vault, your open tasks and unread messages, and your place on the team's org chart: who you report \
             to (`reportsTo`) and your reports (`reports`), the first ones to hand work to. The lead and agents \
             outside a team get what applies.",
            json!({}),
            &[],
        ),
        tool(
            "list_team",
            "A project's team: each member with its bot, runtime, state now (working, waiting, blocked, idle, \
             offline, from what its agents report), what it last did, its open tasks and sessions, and its place on \
             the team's org chart (reportsTo, reports, department). Your own reports come first (`yourReport`): \
             hand work to them before the others. Without a project, and outside one, every project's team.",
            json!({ "project": project }),
            &[],
        ),
        tool(
            "claim_task",
            "Takes a task for yourself before working on it, so no one else does the same work: you become its \
             assignee and it moves to in progress. Refused when another member has it, or while the tasks it waits \
             on are not done. To give a task to someone else, set its `assignees` with update_task or create_task: \
             they are told. On a shared board (a team's, synced between people), any agent claims: the task is \
             yours on the team's server for your git branch, and fails with who holds it when it is taken; \
             release_task when you are done.",
            json!({ "project": project, "task_id": task, "session": {
                "type": "string",
                "description": "On a shared board, the git branch you work on; AVA tells it for agents it started.",
            } }),
            &["task_id"],
        ),
        tool(
            "send_message",
            "Writes to a member, every member of a bot (`bot:<name>`), the whole team (`team`), the lead (`lead`) or \
             the user (`you`); it stays in the project's messages, where the user reads it too. `kind` says what the \
             message does besides: `review` asks `to` (another member) to review `task_id` and moves the task to in \
             review; `handoff` gives your task `task_id` to `to`, with where it stands; `blocker` says you are stuck \
             or need a decision (`to` defaults to the lead, the user sees it, the task gets the tag blocked) — also \
             for problems with the environment, such as a missing file, a credential that fails or a tool that \
             fails silently; `result` says your task `task_id` is finished: the body, what changed, what was tested \
             and what is left, goes in its comments and the task moves to review (to done where the project lets \
             agents finish), `to` defaulting to the lead.",
            json!({
                "project": project,
                "to": { "type": "string", "description": "A member id or bot name, bot:<name>, team, lead or you." },
                "body": { "type": "string", "description": "Markdown." },
                "kind": {
                    "type": "string",
                    "enum": ["message", "review", "handoff", "blocker", "result"],
                    "description": "message by default.",
                },
                "task_id": task,
            }),
            &["body"],
        ),
        tool(
            "get_messages",
            "Your messages: unread ones by default, oldest first; reading marks them read. The lead gets the \
             messages sent to the lead in every project.",
            json!({
                "project": project,
                "all": { "type": "boolean", "description": "Also the ones already read." },
                "limit": { "type": "integer", "description": "50 by default." },
            }),
            &[],
        ),
        tool(
            "list_bots",
            "The bots in full (identity, instructions, skills, runtimes): global ones, usable in every project, and \
             a project's private ones, with the projects whose team each is in.",
            json!({ "project": project }),
            &[],
        ),
        tool(
            "save_bot",
            "Creates a bot, global or private to a project, or changes one (fields left out stay as they are): every \
             member of a bot changes with it.",
            save_fields,
            &[],
        ),
        tool(
            "add_to_team",
            "Adds a bot (global, or private to the project) to a project's team as a new member.",
            json!({ "project": project, "bot": { "type": "string", "description": "The bot's id or name." }, "runtime": runtime }),
            &["bot"],
        ),
        tool(
            "start_member",
            "Starts a member of a project's team in AVA, now: on a task, in a session of its own (a git worktree on \
             a branch of its own) where it claims the task and works on it; without one, in the project's folder, \
             waiting for its messages. It runs on its runtime, with its autonomy. `restart` stops the member's \
             running agents first. Giving a task to a member with update_task or create_task starts it too, when \
             the lead or the project's orchestrator gives it and the member is not running yet.",
            json!({
                "project": project, "member": member("The member"), "task_id": task,
                "restart": { "type": "boolean", "description": "Stops its running agents first." },
            }),
            &["member"],
        ),
        tool(
            "stop_member",
            "Stops a member's running agents in AVA (their terminals close). Its tasks stay as they are: release or \
             give them to someone else with update_task.",
            json!({ "project": project, "member": member("The member") }),
            &["member"],
        ),
        tool(
            "update_member",
            "Changes a member of a project's team: its runtime, its instructions for this project, its autonomy; \
             disables it (AVA then refuses its writes), or takes it out of the team (`remove`: its tasks go back to \
             nobody, its memory stays).",
            json!({
                "project": project, "member": member("The member"), "runtime": runtime,
                "instructions": { "type": "string", "description": "Markdown, on top of its bot's." },
                "autonomy": { "type": "string", "enum": ["ask", "edits", "full"] },
                "enabled": { "type": "boolean" }, "model": { "type": "string" },
                "remove": { "type": "boolean", "description": "Takes the member out of the team." },
            }),
            &["member"],
        ),
    ]
}

/// The tools a team member sees: its work. Setting up teams and bots is for the lead and the user's own agents.
pub const MEMBER_TOOLS: &[&str] = &["whoami", "list_team", "claim_task", "send_message", "get_messages"];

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
                .map(|b| bot_json(d, b, "private", true))
                .chain(d.workforce.bots.iter().map(|b| bot_json(d, b, "global", true)))
                .collect();
            Ok(json!(bots).to_string())
        }),
        "save_bot" => save_bot(
            app,
            &store,
            caller,
            args,
            text("bot").is_none_or(|b| b.trim().is_empty()),
        ),
        "list_team" => store.read(|d| {
            let states = live_states(app);
            match optional_project(d, caller, text("project"))? {
                Some(p) => Ok(json!(team_json(d, p, &states, caller)).to_string()),
                None => {
                    let all: Vec<Value> = d
                        .projects
                        .iter()
                        .filter(|p| !p.team.members.is_empty())
                        .map(|p| json!({ "project": { "id": p.id, "name": p.name }, "team": team_json(d, p, &states, caller) }))
                        .collect();
                    Ok(json!(all).to_string())
                }
            }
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
        "update_member" => change_team(app, &store, caller, text("project"), |d, index| {
            let id = member_id(d, index, &text("member").unwrap_or_default())?;
            if args.get("remove").and_then(Value::as_bool) == Some(true) {
                let project_id = d.projects[index].id.clone();
                return Ok(if bots::remove_member(d, &project_id, &id)? {
                    format!("Turned member {id} off here: a global bot stays in every team.")
                } else {
                    format!("Took member {id} out of the team.")
                });
            }
            let p = &d.projects[index];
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
        "start_member" | "stop_member" => {
            let action = match (name, args.get("restart").and_then(Value::as_bool) == Some(true)) {
                ("stop_member", _) => RunAction::Stop,
                (_, true) => RunAction::Restart,
                _ => RunAction::Start,
            };
            run_member(
                app,
                &store,
                caller,
                text("project"),
                &text("member").unwrap_or_default(),
                text("task_id").filter(|t| !t.trim().is_empty()),
                action,
            )
        }
        "claim_task" => claim(
            app,
            &store,
            caller,
            text("project"),
            &text("task_id").unwrap_or_default(),
        ),
        "send_message" => match text("kind").as_deref().unwrap_or("message") {
            "message" => match text("to").filter(|t| !t.trim().is_empty()) {
                Some(to) => message(
                    app,
                    &store,
                    caller,
                    text("project"),
                    &to,
                    MessageKind::Message,
                    text("task_id"),
                    &text("body").unwrap_or_default(),
                )
                .map(|m| format!("Sent message {}.", m.id)),
                None => Err("Say who to write to (`to`).".into()),
            },
            "review" => request_review(app, &store, caller, args),
            "handoff" => handoff(app, &store, caller, args),
            "blocker" => report_blocker(app, &store, caller, args),
            "result" => complete(app, &store, caller, args),
            other => Err(format!("No message kind is called {other}.")),
        },
        "get_messages" => inbox(&store, caller, text("project"), args),
        _ => return None,
    };
    Some(out)
}

// ---- Who and where -------------------------------------------------------------------------------------------------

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
        .ok_or("Only a team member started by AVA claims a task; to give one, set its assignees (update_task).")?;
    if caller.project.as_deref() != Some(d.projects[index].id.as_str()) {
        return Err("You can only do this in your own project.".into());
    }
    Ok(member.to_owned())
}

/// Who a message from the caller is from.
pub(crate) fn sender(caller: &Caller) -> String {
    if caller.lead() {
        LEAD.into()
    } else if caller.orchestrator() {
        ORCHESTRATOR.into()
    } else {
        caller.member_id().unwrap_or(tasks::AGENT).to_owned()
    }
}

/// Whether the caller may change bots and teams: the lead (when allowed), or an agent that is not a team member and may
/// write to the board.
fn may_organise(d: &Data, caller: &Caller, project: Option<&str>) -> Result<()> {
    board::check_member(d, caller)?;
    if caller.member_id().is_some() {
        return Err("Team members do not change bots or teams: ask the lead or the user (send_message).".into());
    }
    let allowed = match project {
        Some(p) => board::may_write(d, caller, p),
        None if caller.lead() => d.settings.board_access.orchestrator,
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
            "lead": caller.lead(),
            "project": project.map(|p| json!({ "id": p.id, "name": p.name, "folder": p.workspace.as_ref().or(p.path.as_ref()) })),
        });
        if let (Some(p), Some(m)) = (project, me) {
            let bot = bots::bot(d, p, &m.bot_id);
            out["member"] = json!({
                "id": m.id,
                "enabled": m.enabled,
                "runtime": bots::runtime(p, m, bot),
                "autonomy": m.autonomy,
                "instructions": m.instructions,
                "bot": bot.map(|b| json!({ "id": b.id, "name": b.name, "role": b.role, "skills": b.skills })),
            });
            let open: Vec<Value> = p
                .tasks
                .iter()
                .filter(|t| t.assignees.contains(&m.id) && !workflow::is_done(p, &t.status) && !t.archived)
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
        } else if caller.lead() {
            let unread = d.workforce.messages.iter().filter(|x| x.to == LEAD && !x.read_by.iter().any(|r| r == LEAD)).count();
            out["unreadMessages"] = json!(unread);
            out["role"] = json!(LEAD_ROLE);
        } else if caller.orchestrator() {
            let unread = d
                .workforce
                .messages
                .iter()
                .filter(|x| project.is_some_and(|p| x.project_id == p.id) && for_orchestrator(x) && !x.read_by.iter().any(|r| r == ORCHESTRATOR))
                .count();
            out["unreadMessages"] = json!(unread);
            out["role"] = json!(ORCHESTRATOR_ROLE);
        } else if member.is_some() {
            out["warning"] = json!("Your member id is not in this project's team anymore.");
        }
        if let Some(p) = project {
            // The team's chart: who the caller reports to, and its reports, the first ones to delegate to.
            let me = crate::org_chart::caller_node(caller);
            let chart = &p.team.chart;
            let node = |id: &str| json!({ "id": id, "name": crate::org_chart::node_name(d, p, id) });
            out["reportsTo"] = json!(chart.manager_of(&me).map(node));
            out["reports"] = json!(chart.reports_of(&me).into_iter().map(node).collect::<Vec<_>>());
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

/// A project's team as list_team gives it: the caller's reports on the team's chart first (the ones to delegate to),
/// each member with its place on the chart.
fn team_json(
    d: &Data,
    p: &Project,
    states: &std::collections::HashMap<String, events::MemberState>,
    caller: &Caller,
) -> Vec<Value> {
    let chart = &p.team.chart;
    let me = crate::org_chart::caller_node(caller);
    let mine = chart.reports_of(&me);
    let mut members: Vec<&bots::Member> = p.team.members.iter().collect();
    // Stable: the caller's reports in the chart's order, then the rest as they were.
    members.sort_by_key(|m| mine.iter().position(|r| *r == m.id).unwrap_or(usize::MAX));
    let node = |id: &str| json!({ "id": id, "name": crate::org_chart::node_name(d, p, id) });
    members
        .into_iter()
        .map(|m| {
            let bot = bots::bot(d, p, &m.bot_id);
            let state = states.get(&m.id);
            let tasks: Vec<Value> = p
                .tasks
                .iter()
                .filter(|t| t.assignees.contains(&m.id) && !workflow::is_done(p, &t.status) && !t.archived)
                .map(|t| json!({ "id": t.id, "title": t.title, "status": t.status }))
                .collect();
            // A multi-repo session counts once, at its folder.
            let sessions: Vec<Value> = crate::session_groups::places(p)
                .iter()
                .filter(|s| s.member_id.as_deref() == Some(m.id.as_str()))
                .map(|s| json!({ "name": s.name, "branch": s.branch, "path": s.path }))
                .collect();
            json!({
                "id": m.id,
                "bot": bot.map(|b| json!({ "id": b.id, "name": b.name, "role": b.role, "skills": b.skills })),
                "runtime": bots::runtime(p, m, bot),
                "enabled": m.enabled,
                "autonomy": m.autonomy,
                "state": if m.enabled { state.map_or(json!("offline"), |s| json!(s.state)) } else { json!("disabled") },
                "lastEvent": state.and_then(|s| s.last.as_ref()).map(|e| json!({ "kind": e.kind, "detail": e.detail, "at": e.at })),
                "running": state.map_or(0, |s| s.running),
                "tasks": tasks,
                "sessions": sessions,
                "reportsTo": chart.manager_of(&m.id).map(node),
                "reports": chart.reports_of(&m.id).into_iter().map(node).collect::<Vec<_>>(),
                "department": chart.department_of(&m.id).map(|x| x.name.clone()),
                "yourReport": mine.contains(&m.id.as_str()),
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
                avatar: bot.avatar.clone(),
                ava: bot.ava.clone(),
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

/// Changes a project's team, for those who may: the lead, or agents outside the team.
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

/// The task's assignees once given to `member`: its people stay, the team's other members make way.
fn given_to(p: &Project, task: &tasks::Task, member: &str) -> Vec<String> {
    let mut list: Vec<String> = task
        .assignees
        .iter()
        .filter(|a| !p.team.members.iter().any(|m| &m.id == *a))
        .cloned()
        .collect();
    list.push(member.to_owned());
    list
}

/// Sets a task's assignees and status through the usual update, so it is checked and logged.
fn set_task(
    p: &mut Project,
    id: &str,
    assignees: Option<Vec<String>>,
    status: Option<Status>,
    tags: Option<Vec<String>>,
    actor: &str,
) -> Result<()> {
    let task = p.tasks.iter().find(|t| t.id == id).ok_or("No task has this id.")?;
    let mut fields = TaskFields::of(task);
    if assignees.is_some() {
        fields.assignees = assignees;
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
    let note = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| board::missing_note(p, task_id, true, false))
            .unwrap_or_default()
    });
    Ok(format!("You have “{title}”.{note}"))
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
    if let Some(other) = task
        .assignees
        .iter()
        .find(|a| **a != me && p.team.members.iter().any(|m| m.id == **a && m.enabled))
    {
        return Err(format!(
            "{} already has this task: ask them (send_message) or the lead.",
            bots::display_name(d, p, other)
        ));
    }
    let waiting: Vec<String> = tasks::open_blockers(p, task).iter().map(|t| t.title.clone()).collect();
    if !waiting.is_empty() {
        return Err(format!("This task waits on {} first.", waiting.join(", ")));
    }
    let status = workflow::waiting(p, &task.status).then(|| workflow::start(p));
    let title = task.title.clone();
    let project_id = p.id.clone();
    let assignees = given_to(p, task, &me);
    set_task(&mut d.projects[index], task_id, Some(assignees), status, None, actor)?;
    Ok((project_id, me, title))
}

/// Tells a member it was given a task (by update_task or create_task), unless it gave it to itself.
pub(crate) fn tell_assigned(app: &AppHandle, caller: &Caller, project_id: &str, task_id: &str, member: &str) {
    if caller.member_id() == Some(member) {
        return;
    }
    let store = app.state::<Store>();
    let posted = store.write(|d| {
        let index = board::position(&d.projects, project_id)?;
        let p = &d.projects[index];
        let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("No task has this id.")?;
        let body = format!("Over to you: “{}”.\n\n{}", task.title, task.description.trim())
            .trim()
            .to_owned();
        bots::post(
            d,
            project_id,
            &sender(caller),
            &format!("member:{member}"),
            MessageKind::Delegation,
            Some(task_id.to_owned()),
            &body,
        )
    });
    if let Ok(message) = posted {
        bots::told(app, &message);
        event(
            app,
            project_id,
            Some(member.to_owned()),
            "assigned",
            Some(task_id.to_owned()),
            None,
        );
    }
    // Given by the lead or the orchestrator, the task starts the member, unless it already runs (it reads the message).
    if caller.lead() || caller.orchestrator() {
        let running = live_states(app).get(member).is_some_and(|s| s.running > 0);
        let ready = store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .is_some_and(|p| p.path.is_some() && p.team.members.iter().any(|m| m.id == member && m.enabled))
        });
        if ready && !running {
            let _ = app.emit(
                MEMBER_RUN_EVENT,
                MemberRun {
                    project_id: project_id.to_owned(),
                    member_id: member.to_owned(),
                    task_id: Some(task_id.to_owned()),
                    action: RunAction::Start,
                    by: if caller.lead() { "Lead" } else { "Orchestrator" }.into(),
                    unless_running: true,
                    delegation: None,
                },
            );
        }
    }
}

/// What the orchestrator session is told it is (whoami, and its system prompt).
pub(crate) const ORCHESTRATOR_ROLE: &str = "You are this project's orchestrator in AVA Code: the agent that leads its \
    board and its team, on the project's main folder. You may create and change tasks, bots and the team, give tasks \
    to members (giving one starts the member in a session of its own), start, stop and restart members \
    (start_member, stop_member), and write to the other boards the user linked to this one. Members report to you and \
    to the lead: read get_messages. Split the work into tasks, give each to the right member, follow them through, and \
    leave the code to the members unless asked. For a well-bounded piece of code, delegate_task starts a child agent \
    (claude, codex, claude:opus, codex:gpt-5.5, or a member) in a worktree of its own, with a brief: OWNS (the paths it \
    may change), MUST NOT TOUCH, DONE MEANS (a shell command that must exit 0) and RETURNS TO. AVA checks the brief, \
    has another model family review the work, and sends you the result; give two children paths that do not overlap.";

/// What the lead is told it is (whoami, and its system prompt in Home's chat and Home's runs).
pub(crate) const LEAD_ROLE: &str = "You are the user's lead in AVA Code: their own agent, started from AVA's Home, \
    across every project. Through AVA's ava-board and ava-orchestrator MCP servers you see every project's board and team: you may create and \
    change tasks, bots and teams, give tasks to members (giving one starts the member in a session of its own), start, \
    stop and restart members (start_member, stop_member), and write to every board the user lets you. Members report \
    to you (`lead`): read get_messages. Answer the user, keep the work moving to their review, and leave the code to \
    the members unless asked. For a well-bounded piece of code, delegate_task starts a child agent (claude, codex, \
    claude:opus, codex:gpt-5.5, opencode:<provider/model>, kilo, or a member) in a worktree of its own off your branch, with a brief: OWNS (the paths it \
    may change), MUST NOT TOUCH, DONE MEANS (a shell command that must exit 0) and RETURNS TO. AVA checks the brief \
    when it ends, has another model family review the work, and sends you the result (get_messages, \
    list_delegations); give two children paths that do not overlap.";

/// The messages the orchestrator reads: the ones to it, and the ones to the lead (members report to the lead by
/// default).
fn for_orchestrator(m: &bots::Message) -> bool {
    m.to == ORCHESTRATOR || m.to == LEAD
}

/// The event that asks the UI to start or stop a member: terminals are the UI's.
pub(crate) const MEMBER_RUN_EVENT: &str = "member-run";

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum RunAction {
    Start,
    Stop,
    Restart,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemberRun {
    pub project_id: String,
    pub member_id: String,
    pub task_id: Option<String>,
    pub action: RunAction,
    /// Who asked, for the user: "Orchestrator", "Lead", "Agent".
    pub by: String,
    /// Started by an assignment: not when the member already has an agent open.
    pub unless_running: bool,
    /// A delegation's child asked to run in a terminal (delegations.rs), or to stop: the UI opens or closes it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delegation: Option<crate::delegations::Open>,
}

/// Starts, restarts or stops a member, for the lead, an orchestrator or the user's own agents: checked here, done by the
/// UI, which owns the terminals.
fn run_member(
    app: &AppHandle,
    store: &Store,
    caller: &Caller,
    project: Option<String>,
    key: &str,
    task_id: Option<String>,
    action: RunAction,
) -> Result<String> {
    let (run, said) = store.read(|d| member_run(d, caller, project, key, task_id, action))?;
    if run.action == RunAction::Start
        && let Some(state) = live_states(app).get(&run.member_id)
        && state.running > 0
        && run.task_id.is_none()
    {
        return Ok("This member already runs: send it a message (send_message), or restart it (restart).".into());
    }
    app.emit(MEMBER_RUN_EVENT, &run).map_err(|e| e.to_string())?;
    // Stopping a lead stops the children it delegated to.
    if run.action == RunAction::Stop {
        crate::delegations::cancel_led_by(app, &run.project_id, &run.member_id, "Its lead was stopped.");
    }
    // The start goes through the watchdog like any other: when it will wait, the caller hears it now.
    if run.action != RunAction::Stop
        && let Some((why, ahead)) = crate::watchdog::would_wait(app)
    {
        let line = match ahead {
            0 => "first in line".to_owned(),
            1 => "1 start before it".to_owned(),
            n => format!("{n} starts before it"),
        };
        return Ok(format!(
            "{said}\n\nQueued, not started yet: {why}. It waits in AVA's queue ({line}) and starts on its own when \
             the machine has room; the user can start it anyway."
        ));
    }
    Ok(said)
}

/// The run asked for, checked: who may ask, the member, the task, the folder. With what to answer.
fn member_run(
    d: &Data,
    caller: &Caller,
    project: Option<String>,
    key: &str,
    task_id: Option<String>,
    action: RunAction,
) -> Result<(MemberRun, String)> {
    {
        let index = index_of(d, caller, project)?;
        let p = &d.projects[index];
        may_organise(d, caller, Some(&p.id))?;
        let id = member_id(d, index, key)?;
        let name = bots::display_name(d, p, &id);
        if action == RunAction::Stop {
            let run = MemberRun {
                project_id: p.id.clone(),
                member_id: id,
                task_id: None,
                action,
                by: board::actor(d, caller),
                unless_running: false,
                delegation: None,
            };
            return Ok((run, format!("Stopping {name}'s agents.")));
        }
        let member = p.team.members.iter().find(|m| m.id == id).ok_or("No such member.")?;
        if !member.enabled {
            return Err(format!("{name} is disabled: enable it first (update_member)."));
        }
        if p.path.is_none() {
            return Err(format!(
                "{} has no folder on this Mac: the user chooses one in AVA first.",
                p.name
            ));
        }
        let said = match &task_id {
            Some(task_id) => {
                let task = p
                    .tasks
                    .iter()
                    .find(|t| &t.id == task_id)
                    .ok_or("No task has this id.")?;
                if workflow::is_done(p, &task.status) || task.archived {
                    return Err("This task is finished.".into());
                }
                format!(
                    "Starting {name} on “{}”, in a session of its own: it claims the task, and reports with send_message.",
                    task.title
                )
            }
            None => format!("Starting {name} in the project's folder: tell it what to do with send_message."),
        };
        let run = MemberRun {
            project_id: p.id.clone(),
            member_id: id,
            task_id,
            action,
            by: board::actor(d, caller),
            unless_running: false,
            delegation: None,
        };
        Ok((run, said))
    }
}

fn complete(app: &AppHandle, store: &Store, caller: &Caller, args: &Value) -> Result<String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let task_id = text("task_id").unwrap_or_default();
    let summary = text("body").unwrap_or_default();
    let to = text("to")
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| LEAD.to_owned());
    let (message, project_id, finished) = write_task(app, store, caller, text("project"), |d, index, actor| {
        let p = &d.projects[index];
        let task = p.tasks.iter().find(|t| t.id == task_id).ok_or("No task has this id.")?;
        if let Some(me) = caller.member_id()
            && !task.assignees.iter().any(|a| a == me)
        {
            return Err("This task is not yours: claim it first (claim_task), or tell its assignee.".into());
        }
        let finish = agents_finish(p);
        let status = if finish { workflow::done(p) } else { workflow::review(p) };
        let title = task.title.clone();
        let project_id = p.id.clone();
        let p = &mut d.projects[index];
        tasks::comment(p, &task_id, &summary, actor)?;
        set_task(p, &task_id, None, Some(status.clone()), None, actor)?;
        let body = format!("Done: “{title}”.\n\n{}", summary.trim());
        let message = bots::post(
            d,
            &project_id,
            &sender(caller),
            &to,
            MessageKind::Result,
            Some(task_id.clone()),
            &body,
        )?;
        Ok((message, project_id, finish))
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
    Ok(if finished {
        "Done; the team was told.".into()
    } else {
        "Moved to review: the user checks it. The team was told.".into()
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
    let me = if caller.lead() {
        LEAD.to_owned()
    } else if caller.orchestrator() {
        ORCHESTRATOR.to_owned()
    } else {
        caller
            .member_id()
            .ok_or("Only team members, the lead and orchestrators have messages: AVA starts members from a project's Team tab.")?
            .to_owned()
    };
    store.write(|d| {
        let only = match project.filter(|p| !p.trim().is_empty()) {
            Some(key) => Some(d.projects[board::position(&d.projects, &key)?].id.clone()),
            None if caller.lead() => None,
            None => caller.project.clone(),
        };
        let member = if caller.lead() || caller.orchestrator() {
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
                who.push((LEAD.into(), "the lead".into()));
                who.push((ORCHESTRATOR.into(), "the orchestrator".into()));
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
                None if caller.orchestrator() => for_orchestrator(m),
                None => m.to == LEAD,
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
        let reviewer = member_id(d, index, &text("to").unwrap_or_default())?;
        if caller.member_id() == Some(reviewer.as_str()) {
            return Err("Ask another member to review your work.".into());
        }
        let title = task_title(&d.projects[index], &task_id)?;
        let review = workflow::review(&d.projects[index]);
        set_task(&mut d.projects[index], &task_id, None, Some(review), None, actor)?;
        let note = text("body").filter(|n| !n.trim().is_empty()).unwrap_or_default();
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
    let reason = text("body").unwrap_or_default();
    let to = text("to")
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| LEAD.to_owned());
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
            &to,
            MessageKind::Blocker,
            task_id.clone(),
            &reason,
        )
    })?;
    bots::told(app, &message);
    Ok("Sent; the user sees it too. The answer comes in your messages (get_messages).".into())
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
            && !task.assignees.iter().any(|a| a == me)
        {
            return Err("Only the member who has a task hands it over.".into());
        }
        let title = task.title.clone();
        let assignees = given_to(&d.projects[index], task, &to);
        set_task(&mut d.projects[index], &task_id, Some(assignees), None, None, actor)?;
        let body = format!("Handing “{title}” over to you.\n\n{}", text("body").unwrap_or_default())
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
    use crate::tasks::NewTask;

    #[test]
    fn members_see_a_few_general_tools() {
        let names: Vec<String> = tools().iter().map(|t| t["name"].as_str().unwrap().to_owned()).collect();
        for name in MEMBER_TOOLS {
            assert!(names.iter().any(|n| n == name), "{name} is a tool");
        }
        assert!(names.len() <= 11, "few tools, each general: {names:?}");
        for name in ["start_member", "stop_member"] {
            assert!(!MEMBER_TOOLS.contains(&name), "members do not start each other");
        }
        let send = tools().into_iter().find(|t| t["name"] == "send_message").unwrap();
        assert_eq!(
            send["inputSchema"]["properties"]["kind"]["enum"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
    }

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
        // Global bots are members of every project at once.
        let member = |d: &Data, bot: &str| {
            d.projects[0]
                .team
                .members
                .iter()
                .find(|m| m.bot_id == bot)
                .unwrap()
                .id
                .clone()
        };
        let (m1, m2) = (member(&d, &dev.id), member(&d, &rev.id));
        let p = &mut d.projects[0];
        for title in ["First", "Second"] {
            let task = NewTask {
                title: title.into(),
                parent_id: None,
                status: None,
                service_id: None,
                priority: None,
                version: None,
                kind: None,
                tags: Vec::new(),
                starter: None,
                ..Default::default()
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
            agent: None,
            branch: None,
            ..Default::default()
        }
    }

    #[test]
    fn list_team_offers_the_caller_s_reports_first() {
        let (mut d, m1, m2, ..) = data();
        d.projects[0].team.chart.links = vec![
            crate::org_chart::ReportLine {
                report: m2.clone(),
                manager: ORCHESTRATOR.into(),
            },
            crate::org_chart::ReportLine {
                report: m1.clone(),
                manager: m2.clone(),
            },
        ];
        let states = std::collections::HashMap::new();
        let p = &d.projects[0];
        let team = team_json(&d, p, &states, &member("a", ORCHESTRATOR));
        assert_eq!(team[0]["id"], m2.as_str());
        assert_eq!(team[0]["yourReport"], true);
        assert_eq!(team[0]["reportsTo"]["name"], "Orchestrator");
        assert_eq!(team[0]["reports"][0]["name"], "Developer");
        assert_eq!(team[1]["yourReport"], false);
        // For the Reviewer, its own report, the Developer, comes first.
        let mine = team_json(&d, p, &states, &member("a", &m2));
        assert_eq!(mine[0]["id"], m1.as_str());
    }

    #[test]
    fn the_orchestrator_is_its_project_s_lead_not_a_member() {
        let orchestrator = member("a", ORCHESTRATOR);
        assert!(orchestrator.orchestrator() && !orchestrator.lead());
        assert_eq!(orchestrator.member_id(), None);
        assert_eq!(sender(&orchestrator), ORCHESTRATOR);
        // Outside a project, the name means nothing.
        let nowhere = Caller {
            member: Some(ORCHESTRATOR.into()),
            ..Caller::default()
        };
        assert!(!nowhere.orchestrator());
        let (d, ..) = data();
        assert_eq!(
            bots::recipient(&d, &d.projects[0], "orchestrator").unwrap(),
            ORCHESTRATOR
        );
    }

    #[test]
    fn the_orchestrator_starts_and_stops_members() {
        let (mut d, m1, m2, t1, _) = data();
        let orchestrator = member("a", ORCHESTRATOR);
        let start = |d: &Data, caller: &Caller, task: Option<&str>, action| {
            member_run(d, caller, None, "Developer", task.map(str::to_owned), action)
        };
        // No folder on this Mac: nowhere to start it; stopping needs none.
        assert!(
            start(&d, &orchestrator, Some(&t1), RunAction::Start)
                .unwrap_err()
                .contains("no folder")
        );
        assert!(start(&d, &orchestrator, None, RunAction::Stop).is_ok());
        d.projects[0].path = Some("/tmp/matepedia".into());
        let (run, said) = start(&d, &orchestrator, Some(&t1), RunAction::Start).unwrap();
        assert_eq!(
            (run.member_id.as_str(), run.task_id.as_deref()),
            (m1.as_str(), Some(t1.as_str()))
        );
        assert_eq!(
            (run.action, run.by.as_str(), run.unless_running),
            (RunAction::Start, "Orchestrator", false)
        );
        assert!(said.contains("First"), "{said}");
        // A member does not start another; neither does another project's orchestrator, unless its board is linked.
        assert!(start(&d, &member("a", &m2), None, RunAction::Start).is_err());
        let other = member("b", ORCHESTRATOR);
        let from_b = |d: &Data| member_run(d, &other, Some("a".into()), "Developer", None, RunAction::Start);
        assert!(from_b(&d).is_err());
        d.settings.board_access.links.push(board::BoardLink {
            from: "b".into(),
            to: "a".into(),
        });
        assert!(from_b(&d).is_ok());
        // A disabled member, or a finished task, is not started.
        d.projects[0].tasks[0].status = Status::DONE;
        assert!(
            start(&d, &orchestrator, Some(&t1), RunAction::Start)
                .unwrap_err()
                .contains("finished")
        );
        d.projects[0]
            .team
            .members
            .iter_mut()
            .find(|m| m.id == m1)
            .unwrap()
            .enabled = false;
        assert!(
            start(&d, &orchestrator, None, RunAction::Start)
                .unwrap_err()
                .contains("disabled")
        );
    }

    #[test]
    fn the_orchestrator_reads_what_members_report() {
        let message = |to: &str| bots::Message {
            id: "1".into(),
            project_id: "a".into(),
            at: 1,
            from: "m1".into(),
            to: to.into(),
            kind: MessageKind::Result,
            task_id: None,
            body: "Done".into(),
            read_by: vec![],
        };
        assert!(for_orchestrator(&message(LEAD)) && for_orchestrator(&message(ORCHESTRATOR)));
        assert!(!for_orchestrator(&message(bots::YOU)));
    }

    #[test]
    fn one_member_claims_a_task() {
        let (mut d, m1, m2, t1, t2) = data();
        let (_, who, title) = claim_in(&mut d, &member("a", &m1), 0, &t1, "Developer").unwrap();
        assert_eq!((who.as_str(), title.as_str()), (m1.as_str(), "First"));
        let task = &d.projects[0].tasks[0];
        assert_eq!(task.assignees, std::slice::from_ref(&m1));
        assert_eq!(task.status, Status::IN_PROGRESS);
        assert!(
            task.activity
                .iter()
                .any(|a| a.action == "assignees" && a.actor == "Developer")
        );
        let refused = claim_in(&mut d, &member("a", &m2), 0, &t1, "Reviewer").unwrap_err();
        assert!(refused.contains("Developer already has"), "{refused}");
        assert!(
            claim_in(&mut d, &member("a", &m1), 0, &t1, "Developer").is_ok(),
            "claiming again is fine"
        );
        let waiting = claim_in(&mut d, &member("a", &m2), 0, &t2, "Reviewer").unwrap_err();
        assert!(waiting.contains("waits on First"), "{waiting}");
        // The lead and agents outside the team assign; they do not claim.
        let lead = Caller {
            project: None,
            member: Some(LEAD.into()),
            agent: None,
            branch: None,
            ..Default::default()
        };
        assert!(claim_in(&mut d, &lead, 0, &t1, "Lead").is_err());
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
    fn only_the_lead_and_outside_agents_organise() {
        let (mut d, m1, _, _, _) = data();
        let lead = Caller {
            project: None,
            member: Some(LEAD.into()),
            agent: None,
            branch: None,
            ..Default::default()
        };
        assert!(may_organise(&d, &lead, Some("b")).is_ok());
        assert!(may_organise(&d, &lead, None).is_ok());
        assert!(may_organise(&d, &member("a", &m1), Some("a")).is_err());
        assert!(
            may_organise(&d, &Caller::default(), Some("a")).is_ok(),
            "outside agents, by default"
        );
        d.settings.board_access.orchestrator = false;
        assert!(may_organise(&d, &lead, Some("b")).is_err());
        assert!(board::guard(&d, &lead, 1).is_err());
        assert_eq!(board::actor(&d, &member("a", &m1)), "Developer");
        assert_eq!(board::actor(&d, &lead), "Lead");
        assert_eq!(board::actor(&d, &Caller::default()), tasks::AGENT);
    }
}
