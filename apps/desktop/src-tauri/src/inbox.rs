//! The "needs you" inbox: everything across the projects that waits on the user, newest first. An agent asking a
//! permission or a question, an agent that stopped before its task was done, work ready for review, a blocker a bot
//! reported, a message or a comment that names the user, a pull request whose checks failed, pull requests whose CI
//! could not run at all (billing, no runner: one item per project), an agent stopped by a usage limit.
//!
//! Which of them need the user and which are only for their information is the UI's call (`lib/inboxItems.ts`, per
//! kind in `settings.json`).
//!
//! Items are derived, never stored: each source reads what AVA already keeps (the agents' events, the tasks, the team's
//! messages) and says what waits. Only what the user did about them persists, in `Data::inbox`: the items snoozed
//! until a time, and the ones dismissed. An item's id comes from what it is about (an event, a task's entry into
//! review, a message), so a new question or a second review gives a new item.
//!
//! A new kind of work plugs in as one more source (`SOURCES`): headless runs that finished or failed, say.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::asks::model::{Ask, AskStatus};
use crate::bots::{LEAD, MessageKind, ORCHESTRATOR, YOU};
use crate::events::{AgentEvent, Events};
use crate::sessions::Session;
use crate::store::{Data, Project, Store};
use crate::tasks::Task;
use crate::workflow;

type Result<T> = std::result::Result<T, String>;

const HOUR: u64 = 60 * 60 * 1000;
const DAY: u64 = 24 * HOUR;
/// An agent's question or stop older than this is history: its terminal is long gone.
const AGENT_WINDOW: u64 = DAY;
/// Messages and pull requests stay this long, unless dismissed.
const MESSAGE_WINDOW: u64 = 7 * DAY;
/// Mentions in comments stay this long, unless dismissed.
const MENTION_WINDOW: u64 = 14 * DAY;
/// Dismissed ids kept at most: the oldest go first (their items are long gone).
const DISMISSED_KEPT: usize = 1000;

/// What an item asks of the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// An agent asks a permission or a question.
    Question,
    /// An agent stopped, or failed, before its task was done.
    Stopped,
    /// Work ready for review: a task in review, a pull request opened, a review asked of the user.
    Review,
    /// A bot is stuck.
    Blocker,
    /// The user is named in a comment, or written to.
    Mention,
    /// The checks of an agent's pull request failed (ci.rs).
    CiFailed,
    /// Pull requests red only because the CI could not run (billing, spending limit, no runner, cancelled): one item
    /// per project, for the user, never an agent's fix.
    CiInfra,
    /// A delegation hit a cap (review rounds, handoffs between agents): the user decides (delegations.rs).
    Delegation,
    /// An agent hit a usage limit (limits.rs): it can go on with another account or agent.
    LimitHit,
    /// An agent asks the user to choose (asks/): a questionnaire or a design review, answered from the inbox.
    Ask,
}

/// Who an item comes from: a member (its bot's face), a plain agent (its provider's logo), the lead or a person.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Who {
    pub name: String,
    #[serde(default)]
    pub member_id: Option<String>,
    #[serde(default)]
    pub bot_id: Option<String>,
    #[serde(default)]
    pub runtime: Option<AgentKind>,
    /// Its manager line on the team's org chart, nearest first: who the ask goes up to before the user.
    #[serde(default)]
    pub managers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub kind: Kind,
    pub project_id: String,
    /// When it arrived, in milliseconds.
    pub at: u64,
    pub task_id: Option<String>,
    /// `STO-12`.
    pub task_key: Option<String>,
    pub task_title: Option<String>,
    pub who: Option<Who>,
    /// What it needs, in one line.
    pub summary: String,
    /// Where the agent works: a session's worktree, or the project's folder.
    pub folder: Option<String>,
    /// A pull request to review.
    pub url: Option<String>,
    /// The team message it comes from.
    pub message_id: Option<String>,
    /// The delegation it is about.
    pub delegation_id: Option<String>,
    /// For a usage limit: the account the agent ran on.
    pub account: Option<String>,
    /// Set on a snoozed item: when it comes back.
    pub snoozed_until: Option<u64>,
    /// For an ask: the ask itself, as the card answers it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<Box<Ask>>,
}

/// What the user did about the items: kept in `ava.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxState {
    #[serde(default)]
    pub snoozed: Vec<Snooze>,
    /// Items done with, by id, oldest first.
    #[serde(default)]
    pub dismissed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snooze {
    pub id: String,
    /// When it comes back, in milliseconds.
    pub until: u64,
}

/// The inbox as the UI shows it: what waits now, newest first, and what is snoozed, soonest back first.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    pub items: Vec<Item>,
    pub snoozed: Vec<Item>,
}

/// What the sources read.
pub(crate) struct Context<'a> {
    pub data: &'a Data,
    /// Oldest first, as `Events` keeps them.
    pub events: &'a [AgentEvent],
    pub now: u64,
}

/// A source of items: it reads AVA's state and says what waits on the user.
type Source = fn(&Context) -> Vec<Item>;

/// Every source, in no particular order: the items are sorted after.
const SOURCES: &[Source] = &[
    questions,
    stopped,
    reviews,
    messages,
    mentions,
    ci_failures,
    ci_infra,
    delegations,
    limits,
    asks,
];

/// Every item the sources give, snoozed and dismissed ones included, newest first.
pub(crate) fn derive(ctx: &Context) -> Vec<Item> {
    let mut items: Vec<Item> = SOURCES.iter().flat_map(|source| source(ctx)).collect();
    items.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.id.cmp(&b.id)));
    let mut seen = HashSet::new();
    items.retain(|i| seen.insert(i.id.clone()));
    items
}

/// The items as the user left them: dismissed ones out, snoozed ones aside until their time.
pub(crate) fn arrange(items: Vec<Item>, state: &InboxState, now: u64) -> Inbox {
    let dismissed: HashSet<&str> = state.dismissed.iter().map(String::as_str).collect();
    let mut inbox = Inbox::default();
    for mut item in items {
        if dismissed.contains(item.id.as_str()) {
            continue;
        }
        match state.snoozed.iter().find(|s| s.id == item.id && s.until > now) {
            Some(snooze) => {
                item.snoozed_until = Some(snooze.until);
                inbox.snoozed.push(item);
            }
            None => inbox.items.push(item),
        }
    }
    inbox.snoozed.sort_by_key(|i| i.snoozed_until);
    inbox
}

/// Snoozes an item until `until`; a snooze already there moves.
pub(crate) fn snooze(state: &mut InboxState, id: &str, until: u64) {
    state.snoozed.retain(|s| s.id != id);
    state.snoozed.push(Snooze {
        id: id.to_owned(),
        until,
    });
}

/// Takes the item out of the inbox for good.
pub(crate) fn dismiss(state: &mut InboxState, id: &str) {
    state.snoozed.retain(|s| s.id != id);
    if !state.dismissed.iter().any(|d| d == id) {
        state.dismissed.push(id.to_owned());
    }
}

/// Forgets what no longer matters: snoozes past their time, and snoozes and dismissals of items no source gives
/// anymore (their question was answered, their task moved on).
pub(crate) fn prune(state: &mut InboxState, live: &HashSet<String>, now: u64) {
    state.snoozed.retain(|s| s.until > now && live.contains(&s.id));
    state.dismissed.retain(|d| live.contains(d));
    if state.dismissed.len() > DISMISSED_KEPT {
        let extra = state.dismissed.len() - DISMISSED_KEPT;
        state.dismissed.drain(..extra);
    }
}

// ---- Sources -------------------------------------------------------------------------------------------------------

pub(crate) fn inside_of(path: &str, folder: &str) -> bool {
    path == folder || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))
}

/// The project and session an agent's folder belongs to: the session whose worktree holds it (a multi-repo session's
/// folder, for an agent there or in one of its repositories), else the project whose folder does. `project_id` (the
/// agent's own word) wins when given.
fn place<'a>(data: &'a Data, project_id: Option<&str>, cwd: Option<&str>) -> Option<(&'a Project, Option<Session>)> {
    let session_of = |p: &'a Project| -> Option<Session> {
        let cwd = cwd?;
        crate::session_groups::places(p)
            .into_iter()
            .filter(|s| inside_of(cwd, &s.path))
            .max_by_key(|s| s.path.len())
    };
    if let Some(id) = project_id
        && let Some(project) = data.projects.iter().find(|p| p.id == id)
    {
        return Some((project, session_of(project)));
    }
    let cwd = cwd?;
    data.projects
        .iter()
        .find_map(|p| session_of(p).map(|s| (p, Some(s))))
        .or_else(|| {
            data.projects
                .iter()
                .find(|p| p.path.as_deref().is_some_and(|path| inside_of(cwd, path)))
                .map(|p| (p, None))
        })
}

/// A member, the lead, the orchestrator, or a plain agent, as an item shows who it comes from.
fn who(data: &Data, project: &Project, member: Option<&str>, runtime: Option<AgentKind>) -> Option<Who> {
    match member {
        Some(LEAD) => Some(Who {
            name: "Lead".into(),
            ..Default::default()
        }),
        Some(ORCHESTRATOR) => Some(Who {
            name: "Orchestrator".into(),
            runtime,
            managers: crate::org_chart::manager_line(data, project, ORCHESTRATOR),
            ..Default::default()
        }),
        Some(id) if id != YOU => {
            let member = project.team.members.iter().find(|m| m.id == id);
            let bot = member.and_then(|m| crate::bots::bot(data, project, &m.bot_id));
            Some(Who {
                name: bot.map_or_else(|| "An agent".into(), |b| b.name.clone()),
                member_id: Some(id.to_owned()),
                bot_id: member.map(|m| m.bot_id.clone()),
                runtime: member.map(|m| crate::bots::runtime(project, m, bot)).or(runtime),
                managers: crate::org_chart::manager_line(data, project, id),
            })
        }
        _ => runtime.map(|kind| Who {
            name: kind.name().to_owned(),
            runtime: Some(kind),
            ..Default::default()
        }),
    }
}

/// The task an agent works on: its session's, the one its event names, or the one active task given to its member.
fn task_of<'a>(
    project: &'a Project,
    session: Option<&Session>,
    event_task: Option<&str>,
    member: Option<&str>,
) -> Option<&'a Task> {
    let by_id = |id: &str| project.tasks.iter().find(|t| t.id == id && !t.archived);
    if let Some(task) = session.and_then(|s| s.task_id.as_deref()).and_then(by_id) {
        return Some(task);
    }
    if let Some(task) = event_task.and_then(by_id) {
        return Some(task);
    }
    let member = member?;
    let mut mine = project
        .tasks
        .iter()
        .filter(|t| !t.archived && workflow::is_start(project, &t.status) && t.assignees.iter().any(|a| a == member));
    let first = mine.next()?;
    mine.next().is_none().then_some(first)
}

fn item(kind: Kind, id: String, project: &Project, task: Option<&Task>, at: u64, summary: String) -> Item {
    Item {
        id,
        kind,
        project_id: project.id.clone(),
        at,
        task_id: task.map(|t| t.id.clone()),
        task_key: task.filter(|t| t.number > 0).map(|t| crate::tasks::key_of(project, t)),
        task_title: task.map(|t| t.title.clone()),
        who: None,
        summary,
        folder: None,
        url: None,
        message_id: None,
        delegation_id: None,
        account: None,
        snoozed_until: None,
        ask: None,
    }
}

/// The first line of a text, cut to `n` characters.
fn line(text: &str, n: usize) -> String {
    let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let mut out: String = first.chars().take(n).collect();
    if out.len() < first.len() {
        out.push('…');
    }
    out
}

/// The newest event of each folder an agent reported from, within `window`.
fn newest_by_folder<'a>(ctx: &Context<'a>, window: u64) -> Vec<&'a AgentEvent> {
    let mut newest: HashMap<&str, &AgentEvent> = HashMap::new();
    for event in ctx.events {
        if let Some(cwd) = event.cwd.as_deref() {
            newest.insert(cwd, event);
        }
    }
    let mut list: Vec<&AgentEvent> = newest
        .into_values()
        .filter(|e| ctx.now.saturating_sub(e.at) < window)
        .collect();
    list.sort_by_key(|e| e.id);
    list
}

/// Claude Code's reminder after a minute idle: it waits, but asks nothing.
pub(crate) fn idle_reminder(detail: Option<&str>) -> bool {
    detail.is_some_and(|d| d.to_ascii_lowercase().contains("waiting for your input"))
}

/// Agents whose last word was a question or a permission prompt, until they move on.
fn questions(ctx: &Context) -> Vec<Item> {
    newest_by_folder(ctx, AGENT_WINDOW)
        .into_iter()
        .filter(|e| e.kind == "waiting" && !idle_reminder(e.detail.as_deref()))
        .filter_map(|e| {
            let (project, session) = place(ctx.data, e.project_id.as_deref(), e.cwd.as_deref())?;
            let member = e.member_id.as_deref();
            let task = task_of(project, session.as_ref(), e.task_id.as_deref(), member);
            let mut who = who(ctx.data, project, member, e.runtime);
            // A delegation's child asks through its lead: the user sees who asked it.
            if let Some(child) = e
                .cwd
                .as_deref()
                .and_then(|cwd| crate::delegations::child_at(ctx.data, cwd))
                && let Some(w) = who.as_mut()
            {
                w.name = format!("{} (via {})", w.name, child.lead_name);
            }
            let name = who.as_ref().map_or("An agent", |w| w.name.as_str());
            let summary = e
                .detail
                .as_deref()
                .map(|d| line(d, 160))
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| format!("{name} asks a question"));
            let mut out = item(
                Kind::Question,
                format!("question:{}:{}", e.at, e.id),
                project,
                task,
                e.at,
                summary,
            );
            out.who = who;
            out.folder = e.cwd.clone();
            Some(out)
        })
        .collect()
}

/// Agents that ended while their task is still in progress: they stopped, or failed, before finishing.
fn stopped(ctx: &Context) -> Vec<Item> {
    newest_by_folder(ctx, AGENT_WINDOW)
        .into_iter()
        .filter(|e| e.kind == "ended")
        .filter_map(|e| {
            let (project, session) = place(ctx.data, e.project_id.as_deref(), e.cwd.as_deref())?;
            let member = e.member_id.as_deref();
            // The run's own task: the session's, or the one its member claimed in it.
            let claimed = ctx
                .events
                .iter()
                .rev()
                .filter(|x| x.cwd == e.cwd && x.at <= e.at)
                .take_while(|x| x.kind != "started")
                .find_map(|x| x.task_id.as_deref());
            let task = task_of(project, session.as_ref(), claimed.or(e.task_id.as_deref()), member)?;
            if !workflow::is_start(project, &task.status) {
                return None;
            }
            let code = e
                .detail
                .as_deref()
                .and_then(|d| d.strip_prefix("exit code "))
                .and_then(|c| c.trim().parse::<i32>().ok());
            let summary = match code {
                Some(code) if code != 0 => format!("Failed before finishing (exit code {code})"),
                _ => "Stopped before finishing".to_owned(),
            };
            let mut out = item(
                Kind::Stopped,
                format!("stopped:{}:{}", e.at, e.id),
                project,
                Some(task),
                e.at,
                summary,
            );
            out.who = who(ctx.data, project, member, e.runtime);
            out.folder = e.cwd.clone();
            Some(out)
        })
        .collect()
}

/// Agents stopped by a usage limit, until an agent is prompted or started again in their folder.
fn limits(ctx: &Context) -> Vec<Item> {
    let mut last: HashMap<&str, &AgentEvent> = HashMap::new();
    for event in ctx.events {
        if let Some(cwd) = event.cwd.as_deref()
            && matches!(event.kind.as_str(), crate::limits::EVENT_KIND | "prompt" | "started")
        {
            last.insert(cwd, event);
        }
    }
    let mut hits: Vec<&AgentEvent> = last
        .into_values()
        .filter(|e| e.kind == crate::limits::EVENT_KIND && ctx.now.saturating_sub(e.at) < AGENT_WINDOW)
        .collect();
    hits.sort_by_key(|e| e.id);
    hits.into_iter()
        .filter_map(|e| {
            let (project, session) = place(ctx.data, e.project_id.as_deref(), e.cwd.as_deref())?;
            let member = e.member_id.as_deref();
            let task = task_of(project, session.as_ref(), e.task_id.as_deref(), member);
            let who = who(ctx.data, project, member, e.runtime);
            let summary = e
                .detail
                .as_deref()
                .map(|d| line(d, 160))
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| "Hit its usage limit".to_owned());
            let mut out = item(
                Kind::LimitHit,
                format!("limit:{}:{}", e.at, e.id),
                project,
                task,
                e.at,
                summary,
            );
            out.who = who;
            out.folder = e.cwd.clone();
            out.account = e.account.clone();
            Some(out)
        })
        .collect()
}

/// `pull request #12` from a pull request's URL, `merge request !12` from a GitLab merge request's.
fn pull_number(url: &str) -> Option<String> {
    let (noun, rest) = match url.split_once("/pull/") {
        Some((_, rest)) => ("pull request #", rest),
        None => ("merge request !", url.split_once("/merge_requests/")?.1),
    };
    let number = rest.split(['/', '?', '#']).next()?;
    (!number.is_empty() && number.chars().all(|c| c.is_ascii_digit())).then(|| format!("{noun}{number}"))
}

/// "2 pull requests", "1 merge request", "1 pull request and 2 merge requests": GitHub's and GitLab's own words.
fn counted_pulls(pull_requests: usize, merge_requests: usize) -> String {
    let counted = |n: usize, noun: &str| match n {
        1 => format!("1 {noun}"),
        n => format!("{n} {noun}s"),
    };
    match (pull_requests, merge_requests) {
        (p, 0) => counted(p, "pull request"),
        (0, m) => counted(m, "merge request"),
        (p, m) => format!("{} and {}", counted(p, "pull request"), counted(m, "merge request")),
    }
}

/// "merge request" for a GitLab merge request's link, else "pull request".
fn pull_noun(url: Option<&str>) -> &'static str {
    if url.is_some_and(|u| u.contains("/merge_requests/")) {
        "merge request"
    } else {
        "pull request"
    }
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// The agent an activity's actor names (`agent/claude`), as an item shows it.
fn actor_runtime(actor: &str) -> Option<AgentKind> {
    let kind = actor.rsplit_once('/')?.1;
    serde_json::from_value(serde_json::Value::String(kind.to_owned())).ok()
}

/// Tasks in review (each entry into review is a new item), and pull requests an agent opened on a task still at work.
fn reviews(ctx: &Context) -> Vec<Item> {
    let mut out = Vec::new();
    for project in &ctx.data.projects {
        for task in project.tasks.iter().filter(|t| !t.archived) {
            let member = task
                .assignees
                .iter()
                .find(|a| project.team.members.iter().any(|m| &m.id == *a))
                .map(String::as_str);
            let pr = task.pull_request.as_deref().filter(|u| !u.trim().is_empty());
            if workflow::is_review(project, &task.status) {
                let entry = task
                    .activity
                    .iter()
                    .rev()
                    .find(|a| a.action == "status" && a.to.as_deref() == Some(task.status.as_str()));
                let at = entry.map_or(task.created_at, |a| a.at);
                let runtime = entry.and_then(|a| actor_runtime(&a.actor));
                let pulls = task.pulls().len();
                let summary = match pr.and_then(pull_number) {
                    // A multi-repo session's task: one per repository.
                    Some(_) if pulls > 1 => format!("{pulls} {}s are ready for review", pull_noun(pr)),
                    Some(n) => format!("{} is ready for review", capitalized(&n)),
                    None if pr.is_some() => format!("Its {} is ready for review", pull_noun(pr)),
                    None => "Ready for review".to_owned(),
                };
                let mut found = item(
                    Kind::Review,
                    format!("review:{}:{at}", task.id),
                    project,
                    Some(task),
                    at,
                    summary,
                );
                found.who = who(ctx.data, project, member, runtime);
                found.url = pr.map(str::to_owned);
                out.push(found);
                continue;
            }
            if workflow::category(project, &task.status) != workflow::Category::Started {
                continue;
            }
            let Some(opened) = task.activity.iter().rev().find(|a| {
                a.action == "pullRequest" && a.actor.starts_with("agent") && a.to.as_deref() == pr && pr.is_some()
            }) else {
                continue;
            };
            if ctx.now.saturating_sub(opened.at) > MESSAGE_WINDOW {
                continue;
            }
            let summary = match pr.and_then(pull_number) {
                Some(n) => format!("Opened {n}"),
                None => format!("Opened a {}", pull_noun(pr)),
            };
            let mut found = item(
                Kind::Review,
                format!("pr:{}:{}", task.id, opened.at),
                project,
                Some(task),
                opened.at,
                summary,
            );
            found.who = who(ctx.data, project, member, actor_runtime(&opened.actor));
            found.url = pr.map(str::to_owned);
            out.push(found);
        }
    }
    out
}

/// Blockers a bot reported (to anyone: only the user can unblock most), and messages written to the user.
fn messages(ctx: &Context) -> Vec<Item> {
    ctx.data
        .workforce
        .messages
        .iter()
        .filter(|m| m.from != YOU && ctx.now.saturating_sub(m.at) < MESSAGE_WINDOW)
        .filter_map(|m| {
            let kind = match m.kind {
                MessageKind::Blocker => Kind::Blocker,
                _ if m.to != YOU => return None,
                MessageKind::Review => Kind::Review,
                _ => Kind::Mention,
            };
            let project = ctx.data.projects.iter().find(|p| p.id == m.project_id)?;
            let task = m
                .task_id
                .as_deref()
                .and_then(|id| project.tasks.iter().find(|t| t.id == id));
            let mut out = item(
                kind,
                format!("message:{}", m.id),
                project,
                task,
                m.at,
                line(&m.body, 160),
            );
            out.who = who(ctx.data, project, Some(m.from.as_str()), None);
            out.message_id = Some(m.id.clone());
            Some(out)
        })
        .collect()
}

/// Whether a comment names the user: `@you`, or their GitHub login.
fn names_user(body: &str, login: Option<&str>) -> bool {
    let lower = body.to_ascii_lowercase();
    let mut handles = vec!["you".to_owned()];
    if let Some(login) = login.filter(|l| !l.is_empty()) {
        handles.push(login.to_ascii_lowercase());
    }
    handles.iter().any(|handle| {
        let needle = format!("@{handle}");
        lower.match_indices(&needle).any(|(at, _)| {
            let before = lower[..at].chars().next_back();
            let after = lower[at + needle.len()..].chars().next();
            !before.is_some_and(|c| c.is_alphanumeric())
                && !after.is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_')
        })
    })
}

/// Comments by an agent or a teammate that name the user.
fn mentions(ctx: &Context) -> Vec<Item> {
    let login = ctx.data.settings.github.as_ref().map(|a| a.login.as_str());
    let mut out = Vec::new();
    for project in &ctx.data.projects {
        for task in project.tasks.iter().filter(|t| !t.archived) {
            for comment in &task.comments {
                let own = comment.author == YOU || login.is_some_and(|l| comment.author.eq_ignore_ascii_case(l));
                if own
                    || ctx.now.saturating_sub(comment.created_at) > MENTION_WINDOW
                    || !names_user(&comment.body, login)
                {
                    continue;
                }
                let name = if comment.author == crate::tasks::AGENT {
                    "An agent".to_owned()
                } else {
                    comment.author.clone()
                };
                let mut found = item(
                    Kind::Mention,
                    format!("mention:{}", comment.id),
                    project,
                    Some(task),
                    comment.created_at,
                    line(&comment.body, 160),
                );
                found.who = Some(Who {
                    name,
                    ..Default::default()
                });
                out.push(found);
            }
        }
    }
    out
}

/// Open pull requests whose checks failed on their head commit: one item per commit, until the checks change.
fn ci_failures(ctx: &Context) -> Vec<Item> {
    use crate::ci::{CheckState, PullState};
    ctx.data
        .ci
        .pulls
        .iter()
        .filter(|p| p.state == CheckState::Failing && p.pull_state == PullState::Open && p.infra().is_none())
        .filter_map(|pull| {
            let project = ctx.data.projects.iter().find(|p| p.id == pull.project_id)?;
            let task = pull
                .task_id
                .as_deref()
                .and_then(|id| project.tasks.iter().find(|t| t.id == id && !t.archived));
            // Its session: in a multi-repo session, the group (its folder, agent and member), by the PR's repository.
            let repo = crate::ci::pull_parts(&pull.url).map(|(owner, name, _)| format!("{owner}/{name}"));
            let session = crate::session_groups::on_branch(project, &pull.branch, repo.as_deref()).and_then(|found| {
                crate::session_groups::places(project)
                    .into_iter()
                    .find(|s| s.path == found.folder)
            });
            let session = session.as_ref();
            let failing: Vec<&str> = pull
                .checks
                .iter()
                .filter(|c| c.state == CheckState::Failing)
                .map(|c| c.name.as_str())
                .collect();
            let names = match failing.as_slice() {
                [] => String::new(),
                [one] => format!(": {one}"),
                [one, two] => format!(": {one} and {two}"),
                [one, rest @ ..] => format!(": {one} and {} more", rest.len()),
            };
            let at = pull.failed_at.unwrap_or(pull.changed_at);
            let mut out = item(
                Kind::CiFailed,
                format!("ci:{}:{}", pull.url, pull.head_sha),
                project,
                task,
                at,
                format!("CI failed on {}{names}", crate::ci::reference(&pull.url, pull.number)),
            );
            out.who = who(
                ctx.data,
                project,
                session.and_then(|s| s.member_id.as_deref()),
                session.and_then(|s| s.agent),
            );
            out.folder = session.map(|s| s.path.clone());
            out.url = Some(pull.url.clone());
            if task.is_none() {
                out.task_title = Some(pull.title.clone()).filter(|t| !t.is_empty());
            }
            Some(out)
        })
        .collect()
}

/// Open pull requests red only because the CI could not run them, one item per project: what the provider said,
/// the causes and the pull requests. Its id holds the causes and when the first of them failed, so the same outage
/// stays one item (dismissed, it stays away) and a new one comes back.
fn ci_infra(ctx: &Context) -> Vec<Item> {
    use crate::ci::{CheckState, Infra, PullCi, PullState};
    let mut by_project: Vec<(&str, Vec<(&PullCi, Infra)>)> = Vec::new();
    for pull in ctx.data.ci.pulls.iter().filter(|p| p.pull_state == PullState::Open) {
        let Some(cause) = pull.infra() else { continue };
        match by_project.iter_mut().find(|(id, _)| *id == pull.project_id) {
            Some((_, pulls)) => pulls.push((pull, cause)),
            None => by_project.push((pull.project_id.as_str(), vec![(pull, cause)])),
        }
    }
    by_project
        .into_iter()
        .filter_map(|(project_id, mut pulls)| {
            let project = ctx.data.projects.iter().find(|p| p.id == project_id)?;
            pulls.sort_by_key(|(p, cause)| (*cause, p.failed_at.unwrap_or(p.changed_at), p.number));
            let mut causes: Vec<Infra> = pulls.iter().map(|(_, c)| *c).collect();
            causes.dedup();
            let first = pulls.iter().map(|(p, _)| p.failed_at.unwrap_or(p.changed_at)).min()?;
            let last = pulls.iter().map(|(p, _)| p.failed_at.unwrap_or(p.changed_at)).max()?;
            let numbers: Vec<String> = pulls
                .iter()
                .map(|(p, _)| crate::ci::reference(&p.url, p.number))
                .collect();
            let said = pulls.iter().find_map(|(p, _)| {
                p.checks
                    .iter()
                    .filter(|c| c.state == CheckState::Failing)
                    .find_map(|c| c.diagnosis.as_ref()?.message.clone())
            });
            let words: Vec<&str> = causes.iter().map(|c| c.label()).collect();
            let mut summary = format!("{} on {}", words.join(", "), numbers.join(", "));
            if let Some(said) = said {
                summary.push_str(&format!(": {said}"));
            }
            let key: Vec<&str> = causes
                .iter()
                .map(|c| match c {
                    Infra::Billing => "billing",
                    Infra::Runner => "runner",
                    Infra::Cancelled => "cancelled",
                })
                .collect();
            let (lead, _) = pulls[0];
            let mut out = item(
                Kind::CiInfra,
                format!("ci-infra:{project_id}:{}:{first}", key.join("+")),
                project,
                None,
                last,
                line(&summary, 200),
            );
            out.url = Some(lead.url.clone());
            let merge_requests = pulls
                .iter()
                .filter(|(p, _)| crate::gitlab_mr::parse(&p.url).is_some())
                .count();
            out.task_title = Some(format!(
                "CI could not run on {}",
                counted_pulls(pulls.len() - merge_requests, merge_requests)
            ));
            Some(out)
        })
        .collect()
}

/// Delegations past a cap: the agents may not go on handing the work to each other without the user.
fn delegations(ctx: &Context) -> Vec<Item> {
    ctx.data
        .delegations
        .iter()
        .filter(|d| d.status == crate::delegations::Status::NeedsYou)
        .filter_map(|d| {
            let project = ctx.data.projects.iter().find(|p| p.id == d.project_id)?;
            let task = d
                .task_id
                .as_deref()
                .and_then(|id| project.tasks.iter().find(|t| t.id == id && !t.archived));
            let at = d.paused_at.unwrap_or(d.created_at);
            let mut out = item(
                Kind::Delegation,
                format!("delegation:{}:{at}", d.id),
                project,
                task,
                at,
                d.reason
                    .clone()
                    .unwrap_or_else(|| format!("“{}” waits for you", d.title)),
            );
            let mut child = who(ctx.data, project, d.member_id.as_deref(), Some(d.agent));
            if let Some(w) = child.as_mut() {
                w.name = format!("{} (via {})", w.name, d.lead_name);
            }
            out.who = child;
            out.folder.clone_from(&d.path);
            out.delegation_id = Some(d.id.clone());
            if task.is_none() {
                out.task_title = Some(d.title.clone());
            }
            Some(out)
        })
        .collect()
}

/// The asks agents put to the user, while they are open: answered, skipped or withdrawn, they leave.
fn asks(ctx: &Context) -> Vec<Item> {
    ctx.data
        .asks
        .iter()
        .filter(|a| a.status == AskStatus::Open)
        .filter_map(|a| {
            let project = ctx.data.projects.iter().find(|p| p.id == a.project_id)?;
            let session = crate::session_groups::places(project)
                .into_iter()
                .filter(|s| inside_of(&a.folder, &s.path))
                .max_by_key(|s| s.path.len());
            let session = session.as_ref();
            let member = a.member_id.as_deref();
            // The task the agent named wins over its session's.
            let task =
                task_of(project, None, a.task_id.as_deref(), None).or_else(|| task_of(project, session, None, member));
            let mut out = item(
                Kind::Ask,
                format!("ask:{}", a.id),
                project,
                task,
                a.at,
                crate::asks::model::summary(a),
            );
            out.who = who(ctx.data, project, member, a.agent);
            out.folder = Some(a.folder.clone());
            out.ask = Some(Box::new(a.clone()));
            Some(out)
        })
        .collect()
}

// ---- Commands ------------------------------------------------------------------------------------------------------

pub(crate) fn read(store: &Store, events: &Events) -> Inbox {
    let list = events.list();
    let now = crate::projects::now();
    store.read(|data| {
        let ctx = Context {
            data,
            events: &list,
            now,
        };
        arrange(derive(&ctx), &data.inbox, now)
    })
}

/// Changes what the user did about the items, then tells every view.
fn change(app: &AppHandle, store: &Store, events: &Events, f: impl FnOnce(&mut InboxState)) -> Result<Inbox> {
    let list = events.list();
    let now = crate::projects::now();
    store.write(|data| {
        let live: HashSet<String> = derive(&Context {
            data,
            events: &list,
            now,
        })
        .into_iter()
        .map(|i| i.id)
        .collect();
        f(&mut data.inbox);
        prune(&mut data.inbox, &live, now);
        Ok(())
    })?;
    let _ = app.emit("inbox-changed", ());
    Ok(read(store, events))
}

/// What waits on the user now, and what is snoozed.
#[tauri::command]
pub fn inbox(store: State<'_, Store>, events: State<'_, Events>) -> Inbox {
    read(&store, &events)
}

/// Puts an item aside until `until` (milliseconds): it comes back then.
#[tauri::command]
pub fn inbox_snooze(
    app: AppHandle,
    store: State<'_, Store>,
    events: State<'_, Events>,
    id: String,
    until: u64,
) -> Result<Inbox> {
    change(&app, &store, &events, |state| snooze(state, &id, until))
}

/// Brings a snoozed item back now.
#[tauri::command]
pub fn inbox_wake(app: AppHandle, store: State<'_, Store>, events: State<'_, Events>, id: String) -> Result<Inbox> {
    change(&app, &store, &events, |state| state.snoozed.retain(|s| s.id != id))
}

/// Whether the item `id` may be dismissed: an ask may not, an agent waits on it (Skip tells it).
fn may_dismiss(id: &str) -> Result<()> {
    if id.starts_with("ask:") {
        return Err("An agent waits on this ask: skip it instead.".into());
    }
    Ok(())
}

/// Done with an item: it leaves the inbox for good.
#[tauri::command]
pub fn inbox_dismiss(app: AppHandle, store: State<'_, Store>, events: State<'_, Events>, id: String) -> Result<Inbox> {
    may_dismiss(&id)?;
    change(&app, &store, &events, |state| dismiss(state, &id))
}

/// The count on the Dock icon (none at 0), and a macOS notification when a title is given.
#[tauri::command]
pub fn inbox_alert(app: AppHandle, count: u32, title: Option<String>, body: Option<String>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_count((count > 0).then_some(i64::from(count)));
    }
    if let Some(title) = title {
        use tauri_plugin_notification::NotificationExt;
        let mut builder = app.notification().builder().title(title);
        if let Some(body) = body {
            builder = builder.body(body);
        }
        if let Err(e) = builder.show() {
            eprintln!("inbox: could not show a notification: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_merge_request_for_gitlab_links() {
        assert_eq!(
            pull_noun(Some("https://gitlab.com/acme/api/-/merge_requests/4")),
            "merge request"
        );
        assert_eq!(pull_noun(Some("https://github.com/acme/api/pull/4")), "pull request");
        assert_eq!(pull_noun(None), "pull request");
        assert_eq!(
            pull_number("https://gitlab.com/acme/api/-/merge_requests/4").as_deref(),
            Some("merge request !4")
        );
    }

    const NOW: u64 = 1_800_000_000_000;

    fn data() -> Data {
        serde_json::from_value(serde_json::json!({
            "settings": { "github": { "login": "jules", "name": "Jules", "avatarUrl": "" } },
            "workforce": {
                "bots": [{ "id": "b-dev", "slug": "developer", "name": "Developer", "createdAt": 1, "runtimes": ["claude"] }],
                "messages": [
                    { "id": "m1", "projectId": "p", "at": NOW - HOUR, "from": "mem-dev", "to": "lead",
                      "kind": "blocker", "taskId": "t1", "body": "Needs the refunds:write role\nin Stripe." },
                    { "id": "m2", "projectId": "p", "at": NOW - 2 * HOUR, "from": "mem-dev", "to": "team",
                      "kind": "message", "body": "FYI" },
                    { "id": "m3", "projectId": "p", "at": NOW - 3 * HOUR, "from": "mem-dev", "to": "you",
                      "kind": "message", "body": "Which tax rates for Norway?" },
                    { "id": "m4", "projectId": "p", "at": NOW - 30 * DAY, "from": "mem-dev", "to": "you",
                      "kind": "message", "body": "Old" },
                    { "id": "m5", "projectId": "p", "at": NOW - HOUR, "from": "you", "to": "team",
                      "kind": "blocker", "body": "Mine" }
                ]
            },
            "projects": [{
                "id": "p", "name": "Store", "key": "STO", "createdAt": 1, "path": "/dev/store",
                "sessions": [
                    { "id": "s1", "name": "refunds", "path": "/s/refunds", "branch": "refunds", "base": "main",
                      "createdAt": 1, "taskId": "t1", "memberId": "mem-dev" },
                    { "id": "s2", "name": "tax", "path": "/s/tax", "branch": "tax", "base": "main", "createdAt": 1 }
                ],
                "team": { "members": [{ "id": "mem-dev", "botId": "b-dev", "createdAt": 1 }] },
                "tasks": [
                    { "id": "t1", "number": 1, "title": "Partial refunds", "status": "inProgress", "createdAt": 1,
                      "assignees": ["mem-dev"],
                      "comments": [
                        { "id": "c1", "author": "agent", "body": "@jules can you grant the role?", "createdAt": NOW - HOUR },
                        { "id": "c2", "author": "agent", "body": "mail me at x@julesy.dev", "createdAt": NOW - HOUR },
                        { "id": "c3", "author": "you", "body": "@you note to self", "createdAt": NOW - HOUR }
                      ] },
                    { "id": "t2", "number": 2, "title": "Apple Pay", "status": "inReview", "createdAt": 1,
                      "pullRequest": "https://github.com/halden/store/pull/42",
                      "activity": [{ "at": NOW - 5 * HOUR, "actor": "agent/claude", "action": "status",
                                     "from": "inProgress", "to": "inReview" }] },
                    { "id": "t3", "number": 3, "title": "Tax per country", "status": "inProgress", "createdAt": 1,
                      "pullRequest": "https://github.com/halden/store/pull/43",
                      "activity": [{ "at": NOW - 6 * HOUR, "actor": "agent/codex", "action": "pullRequest",
                                     "to": "https://github.com/halden/store/pull/43" }] },
                    { "id": "t4", "number": 4, "title": "Done one", "status": "done", "createdAt": 1 }
                ]
            }]
        }))
        .unwrap()
    }

    fn event(id: u64, ago: u64, cwd: &str, kind: &str, detail: Option<&str>) -> AgentEvent {
        AgentEvent {
            id,
            at: NOW - ago,
            project_id: None,
            member_id: None,
            cwd: Some(cwd.into()),
            runtime: Some(AgentKind::Codex),
            kind: kind.into(),
            detail: detail.map(Into::into),
            task_id: None,
            to: None,
            account: None,
            terminal: None,
        }
    }

    fn derived(data: &Data, events: &[AgentEvent]) -> Vec<Item> {
        derive(&Context { data, events, now: NOW })
    }

    #[test]
    fn an_agent_asking_waits_until_it_moves_on() {
        let data = data();
        let mut events = vec![
            event(1, 10 * 60_000, "/s/tax", "started", None),
            event(
                2,
                9 * 60_000,
                "/s/tax",
                "waiting",
                Some("Codex asks to run pnpm db:migrate"),
            ),
            // Claude Code's idle reminder asks nothing.
            event(
                3,
                8 * 60_000,
                "/dev/store",
                "waiting",
                Some("Claude is waiting for your input"),
            ),
        ];
        let items = derived(&data, &events);
        let asks: Vec<&Item> = items.iter().filter(|i| i.kind == Kind::Question).collect();
        assert_eq!(asks.len(), 1);
        assert_eq!(asks[0].summary, "Codex asks to run pnpm db:migrate");
        assert_eq!(asks[0].project_id, "p");
        assert_eq!(asks[0].folder.as_deref(), Some("/s/tax"));
        assert_eq!(asks[0].who.as_ref().unwrap().name, "Codex");
        events.push(event(4, 60_000, "/s/tax", "editing", Some("src/tax.ts")));
        assert!(derived(&data, &events).iter().all(|i| i.kind != Kind::Question));
    }

    #[test]
    fn an_agent_ending_on_a_task_in_progress_stopped() {
        let data = data();
        let mut ended = event(2, 60_000, "/s/refunds", "ended", Some("exit code 1"));
        ended.member_id = Some("mem-dev".into());
        let events = vec![event(1, 20 * 60_000, "/s/refunds", "started", None), ended];
        let items = derived(&data, &events);
        let stop = items.iter().find(|i| i.kind == Kind::Stopped).expect("a stop");
        assert_eq!(stop.task_key.as_deref(), Some("STO-1"));
        assert_eq!(stop.summary, "Failed before finishing (exit code 1)");
        let who = stop.who.as_ref().unwrap();
        assert_eq!((who.name.as_str(), who.bot_id.as_deref()), ("Developer", Some("b-dev")));
        // A session with no task in progress ends quietly.
        let quiet = vec![event(1, 60_000, "/s/tax", "ended", Some("exit code 0"))];
        assert!(derived(&data, &quiet).iter().all(|i| i.kind != Kind::Stopped));
    }

    #[test]
    fn a_usage_limit_waits_until_the_agent_is_prompted_again() {
        let data = data();
        let mut hit = event(
            2,
            5 * 60_000,
            "/s/refunds",
            crate::limits::EVENT_KIND,
            Some("You've hit your limit · resets 3pm"),
        );
        hit.runtime = Some(AgentKind::Claude);
        hit.account = Some("claude-default".into());
        let mut events = vec![
            event(1, 20 * 60_000, "/s/refunds", "started", None),
            hit,
            // Claude Code ends its turn after the message: still limited.
            event(3, 4 * 60_000, "/s/refunds", "idle", None),
        ];
        let items = derived(&data, &events);
        let limit = items.iter().find(|i| i.kind == Kind::LimitHit).expect("a limit");
        assert_eq!(limit.task_key.as_deref(), Some("STO-1"));
        assert_eq!(limit.summary, "You've hit your limit · resets 3pm");
        assert_eq!(limit.account.as_deref(), Some("claude-default"));
        assert_eq!(limit.folder.as_deref(), Some("/s/refunds"));
        events.push(event(4, 60_000, "/s/refunds", "prompt", Some("go on")));
        assert!(derived(&data, &events).iter().all(|i| i.kind != Kind::LimitHit));
    }

    #[test]
    fn reviews_messages_and_mentions() {
        let data = data();
        let items = derived(&data, &[]);
        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        let review = items.iter().find(|i| i.id.starts_with("review:t2:")).unwrap();
        assert_eq!(review.summary, "Pull request #42 is ready for review");
        assert_eq!(review.who.as_ref().unwrap().runtime, Some(AgentKind::Claude));
        let opened = items.iter().find(|i| i.id.starts_with("pr:t3:")).unwrap();
        assert_eq!(
            (opened.kind, opened.summary.as_str()),
            (Kind::Review, "Opened pull request #43")
        );
        let blocker = items.iter().find(|i| i.id == "message:m1").unwrap();
        assert_eq!(blocker.kind, Kind::Blocker);
        assert_eq!(blocker.summary, "Needs the refunds:write role");
        assert_eq!(items.iter().find(|i| i.id == "message:m3").unwrap().kind, Kind::Mention);
        // Messages to the team, too old, or from the user are not for the inbox.
        for gone in ["message:m2", "message:m4", "message:m5", "mention:c2", "mention:c3"] {
            assert!(!ids.contains(&gone), "{gone} should not be an item");
        }
        assert!(ids.contains(&"mention:c1"));
        // Newest first.
        assert!(items.windows(2).all(|w| w[0].at >= w[1].at));
    }

    #[test]
    fn snoozed_items_come_back_and_dismissed_ones_do_not() {
        let data = data();
        let items = derived(&data, &[]);
        let mut state = InboxState::default();
        snooze(&mut state, "message:m1", NOW + HOUR);
        dismiss(&mut state, "message:m3");
        let inbox = arrange(items.clone(), &state, NOW);
        assert!(inbox.items.iter().all(|i| i.id != "message:m1" && i.id != "message:m3"));
        assert_eq!(inbox.snoozed.len(), 1);
        assert_eq!(inbox.snoozed[0].snoozed_until, Some(NOW + HOUR));
        // Its time has come.
        let later = arrange(items.clone(), &state, NOW + HOUR + 1);
        assert!(later.items.iter().any(|i| i.id == "message:m1"));
        assert!(later.snoozed.is_empty());
        // Snoozing again moves it; dismissing takes the snooze away.
        snooze(&mut state, "message:m1", NOW + 2 * HOUR);
        assert_eq!(state.snoozed.len(), 1);
        dismiss(&mut state, "message:m1");
        assert!(state.snoozed.is_empty());
        // What no source gives anymore is forgotten.
        let live: HashSet<String> = ["message:m3".to_owned()].into();
        prune(&mut state, &live, NOW);
        assert_eq!(state.dismissed, ["message:m3"]);
    }

    #[test]
    fn mentions_need_the_whole_handle() {
        assert!(names_user("Thanks @you!", None));
        assert!(names_user("@Jules: done", Some("jules")));
        assert!(!names_user("@julesy", Some("jules")));
        assert!(!names_user("me@jules.dev", Some("jules")));
        assert!(!names_user("@you-know-who", None));
    }

    #[test]
    fn failing_checks_wait_until_they_change() {
        let mut data = data();
        data.ci = serde_json::from_value(serde_json::json!({ "pulls": [
            { "url": "https://github.com/halden/store/pull/43", "projectId": "p", "taskId": "t3", "number": 43,
              "title": "Tax per country", "branch": "tax", "headSha": "a1b2", "state": "failing",
              "failedAt": NOW - HOUR, "changedAt": NOW - HOUR,
              "checks": [
                { "name": "test", "workflow": "CI", "state": "failing" },
                { "name": "lint", "workflow": "CI", "state": "passing" }
              ] },
            { "url": "https://github.com/halden/store/pull/42", "projectId": "p", "number": 42, "branch": "x",
              "headSha": "c3", "state": "passing", "changedAt": NOW }
        ] }))
        .unwrap();
        let items = derived(&data, &[]);
        let red: Vec<&Item> = items.iter().filter(|i| i.kind == Kind::CiFailed).collect();
        assert_eq!(red.len(), 1);
        assert_eq!(red[0].id, "ci:https://github.com/halden/store/pull/43:a1b2");
        assert_eq!(red[0].summary, "CI failed on #43: test");
        assert_eq!(red[0].task_key.as_deref(), Some("STO-3"));
        assert_eq!(red[0].folder.as_deref(), Some("/s/tax"), "the session on its branch");
        assert_eq!(red[0].url.as_deref(), Some("https://github.com/halden/store/pull/43"));
        // Green again, or merged: gone.
        data.ci.pulls[0].state = crate::ci::CheckState::Passing;
        assert!(derived(&data, &[]).iter().all(|i| i.kind != Kind::CiFailed));
    }

    #[test]
    fn ci_that_could_not_run_is_one_item_apart() {
        let mut data = data();
        let pull = |n: u64, sha: &str, message: &str, at: u64| {
            serde_json::json!({
                "url": format!("https://github.com/halden/store/pull/{n}"), "projectId": "p", "number": n,
                "branch": format!("b{n}"), "headSha": sha, "state": "failing", "failedAt": at, "changedAt": at,
                "checks": [{ "name": "test", "workflow": "CI", "state": "failing",
                             "diagnosis": { "infra": crate::ci::infra_of(message), "message": message } }]
            })
        };
        let billing = "The job was not started because your account is locked due to a billing issue.";
        data.ci = serde_json::from_value(serde_json::json!({ "pulls": [
            pull(41, "a", billing, NOW - 2 * HOUR),
            pull(43, "b", billing, NOW - HOUR),
            pull(44, "c", "Process completed with exit code 1.", NOW - HOUR),
        ] }))
        .unwrap();
        let items = derived(&data, &[]);
        let red: Vec<&Item> = items.iter().filter(|i| i.kind == Kind::CiFailed).collect();
        assert_eq!(red.len(), 1, "only the code's failure goes to an agent");
        assert!(red[0].id.contains("/pull/44"));
        let infra: Vec<&Item> = items.iter().filter(|i| i.kind == Kind::CiInfra).collect();
        assert_eq!(infra.len(), 1, "grouped into one item");
        let item = infra[0];
        assert_eq!(item.id, format!("ci-infra:p:billing:{}", NOW - 2 * HOUR));
        assert_eq!(item.at, NOW - HOUR);
        assert_eq!(
            item.summary,
            format!("Billing or spending limit on #41, #43: {billing}")
        );
        assert_eq!(item.task_title.as_deref(), Some("CI could not run on 2 pull requests"));
        assert_eq!(item.folder, None, "no session to send a fix to");
        // The same outage on one more pull request stays the same item.
        data.ci
            .pulls
            .push(serde_json::from_value(pull(45, "d", billing, NOW)).unwrap());
        let again = derived(&data, &[]);
        assert!(again.iter().any(|i| i.id == item.id));
    }

    #[test]
    fn ci_that_could_not_run_says_the_forge_s_words() {
        let mut data = data();
        let pull = |url: &str, n: u64, at: u64| {
            serde_json::json!({
                "url": url, "projectId": "p", "number": n, "branch": format!("b{n}"), "headSha": "a",
                "state": "failing", "failedAt": at, "changedAt": at,
                "checks": [{ "name": "test", "workflow": "CI", "state": "failing",
                             "diagnosis": { "infra": "runner", "message": null } }]
            })
        };
        let mr = |n: u64| format!("https://gitlab.halden.dev/halden/store/-/merge_requests/{n}");
        data.ci = serde_json::from_value(serde_json::json!({ "pulls": [
            pull(&mr(7), 7, NOW - HOUR),
            pull(&mr(9), 9, NOW),
        ] }))
        .unwrap();
        let title = |data: &Data| {
            let items = derived(data, &[]);
            let item = items.iter().find(|i| i.kind == Kind::CiInfra).unwrap();
            (item.task_title.clone().unwrap(), item.summary.clone())
        };
        assert_eq!(
            title(&data),
            (
                "CI could not run on 2 merge requests".to_owned(),
                "No runner on !7, !9".to_owned()
            )
        );
        data.ci.pulls.truncate(1);
        assert_eq!(title(&data).0, "CI could not run on 1 merge request");
        data.ci
            .pulls
            .push(serde_json::from_value(pull("https://github.com/halden/store/pull/12", 12, NOW)).unwrap());
        assert_eq!(
            title(&data),
            (
                "CI could not run on 1 pull request and 1 merge request".to_owned(),
                "No runner on !7, #12".to_owned()
            )
        );
    }

    /// An open questionnaire of three questions, from Codex in p1's session folder.
    fn data_with_an_ask() -> Data {
        let questions: Vec<serde_json::Value> = (1..=3)
            .map(|n| {
                serde_json::json!({ "id": format!("q{n}"), "text": format!("Question {n}?"),
                    "options": [{ "label": "Yes" }, { "label": "No" }] })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "projects": [{
                "id": "p1", "name": "Halden", "key": "HAL", "createdAt": 1, "path": "/dev/halden",
                "sessions": [{ "id": "s1", "name": "x", "path": "/s/p1/x", "branch": "x", "base": "main",
                               "createdAt": 1, "taskId": "t1" }],
                "tasks": [
                    { "id": "t1", "number": 1, "title": "Refunds", "status": "inProgress", "createdAt": 1 },
                    { "id": "t2", "number": 2, "title": "Tax", "status": "inProgress", "createdAt": 1 }
                ]
            }],
            "asks": [{
                "id": "ask-1", "projectId": "p1", "folder": "/s/p1/x", "branch": "x", "agent": "codex",
                "at": NOW - HOUR, "title": "Refund rules",
                "body": { "kind": "questionnaire", "questions": questions },
                "status": "open"
            }]
        }))
        .unwrap()
    }

    #[test]
    fn an_open_ask_is_an_item_until_it_is_answered() {
        let mut data = data_with_an_ask();
        let items = derived(&data, &[]);
        let asks: Vec<&Item> = items.iter().filter(|i| i.kind == Kind::Ask).collect();
        assert_eq!(asks.len(), 1);
        let item = asks[0];
        assert_eq!(item.id, "ask:ask-1");
        assert_eq!(item.project_id, "p1");
        assert_eq!(item.at, NOW - HOUR);
        assert_eq!(item.summary, "3 questions");
        assert_eq!(item.folder.as_deref(), Some("/s/p1/x"));
        let who = item.who.as_ref().unwrap();
        assert_eq!((who.name.as_str(), who.runtime), ("Codex", Some(AgentKind::Codex)));
        assert_eq!(item.task_key.as_deref(), Some("HAL-1"), "its session's task");
        assert_eq!(item.ask.as_deref(), Some(&data.asks[0]));
        let json = serde_json::to_value(item).unwrap();
        assert_eq!(json["kind"], "ask");
        assert_eq!(json["ask"]["id"], "ask-1");
        // Other kinds carry no ask.
        let mut other = item.clone();
        other.ask = None;
        assert!(serde_json::to_value(&other).unwrap().get("ask").is_none());
        // The task the agent named wins over its session's.
        data.asks[0].task_id = Some("t2".into());
        let named = derived(&data, &[]);
        assert_eq!(
            named.iter().find(|i| i.kind == Kind::Ask).unwrap().task_key.as_deref(),
            Some("HAL-2")
        );
        // Answered: gone.
        let reply = crate::asks::model::Reply::Questionnaire {
            answers: vec![crate::asks::model::QuestionAnswer {
                question: "q1".into(),
                choices: vec!["Yes".into()],
                other: None,
            }],
            note: None,
        };
        crate::asks::model::settle(&mut data.asks[0], reply, None, std::path::Path::new("/"), NOW).unwrap();
        assert!(derived(&data, &[]).iter().all(|i| i.kind != Kind::Ask));
        // An ask of a project that is gone shows nothing.
        let mut orphan = data_with_an_ask();
        orphan.projects.clear();
        assert!(derived(&orphan, &[]).is_empty());
    }

    #[test]
    fn a_members_ask_shows_its_manager_line() {
        let mut data = data();
        data.projects[0].team.chart = serde_json::from_value(serde_json::json!({
            "links": [
                { "report": "mem-dev", "manager": "orchestrator" },
                { "report": "orchestrator", "manager": "you" }
            ]
        }))
        .unwrap();
        data.asks = vec![
            serde_json::from_value(serde_json::json!({
                "id": "ask-1", "projectId": "p", "folder": "/s/refunds", "memberId": "mem-dev",
                "at": NOW - HOUR, "title": "Refund rules",
                "body": { "kind": "questionnaire", "questions": [
                    { "id": "q1", "text": "Partial?", "options": [{ "label": "Yes" }, { "label": "No" }] }
                ] },
                "status": "open"
            }))
            .unwrap(),
        ];
        let items = derived(&data, &[]);
        let who = items
            .iter()
            .find(|i| i.kind == Kind::Ask)
            .and_then(|i| i.who.as_ref())
            .unwrap();
        assert_eq!(who.name, "Developer");
        assert_eq!(who.managers, vec!["Orchestrator", "You"]);
    }

    #[test]
    fn dismissing_an_ask_is_refused() {
        assert_eq!(
            may_dismiss("ask:ask-1"),
            Err("An agent waits on this ask: skip it instead.".into())
        );
        assert_eq!(may_dismiss("message:m1"), Ok(()));
        assert_eq!(may_dismiss("question:1:2"), Ok(()));
        // Snoozing an ask is fine: it comes back.
        let data = data_with_an_ask();
        let mut state = InboxState::default();
        snooze(&mut state, "ask:ask-1", NOW + HOUR);
        let inbox = arrange(derived(&data, &[]), &state, NOW);
        assert_eq!(inbox.snoozed.len(), 1);
        assert_eq!(inbox.snoozed[0].id, "ask:ask-1");
    }

    #[test]
    fn old_files_load_without_an_inbox() {
        let data: Data = serde_json::from_str("{}").unwrap();
        assert_eq!(data.inbox, InboxState::default());
    }
}
