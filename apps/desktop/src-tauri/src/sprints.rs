//! Sprints, for the projects that want them: off by default, and nothing of them shows until a project turns them on.
//! A sprint has a name, dates and a goal; tasks are planned into one (`Task::sprint_id`). One runs at a time: starting
//! it notes the points it commits to, closing it keeps what it did (`Sprint::result`) and moves its unfinished tasks to
//! the next sprint, a new one, or out of sprints.
//!
//! The numbers come from the tasks' sizes as points (XS 1, S 2, M 3, L 5, XL 8: `Size::points`), each task its own
//! size: a parent's sub-tasks in the same sprint count once each. Capacity is set per member for each sprint; a task's
//! points are shared out between its assignees. The burndown reads when each task reached a done column from its
//! activity log. Velocity is what the closed sprints completed. The UI computes the same from the project
//! (`lib/sprints.ts`); agents read it through `list_sprints`.

use std::collections::BTreeMap;

use chrono::{Duration, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::projects::{find, not_found, now, required};
use crate::store::{Project, Store};
use crate::tasks::{Size, Status, Task};
use crate::workflow;

type Result<T> = std::result::Result<T, String>;

/// The most sprints a project keeps, and days a sprint lasts.
pub const MAX_SPRINTS: usize = 500;
pub const MAX_DAYS: i64 = 92;
/// The most points one member can be given for a sprint.
pub const MAX_CAPACITY: u32 = 1000;
/// How many closed sprints the average velocity reads.
pub const VELOCITY_SPAN: usize = 3;

/// A project's sprints and whether it uses them. A project that never turned them on writes none.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sprints {
    #[serde(default)]
    pub enabled: bool,
    /// In the order they were made; the UI sorts them by date.
    #[serde(default)]
    pub list: Vec<Sprint>,
}

impl Sprints {
    /// Never turned on: nothing to write.
    pub fn is_unused(&self) -> bool {
        !self.enabled && self.list.is_empty()
    }

    /// What a shared board's server keeps of them: each copy's own left out, as the tasks' assignees are
    /// (`sync::OWN_FIELDS`). The capacity and a closed sprint's members' loads go by ids of this copy's people and bots
    /// (`you` is whoever reads it), which mean nothing on a teammate's AVA.
    pub fn shared(&self) -> Self {
        let mut out = self.clone();
        for sprint in &mut out.list {
            sprint.capacity.clear();
            if let Some(result) = &mut sprint.result {
                result.members.clear();
                result.unassigned = 0.0;
                result.capacity = 0;
            }
        }
        out
    }
}

/// A teammate's sprints (`theirs`, as the server keeps them) with this copy's own put back: each sprint's capacity,
/// and a closed sprint's members' loads, this copy's when it closed here, else read from its tasks here.
pub fn with_own(project: &Project, theirs: &Sprints) -> Sprints {
    let mut out = theirs.clone();
    for sprint in &mut out.list {
        let ours = project.sprints.list.iter().find(|s| s.id == sprint.id);
        sprint.capacity = ours.map(|s| s.capacity.clone()).unwrap_or_default();
        let Some(result) = &sprint.result else { continue };
        let (members, unassigned) = match ours.and_then(|s| s.result.as_ref()) {
            Some(mine) => (mine.members.clone(), mine.unassigned),
            None => {
                let tasks: Vec<&Task> = project
                    .tasks
                    .iter()
                    .filter(|t| result.task_ids.contains(&t.id))
                    .collect();
                let on = sprint.closed_at.map_or_else(today, day_of);
                let mine = compute(project, sprint, &tasks, on);
                (mine.members, mine.unassigned)
            }
        };
        let capacity = sprint.capacity.values().sum();
        if let Some(result) = &mut sprint.result {
            result.members = members;
            result.unassigned = unassigned;
            result.capacity = capacity;
        }
    }
    out
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SprintState {
    /// Being planned: tasks go in, nothing is counted yet.
    #[default]
    Planned,
    /// The one under way.
    Active,
    /// Over: its numbers are kept in `result`.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sprint {
    /// Empty for a new sprint: one is made.
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// The first day, `YYYY-MM-DD`.
    pub start: String,
    /// The last day, `YYYY-MM-DD`.
    pub end: String,
    /// Markdown.
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub state: SprintState,
    /// Milliseconds since the Unix epoch.
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub closed_at: Option<u64>,
    /// The points it held when it started: what the team committed to.
    #[serde(default)]
    pub committed: Option<u32>,
    /// Member id (`you`, a person, a bot member) → the points they can take on in this sprint.
    #[serde(default)]
    pub capacity: BTreeMap<String, u32>,
    /// Its numbers as they were when it closed: its unfinished tasks have moved on since.
    #[serde(default)]
    pub result: Option<Stats>,
}

/// What a member takes on in a sprint.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Load {
    /// `you`, a person's id or a bot member's.
    pub id: String,
    /// The points set for them; `None` when none was.
    pub capacity: Option<u32>,
    /// Their share of the sprint's points: a task's points split between its assignees.
    pub planned: f64,
    /// Their share of the points done.
    pub completed: f64,
}

/// A day of the burndown.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BurnDay {
    /// `YYYY-MM-DD`.
    pub day: String,
    /// The points not done at the day's end; `None` for a day still to come.
    pub remaining: Option<u32>,
    /// The straight line from the committed points to none on the last day.
    pub ideal: f64,
}

/// A sprint's numbers, in points.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    /// The points it held when it started; its points now until then.
    pub committed: u32,
    /// The points it holds now (when it closed, for a closed one).
    pub scope: u32,
    pub completed: u32,
    pub tasks: u32,
    pub done_tasks: u32,
    /// Its tasks without a size: they count for nothing.
    pub unsized_tasks: u32,
    /// The capacity set for its members, all together.
    pub capacity: u32,
    pub members: Vec<Load>,
    /// The points no one is assigned.
    pub unassigned: f64,
    pub burndown: Vec<BurnDay>,
    /// Its tasks; for a closed sprint, those it had when it closed.
    pub task_ids: Vec<String>,
}

/// What a closed sprint did, for velocity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Velocity {
    pub sprint_id: String,
    pub name: String,
    pub committed: u32,
    pub completed: u32,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..8].to_owned()
}

pub fn date(text: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(text.trim(), "%Y-%m-%d").ok()
}

fn day_of(ms: u64) -> NaiveDate {
    Local
        .timestamp_millis_opt(i64::try_from(ms).unwrap_or(i64::MAX))
        .single()
        .map_or_else(|| Local::now().date_naive(), |t| t.date_naive())
}

pub fn today() -> NaiveDate {
    Local::now().date_naive()
}

/// A task's points: its own size's.
fn points(task: &Task) -> u32 {
    task.size.map_or(0, Size::points)
}

/// The day a done task reached a done column: its last move into one, else the day it was made.
fn done_on(project: &Project, task: &Task) -> Option<NaiveDate> {
    if !workflow::is_done(project, &task.status) {
        return None;
    }
    let at = task
        .activity
        .iter()
        .rev()
        .find(|a| {
            a.action == "status"
                && a.to
                    .as_deref()
                    .is_some_and(|to| workflow::is_done(project, &Status::new(to)))
        })
        .map_or(task.created_at, |a| a.at);
    Some(day_of(at))
}

/// The sprint a word names: its id, its name (case aside), `current` for the one under way.
pub fn named<'a>(project: &'a Project, word: &str) -> Option<&'a Sprint> {
    let word = word.trim();
    let list = &project.sprints.list;
    if word.eq_ignore_ascii_case("current") || word.eq_ignore_ascii_case("active") {
        return current(project);
    }
    list.iter()
        .find(|s| s.id == word)
        .or_else(|| list.iter().find(|s| s.name.trim().eq_ignore_ascii_case(word)))
}

/// The sprint under way, if one is.
pub fn current(project: &Project) -> Option<&Sprint> {
    project.sprints.list.iter().find(|s| s.state == SprintState::Active)
}

/// A sprint's name, for the activity log and agents.
pub fn name_of(project: &Project, id: Option<&str>) -> Option<String> {
    let id = id?;
    project.sprints.list.iter().find(|s| s.id == id).map(|s| s.name.clone())
}

/// The sprint a task may be planned into: one the project has, not closed. `Ok(None)` for none.
pub fn checked(project: &Project, id: Option<String>) -> Result<Option<String>> {
    let Some(id) = id.map(|i| i.trim().to_owned()).filter(|i| !i.is_empty()) else {
        return Ok(None);
    };
    if !project.sprints.enabled {
        return Err(format!(
            "{} doesn't use sprints: turn them on in its settings.",
            project.name
        ));
    }
    let sprint = project
        .sprints
        .list
        .iter()
        .find(|s| s.id == id)
        .ok_or("This project has no such sprint.")?;
    if sprint.state == SprintState::Closed {
        return Err(format!("{} is closed: plan the task into another sprint.", sprint.name));
    }
    Ok(Some(id))
}

/// A sprint's tasks, archived ones left out.
fn tasks_of<'a>(project: &'a Project, id: &str) -> Vec<&'a Task> {
    project
        .tasks
        .iter()
        .filter(|t| !t.archived && t.sprint_id.as_deref() == Some(id))
        .collect()
}

/// A sprint's numbers: kept as they were for a closed one, from its tasks for the others, up to `today`.
pub fn stats(project: &Project, sprint: &Sprint, today: NaiveDate) -> Stats {
    if sprint.state == SprintState::Closed
        && let Some(result) = &sprint.result
    {
        return result.clone();
    }
    compute(project, sprint, &tasks_of(project, &sprint.id), today)
}

fn compute(project: &Project, sprint: &Sprint, tasks: &[&Task], today: NaiveDate) -> Stats {
    let done: Vec<Option<NaiveDate>> = tasks.iter().map(|t| done_on(project, t)).collect();
    let scope: u32 = tasks.iter().map(|t| points(t)).sum();
    let completed: u32 = tasks
        .iter()
        .zip(&done)
        .filter(|(_, d)| d.is_some())
        .map(|(t, _)| points(t))
        .sum();
    let committed = match sprint.state {
        SprintState::Planned => scope,
        _ => sprint.committed.unwrap_or(scope),
    };

    // Each member's share: the capacity set first, then whoever the tasks have.
    let mut members: Vec<Load> = sprint
        .capacity
        .iter()
        .map(|(id, c)| Load {
            id: id.clone(),
            capacity: Some(*c),
            planned: 0.0,
            completed: 0.0,
        })
        .collect();
    let mut unassigned = 0.0;
    for (task, done) in tasks.iter().zip(&done) {
        let share = f64::from(points(task));
        if task.assignees.is_empty() {
            unassigned += share;
            continue;
        }
        let share = share / task.assignees.len() as f64;
        for id in &task.assignees {
            let at = match members.iter().position(|m| &m.id == id) {
                Some(at) => at,
                None => {
                    members.push(Load {
                        id: id.clone(),
                        capacity: None,
                        planned: 0.0,
                        completed: 0.0,
                    });
                    members.len() - 1
                }
            };
            members[at].planned += share;
            if done.is_some() {
                members[at].completed += share;
            }
        }
    }

    // The burndown, a day at a time from the first day to the last.
    let mut burndown = Vec::new();
    if let (Some(start), Some(end)) = (date(&sprint.start), date(&sprint.end)) {
        let days = (end - start).num_days().clamp(0, MAX_DAYS - 1);
        for i in 0..=days {
            let day = start + Duration::days(i);
            let remaining = (day <= today).then(|| {
                scope
                    - tasks
                        .iter()
                        .zip(&done)
                        .filter(|(_, d)| d.is_some_and(|d| d <= day))
                        .map(|(t, _)| points(t))
                        .sum::<u32>()
            });
            let ideal = if days == 0 {
                0.0
            } else {
                f64::from(committed) * (days - i) as f64 / days as f64
            };
            burndown.push(BurnDay {
                day: day.format("%Y-%m-%d").to_string(),
                remaining,
                ideal,
            });
        }
    }

    Stats {
        committed,
        scope,
        completed,
        tasks: tasks.len() as u32,
        done_tasks: done.iter().filter(|d| d.is_some()).count() as u32,
        unsized_tasks: tasks.iter().filter(|t| t.size.is_none()).count() as u32,
        capacity: sprint.capacity.values().sum(),
        members,
        unassigned,
        burndown,
        task_ids: tasks.iter().map(|t| t.id.clone()).collect(),
    }
}

/// The closed sprints, oldest first, with what each committed to and completed.
pub fn velocity(project: &Project) -> Vec<Velocity> {
    let mut closed: Vec<&Sprint> = project
        .sprints
        .list
        .iter()
        .filter(|s| s.state == SprintState::Closed)
        .collect();
    closed.sort_by(|a, b| (&a.end, a.closed_at).cmp(&(&b.end, b.closed_at)));
    closed
        .into_iter()
        .map(|s| {
            let stats = stats(project, s, today());
            Velocity {
                sprint_id: s.id.clone(),
                name: s.name.clone(),
                committed: stats.committed,
                completed: stats.completed,
            }
        })
        .collect()
}

/// The points the last closed sprints completed on average (`VELOCITY_SPAN` of them); `None` before the first closes.
pub fn average(velocity: &[Velocity]) -> Option<f64> {
    let last = &velocity[velocity.len().saturating_sub(VELOCITY_SPAN)..];
    (!last.is_empty()).then(|| f64::from(last.iter().map(|v| v.completed).sum::<u32>()) / last.len() as f64)
}

/// A sprint as the UI or an agent gives it, checked: a name no other sprint has, dates in order, capacities in range.
fn cleaned(project: &Project, mut sprint: Sprint) -> Result<Sprint> {
    sprint.name = required(sprint.name, "sprint name")?.trim().to_owned();
    let (Some(start), Some(end)) = (date(&sprint.start), date(&sprint.end)) else {
        return Err("A sprint has a first and a last day (YYYY-MM-DD).".into());
    };
    if end < start {
        return Err("A sprint ends on or after the day it starts.".into());
    }
    if (end - start).num_days() >= MAX_DAYS {
        return Err(format!("A sprint lasts {MAX_DAYS} days at most."));
    }
    sprint.start = start.format("%Y-%m-%d").to_string();
    sprint.end = end.format("%Y-%m-%d").to_string();
    sprint.goal = sprint.goal.trim().to_owned();
    if project
        .sprints
        .list
        .iter()
        .any(|s| s.id != sprint.id && s.name.trim().eq_ignore_ascii_case(&sprint.name))
    {
        return Err(format!("Another sprint is named “{}”.", sprint.name));
    }
    if sprint.capacity.values().any(|c| *c > MAX_CAPACITY) {
        return Err(format!("A member's capacity is {MAX_CAPACITY} points at most."));
    }
    sprint.capacity.retain(|_, c| *c > 0);
    Ok(sprint)
}

/// Adds a sprint (an empty id) or changes one's name, dates, goal and capacity; its state and numbers stay. Its id.
pub(crate) fn save(project: &mut Project, sprint: Sprint) -> Result<String> {
    let sprint = cleaned(project, sprint)?;
    if sprint.id.is_empty() {
        if project.sprints.list.len() >= MAX_SPRINTS {
            return Err(format!("A project keeps {MAX_SPRINTS} sprints at most."));
        }
        let id = new_id();
        project.sprints.list.push(Sprint {
            id: id.clone(),
            state: SprintState::Planned,
            started_at: None,
            closed_at: None,
            committed: None,
            result: None,
            ..sprint
        });
        return Ok(id);
    }
    let existing = project
        .sprints
        .list
        .iter_mut()
        .find(|s| s.id == sprint.id)
        .ok_or_else(not_found)?;
    existing.name = sprint.name;
    existing.start = sprint.start;
    existing.end = sprint.end;
    existing.goal = sprint.goal;
    existing.capacity = sprint.capacity;
    Ok(existing.id.clone())
}

/// The sprint after `after` as the UI suggests it: the next number, from the day after it ends, as long as it lasts.
pub(crate) fn following(project: &Project, after: Option<&Sprint>, today: NaiveDate) -> Sprint {
    let (start, days) = match after.and_then(|s| Some((date(&s.start)?, date(&s.end)?))) {
        Some((start, end)) => (end + Duration::days(1), (end - start).num_days()),
        None => (today, 13),
    };
    let mut n = project.sprints.list.len() + 1;
    let taken = |name: &str| project.sprints.list.iter().any(|s| s.name.eq_ignore_ascii_case(name));
    while taken(&format!("Sprint {n}")) {
        n += 1;
    }
    Sprint {
        id: String::new(),
        name: format!("Sprint {n}"),
        start: start.format("%Y-%m-%d").to_string(),
        end: (start + Duration::days(days)).format("%Y-%m-%d").to_string(),
        goal: String::new(),
        state: SprintState::Planned,
        started_at: None,
        closed_at: None,
        committed: None,
        capacity: after.map(|s| s.capacity.clone()).unwrap_or_default(),
        result: None,
    }
}

/// Starts a planned sprint: the points it holds become its commitment. One sprint runs at a time.
pub(crate) fn start(project: &mut Project, id: &str) -> Result<()> {
    if let Some(running) = current(project).filter(|s| s.id != id) {
        return Err(format!("{} is still running: close it first.", running.name));
    }
    let scope: u32 = tasks_of(project, id).iter().map(|t| points(t)).sum();
    let sprint = project
        .sprints
        .list
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(not_found)?;
    match sprint.state {
        SprintState::Active => return Ok(()),
        SprintState::Closed => return Err(format!("{} is closed.", sprint.name)),
        SprintState::Planned => {}
    }
    sprint.state = SprintState::Active;
    sprint.started_at = Some(now());
    sprint.committed = Some(scope);
    Ok(())
}

/// Where a closed sprint's unfinished tasks go.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", tag = "to", content = "sprintId")]
pub enum Rollover {
    /// Into this sprint, planned or under way.
    Sprint(String),
    /// Into a new sprint that follows it (`following`).
    New,
    /// Out of sprints.
    None,
}

/// Closes a sprint: its numbers are kept, and its unfinished tasks move on (`Rollover`), each noting it. The sprint
/// they went to, if any.
pub(crate) fn close(
    project: &mut Project,
    id: &str,
    rollover: Rollover,
    today: NaiveDate,
    actor: &str,
) -> Result<Option<String>> {
    let sprint = project
        .sprints
        .list
        .iter()
        .find(|s| s.id == id)
        .ok_or_else(not_found)?
        .clone();
    if sprint.state == SprintState::Closed {
        return Err(format!("{} is already closed.", sprint.name));
    }
    let to = match rollover {
        Rollover::Sprint(to) => {
            let target = project
                .sprints
                .list
                .iter()
                .find(|s| s.id == to)
                .ok_or("This project has no such sprint to move the unfinished tasks to.")?;
            if to == id || target.state == SprintState::Closed {
                return Err(format!("{} is closed: pick a sprint to come.", target.name));
            }
            Some(to)
        }
        Rollover::New => {
            let next = following(project, Some(&sprint), today);
            Some(save(project, next)?)
        }
        Rollover::None => None,
    };
    let mut result = compute(project, &sprint, &tasks_of(project, id), today);
    if sprint.state == SprintState::Planned {
        result.committed = result.scope;
    }
    let unfinished: Vec<String> = tasks_of(project, id)
        .into_iter()
        .filter(|t| !workflow::is_done(project, &t.status))
        .map(|t| t.id.clone())
        .collect();
    let from_name = Some(sprint.name.clone());
    let to_name = name_of(project, to.as_deref());
    for task in project.tasks.iter_mut().filter(|t| unfinished.contains(&t.id)) {
        task.sprint_id.clone_from(&to);
        crate::tasks::log(task, actor, "sprint", from_name.clone(), to_name.clone());
    }
    let sprint = project
        .sprints
        .list
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(not_found)?;
    if sprint.state == SprintState::Planned {
        sprint.started_at = Some(now());
    }
    sprint.committed = Some(result.committed);
    sprint.state = SprintState::Closed;
    sprint.closed_at = Some(now());
    sprint.result = Some(result);
    Ok(to)
}

/// Deletes a sprint; its tasks are planned into none.
pub(crate) fn delete(project: &mut Project, id: &str, actor: &str) -> Result<()> {
    let name = name_of(project, Some(id)).ok_or_else(not_found)?;
    project.sprints.list.retain(|s| s.id != id);
    for task in project.tasks.iter_mut().filter(|t| t.sprint_id.as_deref() == Some(id)) {
        task.sprint_id = None;
        if !task.archived {
            crate::tasks::log(task, actor, "sprint", Some(name.clone()), None);
        }
    }
    Ok(())
}

/// The project's sprints for an agent: each with its dates, goal, state and numbers, member ids as names, and velocity.
pub fn describe(project: &Project, name_of: impl Fn(&str) -> String) -> Value {
    let today = today();
    let mut list: Vec<&Sprint> = project.sprints.list.iter().collect();
    list.sort_by(|a, b| a.start.cmp(&b.start));
    let sprints: Vec<Value> = list
        .into_iter()
        .map(|s| {
            let st = stats(project, s, today);
            let members: Vec<Value> = st
                .members
                .iter()
                .map(|m| {
                    json!({
                        "name": name_of(&m.id),
                        "capacity": m.capacity,
                        "planned": round(m.planned),
                        "completed": round(m.completed),
                    })
                })
                .collect();
            json!({
                "id": s.id,
                "name": s.name,
                "state": s.state,
                "start": s.start,
                "end": s.end,
                "goal": s.goal,
                "committed": st.committed,
                "scope": st.scope,
                "completed": st.completed,
                "tasks": st.tasks,
                "doneTasks": st.done_tasks,
                "unsizedTasks": st.unsized_tasks,
                "capacity": st.capacity,
                "members": members,
                "unassigned": round(st.unassigned),
            })
        })
        .collect();
    let velocity = velocity(project);
    json!({
        "sprints": sprints,
        "velocity": velocity.iter().map(|v| json!({ "name": v.name, "committed": v.committed, "completed": v.completed })).collect::<Vec<_>>(),
        "averageVelocity": average(&velocity).map(round),
    })
}

fn round(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

/// The project, when its sprints may be changed: a shared board's only when its server keeps them.
fn writable<'a>(data: &'a mut crate::store::Data, id: &str) -> Result<&'a mut Project> {
    let project = find(data, id)?;
    crate::sync::check_writable(project)?;
    crate::sync::check_sprints(project)?;
    Ok(project)
}

fn emitted(app: &AppHandle, project: Result<Project>) -> Result<Project> {
    project.inspect(|project| {
        let _ = app.emit("project-changed", project);
    })
}

/// Turns the project's sprints on or off. Off, they are kept, out of sight.
#[tauri::command]
pub fn set_sprints_enabled(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    enabled: bool,
) -> Result<Project> {
    emitted(
        &app,
        store.write(|d| {
            let project = writable(d, &project_id)?;
            project.sprints.enabled = enabled;
            Ok(project.clone())
        }),
    )
}

/// Adds a sprint (an empty id) or changes one.
#[tauri::command]
pub fn save_sprint(app: AppHandle, store: State<'_, Store>, project_id: String, sprint: Sprint) -> Result<Project> {
    emitted(
        &app,
        store.write(|d| {
            let project = writable(d, &project_id)?;
            save(project, sprint)?;
            Ok(project.clone())
        }),
    )
}

#[tauri::command]
pub fn start_sprint(app: AppHandle, store: State<'_, Store>, project_id: String, sprint_id: String) -> Result<Project> {
    emitted(
        &app,
        store.write(|d| {
            let project = writable(d, &project_id)?;
            start(project, &sprint_id)?;
            Ok(project.clone())
        }),
    )
}

#[tauri::command]
pub fn close_sprint(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    sprint_id: String,
    rollover: Rollover,
) -> Result<Project> {
    emitted(
        &app,
        store.write(|d| {
            let project = writable(d, &project_id)?;
            close(project, &sprint_id, rollover, today(), crate::tasks::YOU)?;
            Ok(project.clone())
        }),
    )
}

#[tauri::command]
pub fn delete_sprint(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    sprint_id: String,
) -> Result<Project> {
    emitted(
        &app,
        store.write(|d| {
            let project = writable(d, &project_id)?;
            delete(project, &sprint_id, crate::tasks::YOU)?;
            Ok(project.clone())
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::{Activity, TaskFields};

    fn day(text: &str) -> NaiveDate {
        date(text).unwrap()
    }

    /// Noon of a day, in milliseconds.
    fn at(text: &str) -> u64 {
        Local
            .from_local_datetime(&day(text).and_hms_opt(12, 0, 0).unwrap())
            .single()
            .unwrap()
            .timestamp_millis() as u64
    }

    /// Four tasks of sizes S, M, L and none, the first two on `you`, the third shared with a bot; sprints on.
    fn project() -> Project {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,
                "team":{"members":[{"id":"bot","botId":"b","createdAt":1}]},
                "tasks":[{"id":"a","title":"A","createdAt":1,"size":"S","assignees":["you"]},
                         {"id":"b","title":"B","createdAt":1,"size":"M","assignees":["you"]},
                         {"id":"c","title":"C","createdAt":1,"size":"L","assignees":["you","bot"]},
                         {"id":"d","title":"D","createdAt":1}]}"#,
        )
        .unwrap();
        p.sprints.enabled = true;
        p
    }

    fn sprint(name: &str, start: &str, end: &str) -> Sprint {
        Sprint {
            id: String::new(),
            name: name.into(),
            start: start.into(),
            end: end.into(),
            goal: String::new(),
            state: SprintState::Planned,
            started_at: None,
            closed_at: None,
            committed: None,
            capacity: BTreeMap::new(),
            result: None,
        }
    }

    fn plan(p: &mut Project, task: &str, sprint: Option<&str>) {
        let t = p.tasks.iter().find(|t| t.id == task).unwrap();
        let mut fields = TaskFields::of(t);
        fields.sprint_id = Some(sprint.map(str::to_owned));
        crate::tasks::update(p, task, fields, "you").unwrap();
    }

    /// The task done on `on`, as the board would log it.
    fn finish(p: &mut Project, task: &str, on: &str) {
        let t = p.tasks.iter_mut().find(|t| t.id == task).unwrap();
        t.status = Status::DONE;
        t.activity.push(Activity {
            at: at(on),
            actor: "you".into(),
            action: "status".into(),
            from: Some("todo".into()),
            to: Some("done".into()),
        });
    }

    fn by_name<'a>(p: &'a Project, name: &str) -> &'a Sprint {
        named(p, name).unwrap()
    }

    #[test]
    fn a_project_that_never_used_sprints_writes_none() {
        let p: Project = serde_json::from_str(r#"{"id":"p","name":"P","createdAt":1}"#).unwrap();
        let json = serde_json::to_value(&p).unwrap();
        assert!(json.get("sprints").is_none());
        let t: Task = serde_json::from_str(r#"{"id":"t","title":"T","createdAt":1}"#).unwrap();
        assert_eq!(t.sprint_id, None);
    }

    #[test]
    fn tasks_are_planned_only_into_open_sprints_of_a_project_that_uses_them() {
        let mut p = project();
        let id = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        plan(&mut p, "a", Some(&id));
        assert_eq!(p.tasks[0].sprint_id.as_deref(), Some(id.as_str()));
        let logged = p.tasks[0].activity.last().unwrap();
        assert_eq!(
            (logged.action.as_str(), logged.to.as_deref()),
            ("sprint", Some("Sprint 1"))
        );
        // An unknown sprint, and any sprint once they are off, are refused.
        assert!(checked(&p, Some("nope".into())).is_err());
        p.sprints.enabled = false;
        assert!(checked(&p, Some(id.clone())).is_err());
        assert_eq!(checked(&p, None), Ok(None));
    }

    #[test]
    fn sprints_are_checked() {
        let mut p = project();
        assert!(save(&mut p, sprint("", "2026-12-01", "2026-12-14")).is_err());
        assert!(save(&mut p, sprint("S", "2026-12-14", "2026-12-01")).is_err());
        assert!(save(&mut p, sprint("S", "2026-12-01", "2027-06-01")).is_err());
        assert!(save(&mut p, sprint("S", "Monday", "2026-12-01")).is_err());
        save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        assert!(save(&mut p, sprint("sprint 1", "2026-12-15", "2026-12-28")).is_err());
        let mut big = sprint("Big", "2026-12-15", "2026-12-28");
        big.capacity.insert("you".into(), MAX_CAPACITY + 1);
        assert!(save(&mut p, big).is_err());
    }

    #[test]
    fn one_sprint_runs_at_a_time_and_commits_its_points() {
        let mut p = project();
        let one = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        let two = save(&mut p, sprint("Sprint 2", "2026-12-15", "2026-12-28")).unwrap();
        plan(&mut p, "a", Some(&one));
        plan(&mut p, "b", Some(&one));
        start(&mut p, &one).unwrap();
        assert_eq!(by_name(&p, "current").committed, Some(5));
        assert!(start(&mut p, &two).unwrap_err().contains("Sprint 1 is still running"));
        // A task added after the start grows the scope, not the commitment.
        plan(&mut p, "c", Some(&one));
        let st = stats(&p, by_name(&p, "Sprint 1"), day("2026-12-02"));
        assert_eq!((st.committed, st.scope), (5, 10));
    }

    #[test]
    fn the_numbers_come_from_sizes_capacity_and_done_days() {
        let mut p = project();
        let mut s = sprint("Sprint 1", "2026-12-01", "2026-12-05");
        s.capacity.insert("you".into(), 8);
        s.capacity.insert("bot".into(), 3);
        let id = save(&mut p, s).unwrap();
        for t in ["a", "b", "c", "d"] {
            plan(&mut p, t, Some(&id));
        }
        start(&mut p, &id).unwrap();
        finish(&mut p, "a", "2026-12-02");
        finish(&mut p, "c", "2026-12-03");
        let st = stats(&p, by_name(&p, "Sprint 1"), day("2026-12-03"));
        assert_eq!((st.committed, st.scope, st.completed), (10, 10, 7));
        assert_eq!((st.tasks, st.done_tasks, st.unsized_tasks, st.capacity), (4, 2, 1, 11));
        let you = st.members.iter().find(|m| m.id == "you").unwrap();
        // S + M + half of L; done: S + half of L.
        assert_eq!((you.capacity, you.planned, you.completed), (Some(8), 7.5, 4.5));
        let bot = st.members.iter().find(|m| m.id == "bot").unwrap();
        assert_eq!((bot.planned, bot.completed), (2.5, 2.5));
        let remaining: Vec<Option<u32>> = st.burndown.iter().map(|d| d.remaining).collect();
        assert_eq!(remaining, vec![Some(10), Some(8), Some(3), None, None]);
        let ideal: Vec<f64> = st.burndown.iter().map(|d| d.ideal).collect();
        assert_eq!(ideal, vec![10.0, 7.5, 5.0, 2.5, 0.0]);
    }

    #[test]
    fn closing_keeps_the_numbers_and_rolls_unfinished_tasks_over() {
        let mut p = project();
        let one = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        for t in ["a", "b", "c"] {
            plan(&mut p, t, Some(&one));
        }
        start(&mut p, &one).unwrap();
        finish(&mut p, "a", "2026-12-05");
        let next = close(&mut p, &one, Rollover::New, day("2026-12-14"), "you")
            .unwrap()
            .unwrap();
        let made = by_name(&p, "Sprint 2");
        assert_eq!(
            (made.id.as_str(), made.start.as_str(), made.end.as_str()),
            (next.as_str(), "2026-12-15", "2026-12-28")
        );
        // The done task stays; the others moved, and say so.
        assert_eq!(p.tasks[0].sprint_id.as_deref(), Some(one.as_str()));
        assert_eq!(p.tasks[1].sprint_id.as_deref(), Some(next.as_str()));
        let moved = p.tasks[2].activity.last().unwrap();
        assert_eq!(
            (moved.from.as_deref(), moved.to.as_deref()),
            (Some("Sprint 1"), Some("Sprint 2"))
        );
        // The closed sprint's numbers stay as they were, its moved tasks included.
        let closed = by_name(&p, "Sprint 1");
        assert_eq!(closed.state, SprintState::Closed);
        let st = stats(&p, closed, day("2026-12-20"));
        assert_eq!((st.committed, st.completed, st.tasks), (10, 2, 3));
        // Velocity, and nothing more can go in it.
        assert_eq!(
            velocity(&p),
            vec![Velocity {
                sprint_id: one.clone(),
                name: "Sprint 1".into(),
                committed: 10,
                completed: 2
            }]
        );
        assert_eq!(average(&velocity(&p)), Some(2.0));
        assert!(checked(&p, Some(one.clone())).is_err());
        assert!(close(&mut p, &one, Rollover::None, day("2026-12-14"), "you").is_err());
        // Out of sprints: the unfinished tasks are planned into none.
        start(&mut p, &next).unwrap();
        close(&mut p, &next, Rollover::None, day("2026-12-28"), "you").unwrap();
        assert!(p.tasks[1].sprint_id.is_none());
        assert_eq!(average(&velocity(&p)), Some(1.0));
    }

    #[test]
    fn closing_into_a_sprint_moves_the_tasks_there() {
        let mut p = project();
        let one = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        let two = save(&mut p, sprint("Sprint 2", "2026-12-15", "2026-12-28")).unwrap();
        plan(&mut p, "b", Some(&one));
        assert!(close(&mut p, &one, Rollover::Sprint(one.clone()), day("2026-12-14"), "you").is_err());
        close(&mut p, &one, Rollover::Sprint(two.clone()), day("2026-12-14"), "you").unwrap();
        assert_eq!(p.tasks[1].sprint_id.as_deref(), Some(two.as_str()));
        // A sprint closed without starting committed what it held.
        assert_eq!(by_name(&p, "Sprint 1").committed, Some(3));
    }

    #[test]
    fn the_ui_says_where_unfinished_tasks_go() {
        let read = |v: Value| serde_json::from_value::<Rollover>(v).unwrap();
        assert_eq!(
            read(json!({ "to": "sprint", "sprintId": "s2" })),
            Rollover::Sprint("s2".into())
        );
        assert_eq!(read(json!({ "to": "new" })), Rollover::New);
        assert_eq!(read(json!({ "to": "none" })), Rollover::None);
    }

    #[test]
    fn a_shared_board_keeps_each_copys_capacity_and_loads() {
        let mut p = project();
        let mut s = sprint("Sprint 1", "2026-12-01", "2026-12-14");
        s.capacity.insert("you".into(), 8);
        let one = save(&mut p, s).unwrap();
        plan(&mut p, "a", Some(&one));
        plan(&mut p, "b", Some(&one));
        // A teammate's copy closed it: the server's has no capacity and no members' loads.
        let mut theirs = p.clone();
        theirs.sprints.list[0].capacity.clear();
        start(&mut theirs, &one).unwrap();
        close(&mut theirs, &one, Rollover::None, day("2026-12-14"), "bob").unwrap();
        let theirs = theirs.sprints.shared();
        let result = theirs.list[0].result.as_ref().unwrap();
        assert!(result.members.is_empty() && theirs.list[0].capacity.is_empty());
        // Here, the capacity set here stays and the loads are read from the tasks here.
        let taken = with_own(&p, &theirs);
        assert_eq!(taken.list[0].capacity.get("you"), Some(&8));
        let result = taken.list[0].result.as_ref().unwrap();
        assert_eq!((result.committed, result.capacity), (5, 8));
        let you = result.members.iter().find(|m| m.id == "you").unwrap();
        assert_eq!((you.capacity, you.planned), (Some(8), 5.0));
        assert_eq!(taken.shared(), theirs);
    }

    #[test]
    fn deleting_a_sprint_unplans_its_tasks() {
        let mut p = project();
        let one = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        plan(&mut p, "a", Some(&one));
        delete(&mut p, &one, "you").unwrap();
        assert!(p.sprints.list.is_empty());
        assert!(p.tasks[0].sprint_id.is_none());
    }

    #[test]
    fn the_following_sprint_keeps_the_length_and_capacity() {
        let mut p = project();
        let mut s = sprint("Sprint 1", "2026-12-01", "2026-12-07");
        s.capacity.insert("you".into(), 10);
        save(&mut p, s).unwrap();
        let next = following(&p, p.sprints.list.first(), day("2026-12-01"));
        assert_eq!(
            (next.name.as_str(), next.start.as_str(), next.end.as_str()),
            ("Sprint 2", "2026-12-08", "2026-12-14")
        );
        assert_eq!(next.capacity.get("you"), Some(&10));
        let first = following(&project(), None, day("2026-12-16"));
        assert_eq!((first.start.as_str(), first.end.as_str()), ("2026-12-16", "2026-12-29"));
    }

    #[test]
    fn agents_name_sprints_by_name_or_current() {
        let mut p = project();
        let one = save(&mut p, sprint("Sprint 1", "2026-12-01", "2026-12-14")).unwrap();
        assert!(named(&p, "current").is_none());
        start(&mut p, &one).unwrap();
        assert_eq!(named(&p, "current").map(|s| s.id.as_str()), Some(one.as_str()));
        assert_eq!(named(&p, " sprint 1 ").map(|s| s.id.as_str()), Some(one.as_str()));
        let described = describe(&p, str::to_owned);
        assert_eq!(described["sprints"][0]["state"], "active");
        assert_eq!(described["averageVelocity"], Value::Null);
    }
}
