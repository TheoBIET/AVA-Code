//! Automations: a trigger and an action, the action a headless run (runs.rs) whose prompt is a template. Triggers are
//! a schedule (daily at a time, weekly on some days, every few hours; local time, caught up once when the Mac slept
//! through it) or something on a board (a task enters a column, gets a pull request, is created, with a tag or not),
//! or the checks of a pull request failing (ci.rs tells; the run works on the pull request's branch).
//!
//! One thread carries them: it sleeps until the next schedule is due or the data change (`Store::wait_change`), then
//! compares each board with what it saw last to find the events, and starts what is due. No polling.
//!
//! An automation may have a precheck (prechecks.rs): a cheap look, before any agent starts, at whether there is anything
//! to do. Nothing to do: the run is recorded as skipped, with why. Templates to start from are in
//! automation_templates.rs.
//!
//! Stored in `Data::automations` (not in the project, which a shared board sends to the team: automations run on this
//! Mac). The memory's nightly consolidation is the first built-in one, made once a vault is set.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{Datelike, Local, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::logging::LogErr;
use crate::prechecks::{self, Decision, Precheck};
use crate::projects::now;
use crate::runs::{self, Access, NewRun, Place, RunSpec};
use crate::store::{Data, Store};
use crate::tasks::{Status, Task};

type Result<T> = std::result::Result<T, String>;

/// The event the page follows when automations change.
pub const EVENT: &str = "automations-changed";
/// The built-in automation that consolidates the memory.
pub const CONSOLIDATION: &str = "consolidation";
/// The longest the scheduler sleeps: a Mac waking from sleep catches up within this.
const LONGEST_SLEEP: Duration = Duration::from_secs(5 * 60);
/// How often the scheduler looks again for a vault to make the consolidation for.
const BUILTINS_EVERY: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Trigger {
    /// Every day at `at` (`HH:MM`, local time).
    Daily { at: String },
    /// On `days` (0 Monday … 6 Sunday) at `at`.
    Weekly { at: String, days: Vec<u8> },
    /// Every `hours` hours from its last run.
    Every { hours: u32 },
    /// A task enters this column (a new task in it counts).
    TaskEnters { status: Status },
    /// A task gets a pull request link.
    PullRequest,
    /// A task is created, with this tag when one is given.
    TaskCreated {
        #[serde(default)]
        tag: Option<String>,
    },
    /// The checks of a pull request fail: a task's, or a session's branch's (ci.rs). At most
    /// `ci::MAX_FIXES_PER_HEAD` runs per commit, and `ci::MAX_FIXES_IN_A_ROW` until the checks pass.
    CiFailed,
    /// Only when started by hand.
    Manual,
}

impl Trigger {
    fn scheduled(&self) -> bool {
        matches!(self, Self::Daily { .. } | Self::Weekly { .. } | Self::Every { .. })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    pub name: String,
    /// `None`: one of Home's.
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub trigger: Trigger,
    pub action: RunSpec,
    pub created_at: u64,
    /// When its schedule last started it, in milliseconds.
    #[serde(default)]
    pub last_fired: Option<u64>,
    /// Set on a built-in one (`consolidation`).
    #[serde(default)]
    pub builtin: Option<String>,
    /// What decides, before an agent starts, whether there is anything to do (prechecks.rs). Not for a run by hand.
    #[serde(default)]
    pub precheck: Precheck,
}

fn yes() -> bool {
    true
}

// ---------------------------------------------------------------------------------------------------------------
// Schedules, in the Mac's local time

fn hour_minute(at: &str) -> Option<(u32, u32)> {
    let (h, m) = at.trim().split_once(':')?;
    let (h, m) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

/// The first time strictly after `after` the schedule is due; `None` for a trigger that is no schedule, or one that
/// can never be due (no day, a bad time).
pub(crate) fn next_after(trigger: &Trigger, after: NaiveDateTime) -> Option<NaiveDateTime> {
    let at_on = |day: chrono::NaiveDate, at: &str| {
        let (h, m) = hour_minute(at)?;
        day.and_hms_opt(h, m, 0)
    };
    match trigger {
        Trigger::Daily { at } => {
            let today = at_on(after.date(), at)?;
            Some(if today > after {
                today
            } else {
                today + chrono::Duration::days(1)
            })
        }
        Trigger::Weekly { at, days } => (0..=7).find_map(|offset| {
            let day = after.date() + chrono::Duration::days(offset);
            let weekday = u8::try_from(day.weekday().num_days_from_monday()).ok()?;
            let time = at_on(day, at)?;
            (days.contains(&weekday) && time > after).then_some(time)
        }),
        Trigger::Every { hours } => (*hours > 0).then(|| after + chrono::Duration::hours(i64::from(*hours))),
        _ => None,
    }
}

/// When the automation is due next: the first time after it last started (or was made). In the past when the Mac was
/// asleep or AVA closed then: it starts once on waking, however many times it missed.
pub(crate) fn due(automation: &Automation) -> Option<NaiveDateTime> {
    if !automation.enabled {
        return None;
    }
    let anchor = local(automation.last_fired.unwrap_or(automation.created_at))?;
    next_after(&automation.trigger, anchor)
}

/// Milliseconds since 1970 as the Mac's local time.
fn local(ms: u64) -> Option<NaiveDateTime> {
    let ms = i64::try_from(ms).ok()?;
    Local.timestamp_millis_opt(ms).single().map(|t| t.naive_local())
}

/// Local time back to milliseconds since 1970 (the earlier one when the clock was put back).
fn millis(time: NaiveDateTime) -> Option<u64> {
    let local = Local.from_local_datetime(&time).earliest().or_else(|| {
        Local
            .from_local_datetime(&(time + chrono::Duration::hours(1)))
            .earliest()
    })?;
    u64::try_from(local.timestamp_millis()).ok()
}

// ---------------------------------------------------------------------------------------------------------------
// Board events

/// What the scheduler remembers of a task.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Seen {
    status: Status,
    pull_request: bool,
}

impl Seen {
    fn of(task: &Task) -> Self {
        Self {
            status: task.status.clone(),
            pull_request: task.pulls().iter().any(|p| !p.trim().is_empty()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BoardEvent {
    Created,
    Entered(Status),
    PullRequest,
    /// From ci.rs, not from a look at the boards.
    CiFailed,
}

/// What happened to a task between two looks; `before` is `None` for a task not there last time.
pub(crate) fn events_of(before: Option<&Seen>, now: &Seen) -> Vec<BoardEvent> {
    match before {
        None => {
            let mut events = vec![BoardEvent::Created, BoardEvent::Entered(now.status.clone())];
            if now.pull_request {
                events.push(BoardEvent::PullRequest);
            }
            events
        }
        Some(before) => {
            let mut events = Vec::new();
            if before.status != now.status {
                events.push(BoardEvent::Entered(now.status.clone()));
            }
            if now.pull_request && !before.pull_request {
                events.push(BoardEvent::PullRequest);
            }
            events
        }
    }
}

/// Whether the trigger answers the event on a task with these tags.
pub(crate) fn matches(trigger: &Trigger, event: BoardEvent, tags: &[String]) -> bool {
    match (trigger, event) {
        (Trigger::TaskEnters { status }, BoardEvent::Entered(entered)) => *status == entered,
        (Trigger::PullRequest, BoardEvent::PullRequest) | (Trigger::CiFailed, BoardEvent::CiFailed) => true,
        (Trigger::TaskCreated { tag }, BoardEvent::Created) => match tag.as_deref().map(str::trim) {
            None | Some("") => true,
            Some(tag) => tags.iter().any(|t| t.eq_ignore_ascii_case(tag)),
        },
        _ => false,
    }
}

/// Each project's tasks as last seen. A project seen for the first time is only remembered: what it holds is no news.
#[derive(Default)]
pub(crate) struct Boards(HashMap<String, HashMap<String, Seen>>);

impl Boards {
    /// The events since the last look, per project: `(project id, task id, event)`.
    pub(crate) fn look(&mut self, data: &Data) -> Vec<(String, String, BoardEvent)> {
        let mut out = Vec::new();
        let mut next = HashMap::new();
        for project in &data.projects {
            let before = self.0.get(&project.id);
            let mut tasks = HashMap::new();
            for task in project.tasks.iter().filter(|t| !t.archived) {
                let now = Seen::of(task);
                if let Some(before) = before {
                    for event in events_of(before.get(&task.id), &now) {
                        out.push((project.id.clone(), task.id.clone(), event));
                    }
                }
                tasks.insert(task.id.clone(), now);
            }
            next.insert(project.id.clone(), tasks);
        }
        self.0 = next;
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Prompts

/// Fills `{{name}}` placeholders (spaces inside the braces allowed); unknown ones stay as written.
pub(crate) fn render(template: &str, values: &[(&str, String)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        let Some(len) = rest[start + 2..].find("}}") else {
            break;
        };
        let name = rest[start + 2..start + 2 + len].trim();
        out.push_str(&rest[..start]);
        match values.iter().find(|(key, _)| *key == name) {
            Some((_, value)) => out.push_str(value),
            None => out.push_str(&rest[start..start + 2 + len + 2]),
        }
        rest = &rest[start + 2 + len + 2..];
    }
    out.push_str(rest);
    out
}

/// What `{{precheck}}` says when nothing was checked.
const NOT_PRECHECKED: &str = "nothing checked (started by hand, or no precheck).";

/// The values a prompt may use: the automation, the date, the vault, the project and the task when there is one.
fn values(
    automation: &Automation,
    data: &Data,
    task_id: Option<&str>,
    vault: Option<&std::path::Path>,
) -> Vec<(&'static str, String)> {
    let now = Local::now();
    let mut values = vec![
        ("automation.name", automation.name.clone()),
        ("date", now.format("%Y-%m-%d").to_string()),
        ("time", now.format("%H:%M").to_string()),
        ("vault", vault.map(|v| v.display().to_string()).unwrap_or_default()),
        ("precheck", NOT_PRECHECKED.to_owned()),
    ];
    let project = automation
        .project_id
        .as_deref()
        .and_then(|id| data.projects.iter().find(|p| p.id == id));
    if let Some(project) = project {
        values.push(("project.name", project.name.clone()));
        values.push(("project.path", project.path.clone().unwrap_or_default()));
        if let Some(task) = task_id.and_then(|id| project.tasks.iter().find(|t| t.id == id)) {
            values.push(("task.title", task.title.clone()));
            values.push(("task.key", crate::tasks::key_of(project, task)));
            values.push(("task.description", task.description.clone()));
            values.push(("task.status", crate::workflow::name(project, &task.status)));
            values.push(("task.pullRequest", task.pull_request.clone().unwrap_or_default()));
            values.push(("task.tags", task.tags.join(", ")));
        }
    }
    values
}

// ---------------------------------------------------------------------------------------------------------------
// Firing

/// Where a run started by a failing pull request works, and what its prompt may say of the failure.
#[derive(Default)]
pub(crate) struct Extra {
    pub values: Vec<(&'static str, String)>,
    pub folder: Option<std::path::PathBuf>,
    pub branch: Option<String>,
}

/// Starts the automation's run (`task_id` for a board event). The prompt is filled in now.
pub(crate) fn fire(app: &AppHandle, automation: &Automation, task_id: Option<&str>, extra: Extra) -> Result<runs::Run> {
    let store = app.state::<Store>();
    let vault = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|s| crate::memory::vault(&s.0));
    let (prompt, title) = store.read(|d| {
        // The first of a name wins: what the caller knows before the defaults.
        let mut values = extra.values;
        values.extend(self::values(automation, d, task_id, vault.as_deref()));
        let prompt = render(&automation.action.prompt, &values);
        let key = automation
            .project_id
            .as_deref()
            .and_then(|id| d.projects.iter().find(|p| p.id == id))
            .and_then(|p| {
                let task = p.tasks.iter().find(|t| Some(t.id.as_str()) == task_id)?;
                Some(crate::tasks::key_of(p, task))
            });
        let title = match key {
            Some(key) => format!("{} · {key}", automation.name),
            None => automation.name.clone(),
        };
        (prompt, title)
    });
    runs::start(
        app,
        NewRun {
            project_id: automation.project_id.clone(),
            automation_id: Some(automation.id.clone()),
            task_id: task_id.map(str::to_owned),
            title,
            spec: RunSpec {
                prompt,
                ..automation.action.clone()
            },
            folder: extra.folder,
            branch: extra.branch,
            member_id: None,
            delegation_id: None,
            review: false,
        },
    )
}

/// What a precheck of the automation knows from the data: the project's folder, when its last run that went through
/// started, and how many of the board's tasks were made or changed since.
pub(crate) fn precheck_inputs(
    data: &Data,
    automation: &Automation,
) -> (Option<std::path::PathBuf>, Option<u64>, usize) {
    let since = data
        .runs
        .iter()
        .rev()
        .find(|r| r.automation_id.as_deref() == Some(automation.id.as_str()) && r.status == runs::RunStatus::Done)
        .map(|r| r.created_at);
    let project = automation
        .project_id
        .as_deref()
        .and_then(|id| data.projects.iter().find(|p| p.id == id));
    let dir = project
        .and_then(|p| p.path.as_deref())
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_dir());
    let changes = match (project, since) {
        (Some(project), Some(since)) => project
            .tasks
            .iter()
            .filter(|t| t.created_at > since || t.activity.iter().any(|a| a.at > since))
            .count(),
        _ => 0,
    };
    (dir, since, changes)
}

/// Starts an automation its schedule or its board started: its precheck first, in a thread of its own (an `outdated`
/// may take a minute), then the run, or a skipped run when there is nothing to do.
fn fire_checked(app: &AppHandle, automation: Automation, task_id: Option<String>) {
    if automation.precheck == Precheck::None {
        fire(app, &automation, task_id.as_deref(), Extra::default())
            .log_err(format!("could not start the automation {}", automation.name));
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let (dir, since, board_changes) = app.state::<Store>().read(|d| precheck_inputs(d, &automation));
        let inputs = prechecks::Inputs {
            dir: dir.as_deref(),
            since,
            board_changes,
        };
        match prechecks::decide(&automation.precheck, &inputs, &prechecks::exec) {
            Some(Decision::Skip(reason)) => runs::skip(
                &app,
                runs::Skipped {
                    project_id: automation.project_id.clone(),
                    automation_id: automation.id.clone(),
                    task_id,
                    title: automation.name.clone(),
                    agent: automation.action.agent,
                    reason,
                },
            ),
            found => {
                let values = match found {
                    Some(Decision::Work(found)) => vec![("precheck", found)],
                    _ => Vec::new(),
                };
                let extra = Extra {
                    values,
                    ..Extra::default()
                };
                fire(&app, &automation, task_id.as_deref(), extra)
                    .log_err(format!("could not start the automation {}", automation.name));
            }
        }
    });
}

/// The project's automations a failing pull request starts (its task's tags for a tagged trigger), unless a run of
/// one is still unfinished on that task or that branch.
pub(crate) fn for_ci_failure(data: &Data, project_id: &str, task_id: Option<&str>, branch: &str) -> Vec<Automation> {
    let tags = task_id
        .and_then(|id| {
            data.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.tasks.iter().find(|t| t.id == id))
        })
        .map(|t| t.tags.clone())
        .unwrap_or_default();
    data.automations
        .iter()
        .filter(|a| a.enabled && a.project_id.as_deref() == Some(project_id))
        .filter(|a| matches(&a.trigger, BoardEvent::CiFailed, &tags))
        .filter(|a| {
            !data.runs.iter().any(|r| {
                r.automation_id.as_deref() == Some(a.id.as_str())
                    && !r.status.finished()
                    && (task_id.is_some_and(|t| r.task_id.as_deref() == Some(t)) || r.branch.as_deref() == Some(branch))
            })
        })
        .cloned()
        .collect()
}

/// The scheduled automations due now, each claimed in the file first (`last_fired`) so a second AVA on the same data
/// does not start it too.
fn fire_due(app: &AppHandle, store: &Store) {
    let now_ms = now();
    let Some(now) = local(now_ms) else { return };
    let claimed = store
        .write(|d| {
            let mut claimed = Vec::new();
            for automation in d.automations.iter_mut().filter(|a| a.trigger.scheduled()) {
                if due(automation).is_some_and(|due| due <= now) {
                    automation.last_fired = Some(now_ms);
                    claimed.push(automation.clone());
                }
            }
            if claimed.is_empty() {
                return Err(String::new());
            }
            Ok(claimed)
        })
        .unwrap_or_default();
    if !claimed.is_empty() {
        let _ = app.emit(EVENT, ());
    }
    for automation in claimed {
        fire_checked(app, automation, None);
    }
}

/// The board events that start automations: not while a run of the same automation on the same task is unfinished.
fn fire_events(app: &AppHandle, store: &Store, events: &[(String, String, BoardEvent)]) {
    let starts: Vec<(Automation, String)> = store.read(|d| {
        let mut starts = Vec::new();
        for (project_id, task_id, event) in events {
            let Some(task) = d
                .projects
                .iter()
                .find(|p| &p.id == project_id)
                .and_then(|p| p.tasks.iter().find(|t| &t.id == task_id))
            else {
                continue;
            };
            for automation in d
                .automations
                .iter()
                .filter(|a| a.enabled && a.project_id.as_deref() == Some(project_id.as_str()))
            {
                let busy = d.runs.iter().any(|r| {
                    r.automation_id.as_deref() == Some(automation.id.as_str())
                        && r.task_id.as_deref() == Some(task_id.as_str())
                        && !r.status.finished()
                });
                let queued = starts
                    .iter()
                    .any(|(a, t): &(Automation, String)| a.id == automation.id && t == task_id);
                if !busy && !queued && matches(&automation.trigger, event.clone(), &task.tags) {
                    starts.push((automation.clone(), task_id.clone()));
                }
            }
        }
        starts
    });
    for (automation, task_id) in starts {
        fire_checked(app, automation, Some(task_id));
    }
}

/// Starts the scheduler thread.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let store = app.state::<Store>();
        let mut boards = Boards::default();
        store.read(|d| boards.look(d));
        let mut generation = store.generation();
        let mut builtins_at: Option<Instant> = None;
        loop {
            if builtins_at.is_none_or(|at| at.elapsed() >= BUILTINS_EVERY) {
                builtins_at = Some(Instant::now());
                ensure_builtins(&app, &store);
            }
            let events = store.read(|d| boards.look(d));
            if !events.is_empty() {
                fire_events(&app, &store, &events);
            }
            fire_due(&app, &store);
            let wait = store
                .read(|d| d.automations.iter().filter_map(due).min())
                .and_then(millis)
                .map_or(LONGEST_SLEEP, |at| Duration::from_millis(at.saturating_sub(now())))
                .clamp(Duration::from_secs(1), LONGEST_SLEEP);
            generation = store.wait_change(generation, wait);
        }
    });
}

// ---------------------------------------------------------------------------------------------------------------
// The memory's consolidation

/// The consolidation's prompt: the vault's own rules do the rest (`skills/vault-memory/SKILL.md`, section 6).
pub(crate) const CONSOLIDATION_PROMPT: &str = include_str!("../resources/consolidation-prompt.md");

/// The agent a built-in automation runs on: Claude Code when installed, else Codex.
fn default_agent() -> Option<AgentKind> {
    [AgentKind::Claude, AgentKind::Codex]
        .into_iter()
        .find(|kind| crate::agents::find_command(*kind).is_some())
}

/// The nightly consolidation, made once when a vault is set and an agent is installed: on, at 03:00, in the vault.
/// A user who deletes it does not get it back.
pub(crate) fn consolidation(agent: AgentKind, created_at: u64) -> Automation {
    Automation {
        id: uuid::Uuid::new_v4().to_string(),
        name: "Consolidate the memory".into(),
        project_id: None,
        enabled: true,
        trigger: Trigger::Daily { at: "03:00".into() },
        action: RunSpec {
            agent,
            account: None,
            model: None,
            effort: None,
            place: Place::Vault,
            access: Access::Edit,
            prompt: CONSOLIDATION_PROMPT.trim().to_owned(),
            timeout_minutes: Some(45),
            retries: 1,
            max_turns: None,
            max_budget_usd: None,
            fallback: false,
            resume_on_reset: false,
        },
        created_at,
        last_fired: None,
        builtin: Some(CONSOLIDATION.into()),
        precheck: Precheck::None,
    }
}

fn ensure_builtins(app: &AppHandle, store: &Store) {
    if store.read(|d| d.builtins_made.iter().any(|b| b == CONSOLIDATION)) {
        return;
    }
    let Some(settings) = app.try_state::<crate::user_settings::SettingsPath>() else {
        return;
    };
    if crate::memory::vault(&settings.0).is_none() {
        return;
    }
    let Some(agent) = default_agent() else { return };
    let made = store.write(|d| {
        if d.builtins_made.iter().any(|b| b == CONSOLIDATION) {
            return Ok(false);
        }
        d.builtins_made.push(CONSOLIDATION.into());
        if !d
            .automations
            .iter()
            .any(|a| a.builtin.as_deref() == Some(CONSOLIDATION))
        {
            d.automations.push(consolidation(agent, now()));
        }
        Ok(true)
    });
    if made.is_ok_and(|made| made) {
        let _ = app.emit(EVENT, ());
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

/// An automation as the page lists it: when it runs next, and how its last run went.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationView {
    #[serde(flatten)]
    pub automation: Automation,
    /// Milliseconds since 1970; `None` when off or not on a schedule.
    pub next_run: Option<u64>,
    pub last_run: Option<runs::Run>,
}

/// A project's automations, or every one (`None`, Home: its own first).
#[tauri::command]
pub fn list_automations(store: State<'_, Store>, project_id: Option<String>) -> Vec<AutomationView> {
    store.read(|d| {
        let mut list: Vec<AutomationView> = d
            .automations
            .iter()
            .filter(|a| project_id.is_none() || a.project_id == project_id)
            .map(|a| AutomationView {
                automation: a.clone(),
                next_run: due(a).and_then(millis).map(|at| at.max(now())),
                last_run: d
                    .runs
                    .iter()
                    .rev()
                    .find(|r| r.automation_id.as_ref() == Some(&a.id))
                    .cloned(),
            })
            .collect();
        list.sort_by_key(|v| v.automation.project_id.is_some());
        list
    })
}

/// What the page sends to make or change an automation.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationInput {
    /// `None` makes one.
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub trigger: Trigger,
    pub action: RunSpec,
    #[serde(default)]
    pub precheck: Precheck,
}

#[cfg(test)]
impl AutomationInput {
    /// What the page sends for a new automation made from a template, untouched.
    pub(crate) fn from_template(template: &crate::automation_templates::Template, project_id: &str) -> Self {
        Self {
            id: None,
            name: template.name.clone(),
            project_id: Some(project_id.to_owned()),
            enabled: true,
            trigger: template.trigger.clone(),
            action: RunSpec {
                agent: AgentKind::Claude,
                account: None,
                model: None,
                effort: template.effort.clone(),
                place: template.place,
                access: template.access,
                prompt: template.prompt.clone(),
                timeout_minutes: template.timeout_minutes,
                retries: template.retries,
                max_turns: None,
                max_budget_usd: None,
                fallback: false,
                resume_on_reset: false,
            },
            precheck: template.precheck.clone(),
        }
    }
}

pub(crate) fn check(input: &AutomationInput) -> Result<()> {
    if input.name.trim().is_empty() {
        return Err("Name the automation.".into());
    }
    if input.action.prompt.trim().is_empty() {
        return Err("Say what the agent should do.".into());
    }
    if !matches!(input.action.agent, AgentKind::Claude | AgentKind::Codex) {
        return Err("Automations run on Claude Code or Codex.".into());
    }
    match &input.trigger {
        Trigger::Daily { at } | Trigger::Weekly { at, .. } if hour_minute(at).is_none() => {
            return Err("Give a time as HH:MM.".into());
        }
        Trigger::Weekly { days, .. } if days.is_empty() || days.iter().any(|d| *d > 6) => {
            return Err("Pick at least one day.".into());
        }
        Trigger::Every { hours } if *hours == 0 || *hours > 24 * 7 => {
            return Err("Every 1 to 168 hours.".into());
        }
        Trigger::TaskEnters { .. } | Trigger::PullRequest | Trigger::TaskCreated { .. } | Trigger::CiFailed
            if input.project_id.is_none() =>
        {
            return Err("Board events belong to a project's automations.".into());
        }
        _ => {}
    }
    if input.project_id.is_none() && matches!(input.action.place, Place::Project | Place::Session) {
        return Err("Home's automations run in the vault or the home folder.".into());
    }
    match &input.precheck {
        Precheck::Command { command } if command.trim().is_empty() => {
            return Err("Give the command that checks, or always run.".into());
        }
        Precheck::None | Precheck::Command { .. } => {}
        _ if input.project_id.is_none() => {
            return Err("Home's automations check with a command of yours: the others need a project.".into());
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn save_automation(app: AppHandle, store: State<'_, Store>, automation: AutomationInput) -> Result<Automation> {
    check(&automation)?;
    let mut action = automation.action;
    action.retries = action.retries.min(runs::MAX_RETRIES);
    let saved = store.write(|d| {
        if let Some(id) = &automation.project_id
            && !d.projects.iter().any(|p| &p.id == id)
        {
            return Err(crate::projects::not_found());
        }
        match &automation.id {
            Some(id) => {
                let existing = d
                    .automations
                    .iter_mut()
                    .find(|a| &a.id == id)
                    .ok_or("This automation is gone.")?;
                // A new schedule counts from now: no catch-up for a time just moved into the past.
                if existing.trigger != automation.trigger || (!existing.enabled && automation.enabled) {
                    existing.last_fired = Some(now());
                }
                existing.name = automation.name.trim().to_owned();
                existing.enabled = automation.enabled;
                existing.trigger = automation.trigger;
                existing.action = action;
                existing.precheck = automation.precheck;
                Ok(existing.clone())
            }
            None => {
                let made = Automation {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: automation.name.trim().to_owned(),
                    project_id: automation.project_id,
                    enabled: automation.enabled,
                    trigger: automation.trigger,
                    action,
                    created_at: now(),
                    last_fired: None,
                    builtin: None,
                    precheck: automation.precheck,
                };
                d.automations.push(made.clone());
                Ok(made)
            }
        }
    })?;
    let _ = app.emit(EVENT, ());
    Ok(saved)
}

#[tauri::command]
pub fn set_automation_enabled(app: AppHandle, store: State<'_, Store>, id: String, enabled: bool) -> Result<()> {
    store.write(|d| {
        let automation = d
            .automations
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or("This automation is gone.")?;
        if enabled && !automation.enabled {
            // Turned back on: due from now, not for every time it was off.
            automation.last_fired = Some(now());
        }
        automation.enabled = enabled;
        Ok(())
    })?;
    let _ = app.emit(EVENT, ());
    Ok(())
}

#[tauri::command]
pub fn delete_automation(app: AppHandle, store: State<'_, Store>, id: String) -> Result<()> {
    store.write(|d| {
        d.automations.retain(|a| a.id != id);
        Ok(())
    })?;
    let _ = app.emit(EVENT, ());
    Ok(())
}

/// Starts the automation now, whatever its trigger and its precheck: on `task_id` when given.
#[tauri::command]
pub fn run_automation_now(
    app: AppHandle,
    store: State<'_, Store>,
    id: String,
    task_id: Option<String>,
) -> Result<runs::Run> {
    let automation = store
        .read(|d| d.automations.iter().find(|a| a.id == id).cloned())
        .ok_or("This automation is gone.")?;
    fire(&app, &automation, task_id.as_deref(), Extra::default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, mo, d)
            .and_then(|d| d.and_hms_opt(h, mi, 0))
            .expect("a valid time")
    }

    fn daily(time: &str) -> Trigger {
        Trigger::Daily { at: time.into() }
    }

    #[test]
    fn computes_the_next_time() {
        // 2026-12-12 is a Saturday.
        let now = at(2026, 12, 12, 10, 0);
        assert_eq!(next_after(&daily("03:00"), now), Some(at(2026, 12, 13, 3, 0)));
        assert_eq!(next_after(&daily("10:30"), now), Some(at(2026, 12, 12, 10, 30)));
        assert_eq!(
            next_after(&daily("10:00"), now),
            Some(at(2026, 12, 13, 10, 0)),
            "strictly after"
        );
        assert_eq!(next_after(&daily("25:00"), now), None);
        let weekdays = Trigger::Weekly {
            at: "09:00".into(),
            days: vec![0, 1, 2, 3, 4],
        };
        assert_eq!(next_after(&weekdays, now), Some(at(2026, 12, 14, 9, 0)), "Monday");
        let saturday = Trigger::Weekly {
            at: "09:00".into(),
            days: vec![5],
        };
        assert_eq!(next_after(&saturday, now), Some(at(2026, 12, 19, 9, 0)), "a week on");
        let never = Trigger::Weekly {
            at: "09:00".into(),
            days: vec![],
        };
        assert_eq!(next_after(&never, now), None);
        assert_eq!(
            next_after(&Trigger::Every { hours: 6 }, now),
            Some(at(2026, 12, 12, 16, 0))
        );
        assert_eq!(next_after(&Trigger::Every { hours: 0 }, now), None);
        assert_eq!(next_after(&Trigger::PullRequest, now), None);
    }

    fn automation(trigger: Trigger, created: NaiveDateTime, last: Option<NaiveDateTime>) -> Automation {
        Automation {
            id: "a".into(),
            name: "Nightly".into(),
            project_id: None,
            enabled: true,
            trigger,
            action: consolidation(AgentKind::Claude, 0).action,
            created_at: millis(created).expect("a local time"),
            last_fired: last.and_then(millis),
            builtin: None,
            precheck: Precheck::None,
        }
    }

    #[test]
    fn catches_up_once_after_sleeping_through() {
        // Made on Monday, last run Tuesday 03:00, the Mac asleep until Friday 08:00.
        let made = at(2026, 12, 7, 12, 0);
        let nightly = automation(daily("03:00"), made, Some(at(2026, 12, 8, 3, 0)));
        let friday = at(2026, 12, 11, 8, 0);
        let missed = due(&nightly).expect("due");
        assert!(missed <= friday, "due while it slept: {missed}");
        // Started once on waking: the next is tomorrow's, not the three it missed.
        let after = automation(daily("03:00"), made, Some(friday));
        assert_eq!(due(&after), Some(at(2026, 12, 12, 3, 0)));
        // Never run yet: counted from when it was made.
        let fresh = automation(daily("03:00"), made, None);
        assert_eq!(due(&fresh), Some(at(2026, 12, 8, 3, 0)));
        let off = Automation {
            enabled: false,
            ..fresh
        };
        assert_eq!(due(&off), None);
    }

    #[test]
    fn finds_board_events() {
        let todo = Seen {
            status: Status::TODO,
            pull_request: false,
        };
        let review = Seen {
            status: Status::IN_REVIEW,
            pull_request: true,
        };
        assert_eq!(
            events_of(Some(&todo), &review),
            vec![BoardEvent::Entered(Status::IN_REVIEW), BoardEvent::PullRequest]
        );
        assert_eq!(events_of(Some(&review), &review), vec![]);
        assert_eq!(
            events_of(None, &todo),
            vec![BoardEvent::Created, BoardEvent::Entered(Status::TODO)]
        );
        let enters = Trigger::TaskEnters {
            status: Status::IN_REVIEW,
        };
        assert!(matches(&enters, BoardEvent::Entered(Status::IN_REVIEW), &[]));
        assert!(!matches(&enters, BoardEvent::Entered(Status::DONE), &[]));
        assert!(matches(&Trigger::PullRequest, BoardEvent::PullRequest, &[]));
        let tagged = Trigger::TaskCreated {
            tag: Some("bug".into()),
        };
        assert!(matches(&tagged, BoardEvent::Created, &["Bug".into()]));
        assert!(!matches(&tagged, BoardEvent::Created, &["ui".into()]));
        assert!(matches(&Trigger::TaskCreated { tag: None }, BoardEvent::Created, &[]));
        assert!(!matches(&daily("03:00"), BoardEvent::Created, &[]));
        // CI failing is its own event: no board move answers it, and it answers no other trigger.
        assert!(matches(&Trigger::CiFailed, BoardEvent::CiFailed, &[]));
        assert!(!matches(&Trigger::CiFailed, BoardEvent::PullRequest, &[]));
        assert!(!matches(&Trigger::PullRequest, BoardEvent::CiFailed, &[]));
        assert!(!matches(&enters, BoardEvent::CiFailed, &[]));
    }

    #[test]
    fn ci_failures_start_the_projects_automations_once_at_a_time() {
        let mut data: Data = serde_json::from_value(serde_json::json!({
            "projects": [{ "id": "p", "name": "Store", "createdAt": 0,
                           "tasks": [{ "id": "t1", "title": "One", "createdAt": 0, "tags": ["payments"] }] }]
        }))
        .expect("data");
        let make = |id: &str, project: Option<&str>, trigger: Trigger| Automation {
            id: id.into(),
            project_id: project.map(str::to_owned),
            trigger,
            ..automation(daily("03:00"), at(2026, 12, 7, 12, 0), None)
        };
        data.automations = vec![
            make("fix", Some("p"), Trigger::CiFailed),
            make("review", Some("p"), Trigger::PullRequest),
            make("elsewhere", Some("q"), Trigger::CiFailed),
            Automation {
                enabled: false,
                ..make("off", Some("p"), Trigger::CiFailed)
            },
        ];
        let ids = |d: &Data, task: Option<&str>| -> Vec<String> {
            for_ci_failure(d, "p", task, "refunds")
                .into_iter()
                .map(|a| a.id)
                .collect()
        };
        assert_eq!(ids(&data, Some("t1")), ["fix"]);
        // Not again while its run on that branch is unfinished.
        data.runs.push(
            serde_json::from_value(serde_json::json!({
                "id": "r", "automationId": "fix", "title": "Fix", "agent": "claude", "createdAt": 0,
                "status": "running", "branch": "refunds"
            }))
            .expect("a run"),
        );
        assert!(ids(&data, None).is_empty());
        let json = serde_json::to_value(Trigger::CiFailed).expect("json");
        assert_eq!(json, serde_json::json!({"kind": "ciFailed"}));
    }

    #[test]
    fn a_board_seen_for_the_first_time_is_no_news() {
        let mut data = Data::default();
        let mut project: crate::store::Project = serde_json::from_value(serde_json::json!({
            "id": "p", "name": "Store", "createdAt": 0,
            "tasks": [{"id": "t1", "title": "One", "createdAt": 0, "status": "todo"}]
        }))
        .expect("a project");
        data.projects.push(project.clone());
        let mut boards = Boards::default();
        assert!(boards.look(&data).is_empty());
        project.tasks[0].status = Status::IN_REVIEW;
        project.tasks.push(
            serde_json::from_value(serde_json::json!({"id": "t2", "title": "Two", "createdAt": 0})).expect("a task"),
        );
        data.projects[0] = project;
        let events = boards.look(&data);
        assert!(events.contains(&("p".into(), "t1".into(), BoardEvent::Entered(Status::IN_REVIEW))));
        assert!(events.contains(&("p".into(), "t2".into(), BoardEvent::Created)));
        assert!(boards.look(&data).is_empty(), "seen now");
    }

    #[test]
    fn loads_automations_saved_before_prechecks() {
        let data: Data = serde_json::from_value(serde_json::json!({
            "automations": [{
                "id": "a", "name": "Nightly", "projectId": "p", "createdAt": 0,
                "trigger": {"kind": "daily", "at": "03:00"},
                "action": {"agent": "claude", "prompt": "Check."}
            }],
            "runs": [{"id": "r", "automationId": "a", "title": "Nightly", "agent": "claude", "createdAt": 5,
                      "status": "failed"}]
        }))
        .expect("old data");
        assert_eq!(data.automations[0].precheck, Precheck::None);
        let with: Automation = serde_json::from_value(serde_json::json!({
            "id": "b", "name": "Triage", "createdAt": 0, "trigger": {"kind": "manual"},
            "action": {"agent": "codex", "prompt": "Triage."},
            "precheck": {"kind": "command", "command": "test -s queue.txt"}
        }))
        .expect("an automation");
        assert_eq!(
            with.precheck,
            Precheck::Command {
                command: "test -s queue.txt".into()
            }
        );
    }

    #[test]
    fn a_precheck_compares_with_the_last_run_that_went_through() {
        let dir = std::env::temp_dir();
        let mut data: Data = serde_json::from_value(serde_json::json!({
            "projects": [{ "id": "p", "name": "Store", "createdAt": 0, "path": dir,
                           "tasks": [
                               { "id": "t1", "title": "Old", "createdAt": 10 },
                               { "id": "t2", "title": "Moved", "createdAt": 10,
                                 "activity": [{ "at": 250, "actor": "you", "action": "status" }] },
                               { "id": "t3", "title": "New", "createdAt": 300 }
                           ] }],
            "runs": [
                { "id": "r1", "automationId": "a", "title": "A", "agent": "claude", "createdAt": 100, "status": "done" },
                { "id": "r2", "automationId": "a", "title": "A", "agent": "claude", "createdAt": 200, "status": "failed" },
                { "id": "r3", "automationId": "a", "title": "A", "agent": "claude", "createdAt": 220, "status": "skipped" },
                { "id": "r4", "automationId": "b", "title": "B", "agent": "claude", "createdAt": 240, "status": "done" }
            ]
        }))
        .expect("data");
        let a = Automation {
            id: "a".into(),
            project_id: Some("p".into()),
            ..automation(daily("03:00"), at(2026, 12, 7, 12, 0), None)
        };
        // A failed or skipped run does not count: what it should have handled is still to do.
        let (folder, since, changes) = precheck_inputs(&data, &a);
        assert_eq!(folder.as_deref(), Some(dir.as_path()));
        assert_eq!((since, changes), (Some(100), 2));
        data.runs.clear();
        assert_eq!(precheck_inputs(&data, &a).1, None, "never run: nothing to compare with");
        // Home's command checks are fine; a project's checks are not, there.
        let home = |precheck: Precheck| AutomationInput {
            id: None,
            name: "Check".into(),
            project_id: None,
            enabled: true,
            trigger: daily("03:00"),
            action: consolidation(AgentKind::Claude, 0).action,
            precheck,
        };
        assert!(check(&home(Precheck::Command { command: "true".into() })).is_ok());
        assert!(check(&home(Precheck::Command { command: " ".into() })).is_err());
        assert!(check(&home(Precheck::NewIssues)).is_err());
    }

    #[test]
    fn fills_prompt_templates() {
        let values = [
            ("task.title", "Fix the cart".to_owned()),
            ("task.key", "STO-12".to_owned()),
        ];
        assert_eq!(
            render("Review {{task.key}}: {{ task.title }}. {{unknown}} {{", &values),
            "Review STO-12: Fix the cart. {{unknown}} {{"
        );
        assert_eq!(render("plain", &values), "plain");
        assert!(CONSOLIDATION_PROMPT.contains("{{vault}}"));
    }

    #[test]
    fn checks_what_the_page_sends() {
        let input = |trigger: Trigger, project: Option<&str>, place: Place| AutomationInput {
            id: None,
            name: "Check".into(),
            project_id: project.map(str::to_owned),
            enabled: true,
            trigger,
            action: RunSpec {
                place,
                ..consolidation(AgentKind::Codex, 0).action
            },
            precheck: Precheck::None,
        };
        assert!(check(&input(daily("03:00"), None, Place::Vault)).is_ok());
        assert!(check(&input(daily("3am"), None, Place::Vault)).is_err());
        assert!(check(&input(Trigger::PullRequest, None, Place::Vault)).is_err());
        assert!(check(&input(Trigger::PullRequest, Some("p"), Place::Session)).is_ok());
        assert!(check(&input(daily("03:00"), None, Place::Project)).is_err());
        let json = serde_json::to_value(Trigger::TaskEnters {
            status: Status::IN_REVIEW,
        })
        .expect("json");
        assert_eq!(json, serde_json::json!({"kind": "taskEnters", "status": "inReview"}));
        let back: Trigger = serde_json::from_value(serde_json::json!({"kind": "pullRequest"})).expect("a trigger");
        assert_eq!(back, Trigger::PullRequest);
    }
}
