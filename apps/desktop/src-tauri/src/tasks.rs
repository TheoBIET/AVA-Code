//! A project's tasks: a kanban board. A sub-task is a task with a parent, nested at most `MAX_DEPTH` levels below a
//! board task. The order of `Project::tasks` is the order on the board and in sub-task lists.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::projects::{find, not_found, now, required};
use crate::store::{Project, Store};
use crate::workflow;

type Result<T> = std::result::Result<T, String>;

/// The longest duration `duration` reads, in minutes: 1000 hours.
pub const MAX_ESTIMATE: u32 = 1000 * 60;

/// How many levels of sub-tasks a board task can have: sub-tasks, and their own sub-tasks.
pub const MAX_DEPTH: usize = 2;

/// A task's column: the id of one of its project's workflow columns (`workflow.rs`). The eight columns of the default
/// workflow keep the ids the board always had (`backlog` to `done`), so old files, shared boards and agents read the
/// same.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Status(Cow<'static, str>);

impl Status {
    pub const TODO: Self = Self(Cow::Borrowed("todo"));

    pub fn new(id: impl Into<String>) -> Self {
        Self(Cow::Owned(id.into()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// The default workflow's other columns, for the tests: the app asks the project's workflow (`workflow::start`, ...).
#[cfg(test)]
impl Status {
    pub const BACKLOG: Self = Self(Cow::Borrowed("backlog"));
    pub const DRAFT: Self = Self(Cow::Borrowed("draft"));
    pub const IN_PROGRESS: Self = Self(Cow::Borrowed("inProgress"));
    pub const IN_TESTING: Self = Self(Cow::Borrowed("inTesting"));
    pub const IN_REVIEW: Self = Self(Cow::Borrowed("inReview"));
    pub const WAITING_FOR_MERGE: Self = Self(Cow::Borrowed("waitingForMerge"));
    pub const DONE: Self = Self(Cow::Borrowed("done"));
}

impl Default for Status {
    fn default() -> Self {
        Self::TODO
    }
}

impl std::fmt::Display for Status {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// How big a task is, as a T-shirt size. Estimates in time (minutes, and story points before them) become sizes once,
/// on load (`Size::of_minutes`): XS up to 30 minutes, S up to 2 hours, M up to a day (8 hours), L up to 3 days
/// (24 hours), XL beyond. A parent's sizes add up as points (`Size::points`, `total_points`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Size {
    #[serde(rename = "XS")]
    Xs,
    S,
    M,
    L,
    #[serde(rename = "XL")]
    Xl,
}

impl Size {
    /// The size of a time estimate.
    pub fn of_minutes(minutes: u32) -> Self {
        match minutes {
            0..=30 => Self::Xs,
            31..=120 => Self::S,
            121..=480 => Self::M,
            481..=1440 => Self::L,
            _ => Self::Xl,
        }
    }

    /// What a size counts for in a parent's total: 1, 2, 3, 5, 8.
    pub fn points(self) -> u32 {
        match self {
            Self::Xs => 1,
            Self::S => 2,
            Self::M => 3,
            Self::L => 5,
            Self::Xl => 8,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Xs => "XS",
            Self::S => "S",
            Self::M => "M",
            Self::L => "L",
            Self::Xl => "XL",
        }
    }

    /// A size as people write it: `xs`, `M`, `small`, `extra large`…
    pub fn parse(text: &str) -> Option<Self> {
        let t: String = text
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .collect();
        match t.as_str() {
            "xs" | "extrasmall" | "tiny" => Some(Self::Xs),
            "s" | "small" => Some(Self::S),
            "m" | "medium" => Some(Self::M),
            "l" | "large" => Some(Self::L),
            "xl" | "extralarge" | "huge" => Some(Self::Xl),
            _ => None,
        }
    }
}

/// What kind of work a task is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskType {
    /// A large piece of work, split into sub-tasks.
    Epic,
    #[default]
    Feature,
    Bug,
    /// Upkeep: dependencies, tooling, clean-up.
    Chore,
    /// Something that exists, made better.
    Improvement,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    /// Markdown.
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub status: Status,
    #[serde(default, rename = "type")]
    pub kind: TaskType,
    /// The first of `service_ids`, kept for files and versions of AVA from before tasks had several services.
    #[serde(default)]
    pub service_id: Option<String>,
    /// The project services the task is about.
    #[serde(default)]
    pub service_ids: Vec<String>,
    /// `None` for a task on the board, else the task it belongs to.
    #[serde(default)]
    pub parent_id: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub created_at: u64,
    #[serde(default)]
    pub priority: Option<Priority>,
    /// The pull request that delivers the task, a URL: the first of `pull_requests`, kept for files and versions of AVA
    /// from before tasks had several.
    #[serde(default)]
    pub pull_request: Option<String>,
    /// Every pull request that delivers it, one per repository of a multi-repo session; empty in older files, where
    /// `pull_request` alone holds it.
    #[serde(default)]
    pub pull_requests: Vec<String>,
    /// The issue the task comes from, a URL.
    #[serde(default)]
    pub issue: Option<String>,
    /// The version that ships the task, as the project names its releases: `0.2.0`, `v1.4`…
    #[serde(default)]
    pub version: Option<String>,
    /// When it is due, `YYYY-MM-DD`.
    #[serde(default)]
    pub due: Option<String>,
    /// Off the board and the lists, kept to read again; its sub-tasks go with it.
    #[serde(default)]
    pub archived: bool,
    /// Free labels, as written: `bug`, `design`…
    #[serde(default)]
    pub tags: Vec<String>,
    /// The tasks that must be done first: this one requires them, they block it.
    #[serde(default)]
    pub blocked_by: Vec<String>,
    /// Who works on it, people and bots alike: `you`, the project's people (`assignees::Person::id`) and its team
    /// members (`bots::Member::id`).
    #[serde(default)]
    pub assignees: Vec<String>,
    /// The one team member of files from before `assignees`: read into them at start, never written.
    #[serde(default, skip_serializing)]
    pub assignee: Option<String>,
    /// The GitHub logins AVA has already assigned from the pull request: one removed since is not added back.
    #[serde(default)]
    pub github_people: Vec<String>,
    /// How big it is; a parent's sub-tasks add theirs on top, as points (`total_points`). Always written, `null` for
    /// none: a shared task whose `size` was never written takes it from an older AVA's estimate (`from_value`).
    #[serde(default)]
    pub size: Option<Size>,
    /// The time estimate of files and older AVAs from before sizes, in minutes: read into `size`, never written.
    #[serde(default, rename = "estimateMinutes", skip_serializing)]
    pub minutes: Option<u32>,
    /// The story points of files from before estimates were time: read into `size`, never written.
    #[serde(default, rename = "estimate", skip_serializing)]
    pub points: Option<u32>,
    /// Its number in the project, for its key (`STO-12`); 0 until numbered.
    #[serde(default)]
    pub number: u32,
    /// Its values of the project's properties (`properties.rs`). Always written, `{}` for none: a shared board sends a
    /// cleared value as such.
    #[serde(default)]
    pub properties: crate::properties::Values,
    /// The sprint it is planned into (`sprints.rs`). Always written, `null` for none: a shared board sends a cleared
    /// one as such.
    #[serde(default)]
    pub sprint_id: Option<String>,
    #[serde(default)]
    pub comments: Vec<Comment>,
    /// What happened to the task, oldest first: who changed what, from what to what.
    #[serde(default)]
    pub activity: Vec<Activity>,
    /// Fields this build does not know, written by a newer AVA or another branch's: kept as they are, so saving
    /// never drops them.
    #[serde(flatten)]
    pub extra: crate::store::Unknown,
}

/// Who acts on a task: the user in AVA, or an agent through the boards MCP server.
pub const YOU: &str = "you";
pub const AGENT: &str = "agent";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    /// `you` or `agent`.
    pub author: String,
    /// Markdown.
    pub body: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub at: u64,
    /// `you`, `agent` or `agent/claude` here; on a shared board, the GitHub login: `theo`, `theo/claude`.
    pub actor: String,
    /// `created`, `status`, `type`, `priority`, `title`, `version`, `due`, `pullRequest`, `issue`, `tags`, `assignees`
    /// (ids, comma-separated), `size` (XS to XL; `timeEstimate` in minutes and `estimate` in story points before),
    /// `archived`, `restored`, `commented`.
    pub action: String,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

/// A task keeps its last changes, not all of them.
const ACTIVITY_KEPT: usize = 200;

pub(crate) fn log(task: &mut Task, actor: &str, action: &str, from: Option<String>, to: Option<String>) {
    task.activity.push(Activity {
        at: now(),
        actor: actor.to_owned(),
        action: action.to_owned(),
        from,
        to,
    });
    if task.activity.len() > ACTIVITY_KEPT {
        let extra = task.activity.len() - ACTIVITY_KEPT;
        task.activity.drain(..extra);
    }
}

/// A value as the activity log writes it: its serde name (`inProgress`, `high`).
fn named<T: Serialize>(value: &T) -> Option<String> {
    match serde_json::to_value(value).ok()? {
        serde_json::Value::String(s) => Some(s),
        serde_json::Value::Null => None,
        other => Some(other.to_string()),
    }
}

/// Tags as kept: trimmed, without `#`, each once (case aside), in the order given.
fn clean_tags(tags: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim().trim_start_matches('#').trim().to_owned();
        if !tag.is_empty() && !out.iter().any(|t| t.eq_ignore_ascii_case(&tag)) {
            out.push(tag);
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Priority {
    Urgent,
    High,
    Medium,
    Low,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTask {
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) parent_id: Option<String>,
    #[serde(default)]
    pub(crate) status: Option<Status>,
    #[serde(default, rename = "type")]
    pub(crate) kind: Option<TaskType>,
    /// Defaults to the parent's service.
    #[serde(default)]
    pub(crate) service_id: Option<String>,
    #[serde(default)]
    pub(crate) priority: Option<Priority>,
    #[serde(default)]
    pub(crate) version: Option<String>,
    /// The creation dialog sends the whole task at once.
    #[serde(default)]
    pub(crate) description: Option<String>,
    /// Its own tags; a sub-task given none takes its parent's.
    #[serde(default)]
    pub(crate) tags: Vec<String>,
    /// Ids no one in the project has are dropped.
    #[serde(default)]
    pub(crate) assignees: Vec<String>,
    #[serde(default)]
    pub(crate) size: Option<Size>,
    /// A time estimate in minutes, from an older page: read as a size.
    #[serde(default)]
    pub(crate) estimate_minutes: Option<u32>,
    /// Its values of the project's properties; a sub-task given none takes its parent's.
    #[serde(default)]
    pub(crate) properties: crate::properties::Values,
    /// The sprint it is planned into; a sub-task given none takes its parent's.
    #[serde(default)]
    pub(crate) sprint_id: Option<String>,
    /// Who takes it when it starts in progress: `you` when none (see `staff`).
    #[serde(skip)]
    pub(crate) starter: Option<String>,
}

/// The editable fields of a task, all of them: the UI sends the task as it now is.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskFields {
    pub(crate) title: String,
    pub(crate) description: String,
    pub(crate) status: Status,
    /// Left out, it stays.
    #[serde(default, rename = "type")]
    pub(crate) kind: Option<TaskType>,
    pub(crate) service_id: Option<String>,
    /// Every service; when left out, `service_id` alone.
    #[serde(default)]
    pub(crate) service_ids: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) priority: Option<Priority>,
    #[serde(default)]
    pub(crate) pull_request: Option<String>,
    /// Every pull request; when left out, the task's, with `pull_request` as the first.
    #[serde(default)]
    pub(crate) pull_requests: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) issue: Option<String>,
    #[serde(default)]
    pub(crate) version: Option<String>,
    #[serde(default)]
    pub(crate) due: Option<String>,
    #[serde(default)]
    pub(crate) archived: bool,
    /// When left out, the tags stay.
    #[serde(default)]
    pub(crate) tags: Option<Vec<String>>,
    /// The tasks that block it; when left out, they stay.
    #[serde(default)]
    pub(crate) blocked_by: Option<Vec<String>>,
    /// Everyone on it, in order: left out, they stay; ids no one in the project has are dropped.
    #[serde(default)]
    pub(crate) assignees: Option<Vec<String>>,
    /// Left out, it stays; `null`, none.
    #[serde(default, deserialize_with = "given")]
    pub(crate) size: Option<Option<Size>>,
    /// Its values of the project's properties, all of them; left out, they stay.
    #[serde(default)]
    pub(crate) properties: Option<crate::properties::Values>,
    /// The sprint it is planned into: left out, it stays; `null`, none.
    #[serde(default, deserialize_with = "given")]
    pub(crate) sprint_id: Option<Option<String>>,
    /// Who takes it when it goes in progress with no one on it: `you` when none (see `staff`).
    #[serde(skip)]
    pub(crate) starter: Option<String>,
}

/// A field that was given, even as `null`: `Some(None)`, where a missing one stays `None`.
fn given<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> std::result::Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

impl TaskFields {
    /// The task's fields as they are now.
    pub(crate) fn of(task: &Task) -> Self {
        Self {
            title: task.title.clone(),
            description: task.description.clone(),
            status: task.status.clone(),
            kind: Some(task.kind),
            service_id: task.service_id.clone(),
            service_ids: Some(task.service_ids.clone()),
            priority: task.priority,
            pull_request: task.pull_request.clone(),
            pull_requests: None,
            issue: task.issue.clone(),
            version: task.version.clone(),
            due: task.due.clone(),
            archived: task.archived,
            tags: Some(task.tags.clone()),
            blocked_by: Some(task.blocked_by.clone()),
            assignees: Some(task.assignees.clone()),
            size: Some(task.size),
            properties: Some(task.properties.clone()),
            sprint_id: Some(task.sprint_id.clone()),
            starter: None,
        }
    }
}

/// The project, when its board may be written to: a shared board is read-only offline and for viewers.
fn find_board<'a>(data: &'a mut crate::store::Data, id: &str) -> Result<&'a mut Project> {
    let project = find(data, id)?;
    crate::sync::check_writable(project)?;
    Ok(project)
}

#[tauri::command]
pub fn create_task(store: State<'_, Store>, project_id: String, task: NewTask) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        create(project, task, now(), YOU)?;
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn update_task(
    store: State<'_, Store>,
    project_id: String,
    task_id: String,
    fields: TaskFields,
) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        update(project, &task_id, fields, YOU)?;
        Ok(project.clone())
    })
}

/// Drops a task in a board column, before `before_id`, or last when `None`.
#[tauri::command]
pub fn move_task(
    store: State<'_, Store>,
    project_id: String,
    task_id: String,
    status: Status,
    before_id: Option<String>,
) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        move_to(project, &task_id, status, before_id.as_deref(), YOU)?;
        Ok(project.clone())
    })
}

/// Adds a comment (Markdown) to a task.
#[tauri::command]
pub fn add_task_comment(store: State<'_, Store>, project_id: String, task_id: String, body: String) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        comment(project, &task_id, &body, YOU)?;
        Ok(project.clone())
    })
}

/// Removes one of the user's comments.
#[tauri::command]
pub fn delete_task_comment(
    store: State<'_, Store>,
    project_id: String,
    task_id: String,
    comment_id: String,
) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        let task = project
            .tasks
            .iter_mut()
            .find(|t| t.id == task_id)
            .ok_or_else(not_found)?;
        task.comments.retain(|c| c.id != comment_id);
        Ok(project.clone())
    })
}

pub(crate) fn comment(project: &mut Project, task_id: &str, body: &str, author: &str) -> Result<String> {
    let body = required(body.to_owned(), "comment")?;
    let task = project
        .tasks
        .iter_mut()
        .find(|t| t.id == task_id)
        .ok_or_else(not_found)?;
    let id = Uuid::new_v4().to_string();
    task.comments.push(Comment {
        id: id.clone(),
        author: author.to_owned(),
        body: body.trim().to_owned(),
        created_at: now(),
    });
    log(task, author, "commented", None, None);
    Ok(id)
}

/// Deletes a task and all its sub-tasks.
#[tauri::command]
pub fn delete_task(store: State<'_, Store>, project_id: String, task_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find_board(d, &project_id)?;
        delete(project, &task_id)?;
        Ok(project.clone())
    })
}

pub(crate) fn create(project: &mut Project, task: NewTask, created_at: u64, actor: &str) -> Result<()> {
    let title = required(task.title, "task title")?;
    let mut service_ids: Vec<String> = check_service(project, task.service_id)?.into_iter().collect();
    // A sub-task is about what its parent is about: its services and tags, unless it says otherwise.
    let mut tags = clean_tags(task.tags);
    let mut properties = crate::properties::checked(project, task.properties)?;
    let mut sprint_id = crate::sprints::checked(project, task.sprint_id)?;
    if let Some(parent_id) = &task.parent_id {
        let parent = project
            .tasks
            .iter()
            .find(|t| &t.id == parent_id)
            .ok_or_else(not_found)?;
        if depth(&project.tasks, parent_id) >= MAX_DEPTH {
            return Err(format!("Sub-tasks go {MAX_DEPTH} levels deep at most."));
        }
        if service_ids.is_empty() {
            service_ids.clone_from(&parent.service_ids);
        }
        if tags.is_empty() {
            tags.clone_from(&parent.tags);
        }
        if properties.is_empty() {
            properties = crate::properties::known(project, &parent.properties);
        }
        if sprint_id.is_none() {
            // Unless its parent's sprint is closed, or sprints are off.
            sprint_id = crate::sprints::checked(project, parent.sprint_id.clone()).unwrap_or_default();
        }
    }
    let status = match task.status {
        Some(status) => workflow::checked(project, status, None)?,
        None => workflow::first(project, workflow::Category::Todo),
    };
    let mut assignees = known_assignees(project, task.assignees);
    staff(
        workflow::is_start(project, &status),
        &mut assignees,
        &starter(project, task.starter),
    );
    project.tasks.push(Task {
        extra: Default::default(),
        id: Uuid::new_v4().to_string(),
        title,
        description: task.description.unwrap_or_default(),
        status,
        kind: task.kind.unwrap_or_default(),
        service_id: service_ids.first().cloned(),
        service_ids,
        parent_id: task.parent_id,
        created_at,
        priority: task.priority,
        pull_request: None,
        pull_requests: Vec::new(),
        issue: None,
        version: task.version.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()),
        due: None,
        archived: false,
        tags,
        blocked_by: Vec::new(),
        assignees,
        assignee: None,
        github_people: Vec::new(),
        size: task
            .size
            .or_else(|| task.estimate_minutes.filter(|m| *m > 0).map(Size::of_minutes)),
        minutes: None,
        points: None,
        number: {
            project.task_seq += 1;
            project.task_seq
        },
        properties,
        sprint_id,
        comments: Vec::new(),
        activity: vec![Activity {
            at: created_at,
            actor: actor.to_owned(),
            action: "created".into(),
            from: None,
            to: None,
        }],
    });
    Ok(())
}

pub(crate) fn update(project: &mut Project, id: &str, fields: TaskFields, actor: &str) -> Result<()> {
    let title = required(fields.title, "task title")?;
    let mut service_ids = Vec::new();
    for id in fields
        .service_ids
        .unwrap_or_else(|| fields.service_id.into_iter().collect())
    {
        if let Some(id) = check_service(project, Some(id))?
            && !service_ids.contains(&id)
        {
            service_ids.push(id);
        }
    }
    let archived = fields.archived;
    let pull_request = link(fields.pull_request)?;
    let given = match fields.pull_requests {
        Some(list) => Some(
            list.into_iter()
                .map(|u| link(Some(u)))
                .collect::<Result<Vec<_>>>()?
                .into_iter()
                .flatten()
                .collect(),
        ),
        None => None,
    };
    let before = project.tasks.iter().find(|t| t.id == id).ok_or_else(not_found)?.pulls();
    let pull_requests = pull_list(given.unwrap_or(before), pull_request.as_deref());
    let pull_request = pull_requests.first().cloned();
    let issue = link(fields.issue)?;
    let current = project.tasks.iter().find(|t| t.id == id).map(|t| t.status.clone());
    let status = workflow::checked(project, fields.status, current.as_ref())?;
    let starting = workflow::is_start(project, &status);
    let mut version = fields.version.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    if workflow::is_done(project, &status) {
        version = version.map(|v| stable(&v));
    }
    let due = day(fields.due)?;
    let blocked_by = match fields.blocked_by {
        Some(ids) => blockers(project, id, ids)?,
        None => project
            .tasks
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.blocked_by.clone())
            .unwrap_or_default(),
    };
    let titles = |ids: &[String]| -> Option<String> {
        let names: Vec<&str> = ids
            .iter()
            .filter_map(|b| project.tasks.iter().find(|t| &t.id == b).map(|t| t.title.as_str()))
            .collect();
        Some(names.join(", ")).filter(|n| !n.is_empty())
    };
    let blockers_before = titles(
        &project
            .tasks
            .iter()
            .find(|t| t.id == id)
            .ok_or_else(not_found)?
            .blocked_by,
    );
    let blockers_after = titles(&blocked_by);
    let assignees = fields.assignees.map(|list| known_assignees(project, list));
    let properties = fields
        .properties
        .map(|values| {
            let current = project
                .tasks
                .iter()
                .find(|t| t.id == id)
                .map(|t| t.properties.clone())
                .unwrap_or_default();
            crate::properties::checked_over(project, values, &current)
        })
        .transpose()?;
    // Each property that changed, in words, for the activity log.
    let property_changes: Vec<(Option<String>, Option<String>)> = match &properties {
        Some(after) => {
            let before = project
                .tasks
                .iter()
                .find(|t| t.id == id)
                .map(|t| crate::properties::known(project, &t.properties))
                .unwrap_or_default();
            project
                .properties
                .iter()
                .filter(|p| before.get(&p.id) != after.get(&p.id))
                .map(|p| {
                    (
                        crate::properties::in_words(project, &p.id, &before),
                        crate::properties::in_words(project, &p.id, after),
                    )
                })
                .collect()
        }
        None => Vec::new(),
    };
    // A sprint is checked when it changes: a task of a closed sprint keeps it through other edits.
    let current_sprint = project
        .tasks
        .iter()
        .find(|t| t.id == id)
        .and_then(|t| t.sprint_id.clone());
    let sprint_id = match fields.sprint_id {
        Some(given) if given != current_sprint => crate::sprints::checked(project, given)?,
        _ => current_sprint.clone(),
    };
    let sprint_change = (sprint_id != current_sprint).then(|| {
        (
            crate::sprints::name_of(project, current_sprint.as_deref()),
            crate::sprints::name_of(project, sprint_id.as_deref()),
        )
    });
    let starter = starter(project, fields.starter);
    let task = project.tasks.iter_mut().find(|t| t.id == id).ok_or_else(not_found)?;
    let size = fields.size.unwrap_or(task.size);
    let tags = fields.tags.map_or_else(|| task.tags.clone(), clean_tags);
    let mut assignees = assignees.unwrap_or_else(|| task.assignees.clone());
    staff(starting, &mut assignees, &starter);
    let kind = fields.kind.unwrap_or(task.kind);
    let archiving = task.archived != archived;
    // What changed, for the activity log; the description and services are left out.
    let mut changes: Vec<(&str, Option<String>, Option<String>)> = vec![];
    let mut differs = |action: &'static str, from: Option<String>, to: Option<String>| {
        if from != to {
            changes.push((action, from, to));
        }
    };
    differs("title", Some(task.title.clone()), Some(title.clone()));
    differs("status", named(&task.status), named(&status));
    differs("type", named(&task.kind), named(&kind));
    differs(
        "priority",
        task.priority.as_ref().and_then(named),
        fields.priority.as_ref().and_then(named),
    );
    differs("version", task.version.clone(), version.clone());
    differs("due", task.due.clone(), due.clone());
    differs("pullRequest", task.pull_request.clone(), pull_request.clone());
    differs("issue", task.issue.clone(), issue.clone());
    differs(
        "tags",
        Some(task.tags.join(", ")).filter(|t| !t.is_empty()),
        Some(tags.join(", ")).filter(|t| !t.is_empty()),
    );
    differs("blockedBy", blockers_before, blockers_after);
    differs(
        "assignees",
        Some(task.assignees.join(",")).filter(|a| !a.is_empty()),
        Some(assignees.join(",")).filter(|a| !a.is_empty()),
    );
    differs(
        "size",
        task.size.map(|s| s.label().to_owned()),
        size.map(|s| s.label().to_owned()),
    );
    // `Project: ODP` to `Project: ODP, DAE`; the name is in `from` when the value goes.
    for (from, to) in property_changes {
        changes.push(("property", from, to));
    }
    if let Some((from, to)) = sprint_change {
        changes.push(("sprint", from, to));
    }
    if archiving {
        changes.push((if archived { "archived" } else { "restored" }, None, None));
    }
    for (action, from, to) in changes {
        log(task, actor, action, from, to);
    }
    task.archived = archived;
    task.title = title;
    task.description = fields.description.trim().to_owned();
    task.status = status;
    task.kind = kind;
    task.service_id = service_ids.first().cloned();
    task.service_ids = service_ids;
    task.priority = fields.priority;
    task.pull_request = pull_request;
    task.pull_requests = pull_requests;
    task.issue = issue;
    task.version = version;
    task.due = due;
    task.tags = tags;
    task.blocked_by = blocked_by;
    task.assignees = assignees;
    task.size = size;
    if let Some(properties) = properties {
        task.properties = properties;
    }
    task.sprint_id = sprint_id;
    if archiving {
        let family = descendants(project, id);
        for sub in project.tasks.iter_mut().filter(|t| family.contains(&t.id)) {
            sub.archived = archived;
        }
    }
    Ok(())
}

/// The rule of the board: a task in the column work starts in (`workflow::start`, in progress by default) always has
/// someone on it. One with no one gets `who`; whoever is on it stays. Whether `who` was added.
pub(crate) fn staff(starting: bool, assignees: &mut Vec<String>, who: &str) -> bool {
    let empty = starting && assignees.is_empty();
    if empty {
        assignees.push(who.to_owned());
    }
    empty
}

/// Who takes a task that starts with no one on it: the one asked for when someone in the project is, else `you`.
fn starter(project: &Project, asked: Option<String>) -> String {
    known_assignees(project, asked.into_iter().collect())
        .pop()
        .unwrap_or_else(|| YOU.to_owned())
}

/// The assignees given that someone in the project is: `you`, a team member or one of its people; each once.
fn known_assignees(project: &Project, list: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for id in list {
        let id = id.trim().to_owned();
        let known = id == YOU
            || project.team.members.iter().any(|m| m.id == id)
            || project.team.people.iter().any(|p| p.id == id);
        if known && !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

/// The list of pull requests with `first` as its first: the first one changed to it (it is what the one-link field
/// edits), added when there was none, taken off when `None`. Each link once.
pub(crate) fn pull_list(mut list: Vec<String>, first: Option<&str>) -> Vec<String> {
    match first {
        Some(url) if list.first().map(String::as_str) != Some(url) => {
            if list.is_empty() {
                list.push(url.to_owned());
            } else {
                list[0] = url.to_owned();
            }
        }
        Some(_) => {}
        None if !list.is_empty() => {
            list.remove(0);
        }
        None => {}
    }
    let mut out: Vec<String> = Vec::new();
    for url in list {
        if !out.contains(&url) {
            out.push(url);
        }
    }
    out
}

/// A link of a task: a web address, or none when empty.
fn link(value: Option<String>) -> Result<Option<String>> {
    match value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()) {
        Some(url) if url.starts_with("https://") || url.starts_with("http://") => Ok(Some(url)),
        Some(_) => Err("A link starts with https://.".into()),
        None => Ok(None),
    }
}

pub(crate) fn move_to(
    project: &mut Project,
    id: &str,
    status: Status,
    before: Option<&str>,
    actor: &str,
) -> Result<()> {
    let from = project.tasks.iter().position(|t| t.id == id).ok_or_else(not_found)?;
    let status = workflow::checked(project, status, Some(&project.tasks[from].status))?;
    let (done, starting) = (
        workflow::is_done(project, &status),
        workflow::is_start(project, &status),
    );
    let mut task = project.tasks.remove(from);
    if task.status != status {
        let was = named(&task.status);
        log(&mut task, actor, "status", was, named(&status));
    }
    if done
        && let Some(version) = task.version.clone()
        && stable(&version) != version
    {
        log(
            &mut task,
            actor,
            "version",
            Some(version.clone()),
            Some(stable(&version)),
        );
        task.version = Some(stable(&version));
    }
    task.status = status;
    if staff(starting, &mut task.assignees, YOU) {
        log(&mut task, actor, "assignees", None, Some(YOU.to_owned()));
    }
    let to = match before {
        Some(before) => project
            .tasks
            .iter()
            .position(|t| t.id == before)
            .ok_or_else(not_found)?,
        None => project.tasks.len(),
    };
    project.tasks.insert(to, task);
    Ok(())
}

pub(crate) fn delete(project: &mut Project, id: &str) -> Result<()> {
    if !project.tasks.iter().any(|t| t.id == id) {
        return Err(not_found());
    }
    let mut doomed = descendants(project, id);
    doomed.push(id.to_owned());
    project.tasks.retain(|t| !doomed.contains(&t.id));
    // What they blocked is free of them.
    for task in &mut project.tasks {
        task.blocked_by.retain(|b| !doomed.contains(b));
    }
    Ok(())
}

/// Moves a task under another (`Some`) or onto the board (`None`), with its sub-tasks: never under itself or one of
/// its own, never deeper than `MAX_DEPTH`.
pub(crate) fn reparent(project: &mut Project, id: &str, parent: Option<String>, actor: &str) -> Result<()> {
    if !project.tasks.iter().any(|t| t.id == id) {
        return Err(not_found());
    }
    let parent = parent.filter(|p| !p.trim().is_empty());
    let family = descendants(project, id);
    if let Some(parent) = &parent {
        if parent == id || family.contains(parent) {
            return Err("A task cannot go under itself or one of its sub-tasks.".into());
        }
        if !project.tasks.iter().any(|t| &t.id == parent) {
            return Err("No task has this parent id.".into());
        }
        // How deep the moved task's own sub-tasks go below it.
        let below = family
            .iter()
            .map(|f| depth(&project.tasks, f) - depth(&project.tasks, id))
            .max()
            .unwrap_or(0);
        if depth(&project.tasks, parent) + 1 + below > MAX_DEPTH {
            return Err(format!("Sub-tasks go {MAX_DEPTH} levels deep at most."));
        }
    }
    let titles: Vec<Option<String>> = [
        project
            .tasks
            .iter()
            .find(|t| t.id == id)
            .and_then(|t| t.parent_id.clone()),
        parent.clone(),
    ]
    .iter()
    .map(|p| {
        p.as_ref()
            .and_then(|p| project.tasks.iter().find(|t| &t.id == p).map(|t| t.title.clone()))
    })
    .collect();
    let task = project.tasks.iter_mut().find(|t| t.id == id).ok_or_else(not_found)?;
    if task.parent_id != parent {
        task.parent_id = parent;
        log(task, actor, "parent", titles[0].clone(), titles[1].clone());
    }
    Ok(())
}

/// The tasks that block `id`, checked: on the board, not itself, and no loop (a task waiting on itself through others).
fn blockers(project: &Project, id: &str, ids: Vec<String>) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for blocker in ids {
        if blocker == id {
            return Err("A task cannot block itself.".into());
        }
        if !project.tasks.iter().any(|t| t.id == blocker) {
            return Err(not_found());
        }
        if waits_on(project, &blocker, id) {
            return Err("That task already waits on this one: they would block each other.".into());
        }
        if !out.contains(&blocker) {
            out.push(blocker);
        }
    }
    Ok(out)
}

/// Whether `task` waits on `other`, directly or through the tasks it waits on.
fn waits_on(project: &Project, task: &str, other: &str) -> bool {
    let mut seen: Vec<&str> = Vec::new();
    let mut todo = vec![task];
    while let Some(next) = todo.pop() {
        if seen.contains(&next) {
            continue;
        }
        seen.push(next);
        let Some(t) = project.tasks.iter().find(|t| t.id == next) else {
            continue;
        };
        for b in &t.blocked_by {
            if b == other {
                return true;
            }
            todo.push(b);
        }
    }
    false
}

/// A duration as people write it, in minutes: `2h`, `1h30`, `1h 30m`, `45m`, or hours alone (`1.5`, `1,5`).
pub(crate) fn duration(text: &str) -> Option<u32> {
    let text = text.trim().to_ascii_lowercase().replace(',', ".").replace(' ', "");
    if text.is_empty() {
        return None;
    }
    let minutes = if let Ok(hours) = text.parse::<f64>() {
        (hours.is_finite() && hours >= 0.0).then(|| (hours * 60.0).round())?
    } else if let Some((hours, rest)) = text.split_once('h') {
        let hours: f64 = if hours.is_empty() { 0.0 } else { hours.parse().ok()? };
        let rest = rest
            .strip_suffix("min")
            .or_else(|| rest.strip_suffix('m'))
            .unwrap_or(rest);
        let minutes: f64 = if rest.is_empty() { 0.0 } else { rest.parse().ok()? };
        (hours >= 0.0 && minutes >= 0.0).then(|| (hours * 60.0 + minutes).round())?
    } else {
        let minutes: f64 = text
            .strip_suffix("min")
            .or_else(|| text.strip_suffix('m'))?
            .parse()
            .ok()?;
        (minutes >= 0.0).then(|| minutes.round())?
    };
    (minutes <= f64::from(MAX_ESTIMATE)).then_some(minutes as u32)
}

/// A task's size with its sub-tasks', at every depth, done ones included, as points (`Size::points`): `None` when none
/// has a size. Archived sub-tasks are left out.
pub(crate) fn total_points(project: &Project, id: &str) -> Option<u32> {
    let mut ids = descendants(project, id);
    ids.push(id.to_owned());
    project
        .tasks
        .iter()
        .filter(|t| ids.contains(&t.id) && (t.id == id || !t.archived))
        .filter_map(|t| t.size.map(Size::points))
        .reduce(|a, b| a.saturating_add(b))
}

impl Task {
    /// Every pull request of the task: its list, or the one link of an older file. The one link wins as the first,
    /// as it does when edited: a version of AVA from before the list (a teammate's, on a shared board) changes only it.
    pub(crate) fn pulls(&self) -> Vec<String> {
        pull_list(self.pull_requests.clone(), self.pull_request.as_deref())
    }

    /// The size of a task from before sizes: its time estimate, or its story points (an hour each), once. Whatever
    /// it had is dropped.
    pub(crate) fn settle_size(&mut self) {
        let minutes = self.minutes.take();
        let points = self.points.take();
        if self.size.is_none() {
            self.size = minutes
                .or_else(|| points.map(|p| p.min(MAX_ESTIMATE / 60) * 60))
                .map(Size::of_minutes);
        }
    }
}

/// A task as JSON from elsewhere (a shared board's server): one that was never given a `size` takes it from the time
/// estimate an older AVA wrote (`estimateMinutes`). Once a `size` is written, even `null`, the old estimate is
/// ignored: an older AVA's edits to it no longer change the size.
pub(crate) fn from_value(value: &serde_json::Value) -> Option<Task> {
    let mut task: Task = serde_json::from_value(value.clone()).ok()?;
    if value.get("size").is_some() {
        task.minutes = None;
        task.points = None;
    } else {
        task.settle_size();
    }
    Some(task)
}

/// The tasks blocking `task` that are not done yet.
pub(crate) fn open_blockers<'a>(project: &'a Project, task: &Task) -> Vec<&'a Task> {
    task.blocked_by
        .iter()
        .filter_map(|b| project.tasks.iter().find(|t| &t.id == b))
        .filter(|t| !workflow::is_done(project, &t.status) && !t.archived)
        .collect()
}

/// The ids of a task's sub-tasks, theirs, and so on.
fn descendants(project: &Project, id: &str) -> Vec<String> {
    let mut found = vec![id.to_owned()];
    // Parents come before their sub-tasks in `found`, so one pass per level finds every descendant.
    let mut i = 0;
    while i < found.len() {
        let children = project
            .tasks
            .iter()
            .filter(|t| t.parent_id.as_ref() == Some(&found[i]))
            .map(|t| t.id.clone())
            .collect::<Vec<_>>();
        found.extend(children);
        i += 1;
    }
    found.remove(0);
    found
}

/// 0 for a task on the board, 1 for its sub-tasks, and so on.
fn depth(tasks: &[Task], id: &str) -> usize {
    let mut depth = 0;
    let mut current = tasks.iter().find(|t| t.id == id);
    while let Some(parent_id) = current.and_then(|t| t.parent_id.as_deref()) {
        depth += 1;
        current = tasks.iter().find(|t| t.id == parent_id);
    }
    depth
}

/// An empty id means no service.
/// Files from before tasks had several services: their one service becomes the list.
/// A done task ships in a stable release: `0.4.0-exp.3` and `v1.2.0-rc.1` become `0.4.0` and `v1.2.0`, the versions
/// that stay on GitHub once their pre-releases are removed.
pub(crate) fn stable(version: &str) -> String {
    match version.split_once('-') {
        Some((core, _))
            if core
                .trim_start_matches('v')
                .split('.')
                .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) =>
        {
            core.to_owned()
        }
        _ => version.to_owned(),
    }
}

pub(crate) fn migrate(data: &mut crate::store::Data) {
    for project in &mut data.projects {
        let done: Vec<Status> = workflow::columns(project)
            .iter()
            .filter(|c| c.category == workflow::Category::Done)
            .map(|c| Status::new(c.id.clone()))
            .collect();
        for task in project.tasks.iter_mut().filter(|t| done.contains(&t.status)) {
            if let Some(version) = &task.version {
                task.version = Some(stable(version));
            }
        }
    }
    for task in data.projects.iter_mut().flat_map(|p| p.tasks.iter_mut()) {
        if task.service_ids.is_empty()
            && let Some(id) = &task.service_id
        {
            task.service_ids.push(id.clone());
        }
        // Files from before sizes: a time estimate (or a story point, an hour) becomes a size.
        task.settle_size();
        // Files from before a task had several assignees: its one member becomes the first.
        if let Some(member) = task.assignee.take()
            && !task.assignees.contains(&member)
        {
            task.assignees.insert(0, member);
        }
    }
    for project in &mut data.projects {
        number_tasks(project);
        // Files from before the rule: a task in progress with no one on it is the user's. A shared board's assignees
        // are each member's own, and who started those tasks is not known here: they stay as they are.
        if project.shared.is_none() {
            let start = workflow::start(project);
            for task in &mut project.tasks {
                staff(task.status == start, &mut task.assignees, YOU);
            }
        }
    }
}

/// The key a project gets from its name: the first three ASCII letters of its first word, upper-case.
pub(crate) fn key_from(name: &str) -> String {
    let key: String = name
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .chars()
        .filter(char::is_ascii_alphabetic)
        .take(3)
        .collect::<String>()
        .to_ascii_uppercase();
    if key.is_empty() { "TSK".to_owned() } else { key }
}

/// Files from before task keys: gives the project a key and numbers its tasks in the order they were created.
fn number_tasks(project: &mut Project) {
    if project.key.is_empty() {
        project.key = key_from(&project.name);
    }
    let mut seq = project
        .task_seq
        .max(project.tasks.iter().map(|t| t.number).max().unwrap_or(0));
    let mut unnumbered: Vec<usize> = (0..project.tasks.len())
        .filter(|&i| project.tasks[i].number == 0)
        .collect();
    unnumbered.sort_by_key(|&i| project.tasks[i].created_at);
    for i in unnumbered {
        seq += 1;
        project.tasks[i].number = seq;
    }
    project.task_seq = seq;
}

/// A task from what an agent wrote: its id, its key (`STO-12`) or its number (`12`).
pub(crate) fn task_id(project: &Project, given: &str) -> Option<String> {
    let given = given.trim();
    if let Some(task) = project.tasks.iter().find(|t| t.id == given) {
        return Some(task.id.clone());
    }
    let number = match given.rsplit_once('-') {
        Some((key, n)) if key.eq_ignore_ascii_case(&project.key) => n,
        Some(_) => return None,
        None => given,
    };
    let number: u32 = number.parse().ok()?;
    project.tasks.iter().find(|t| t.number == number).map(|t| t.id.clone())
}

/// The task's key: `STO-12`.
pub(crate) fn key_of(project: &Project, task: &Task) -> String {
    format!("{}-{}", project.key, task.number)
}

/// The items of the description's Markdown task list, done and in all.
pub(crate) fn checklist(description: &str) -> (u32, u32) {
    let (mut done, mut total) = (0, 0);
    for line in description.lines() {
        let line = line.trim_start();
        let Some(rest) = line.strip_prefix(['-', '*', '+']).and_then(|r| r.strip_prefix(' ')) else {
            continue;
        };
        let bytes = rest.as_bytes();
        if bytes.len() >= 4 && bytes[0] == b'[' && bytes[2] == b']' && bytes[3] == b' ' {
            match bytes[1] {
                b' ' => total += 1,
                b'x' | b'X' => {
                    total += 1;
                    done += 1;
                }
                _ => {}
            }
        }
    }
    (done, total)
}

/// The most tasks a column should hold, when the project sets one (`board.wipLimits` in its settings).
pub(crate) fn wip_limit(project: &Project, status: &Status) -> Option<u32> {
    let limit = project
        .settings
        .get("board.wipLimits")?
        .get(status.as_str())?
        .as_u64()?;
    u32::try_from(limit).ok().filter(|n| *n > 0)
}

/// The board tasks in the column, archived ones and sub-tasks apart.
pub(crate) fn in_column(project: &Project, status: &Status) -> usize {
    project
        .tasks
        .iter()
        .filter(|t| !t.archived && t.status == *status)
        .count()
}

fn check_service(project: &Project, id: Option<String>) -> Result<Option<String>> {
    match id.filter(|id| !id.is_empty()) {
        Some(id) if !project.services.iter().any(|s| s.id == id) => Err(not_found()),
        id => Ok(id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_keeps_how_it_shows_sub_tasks_and_an_old_one_loads() {
        let old: TaskView = serde_json::from_str(r#"{"id":"v1","name":"Mine","layout":"board","filter":{}}"#).unwrap();
        assert_eq!(old.sub_tasks, None);
        let view: TaskView = serde_json::from_str(
            r#"{"id":"v2","name":"Epic","layout":"list","filter":{"parents":["t1"]},"subTasks":"nested"}"#,
        )
        .unwrap();
        assert_eq!(view.sub_tasks.as_deref(), Some("nested"));
        let back = serde_json::to_value(&view).unwrap();
        assert_eq!(back["subTasks"], "nested");
        assert_eq!(back["filter"]["parents"][0], "t1");
    }

    #[test]
    fn keeps_every_pull_request_with_the_first_in_the_old_field() {
        let (a, b, c) = (
            "https://github.com/h/core/pull/1",
            "https://github.com/h/api/pull/2",
            "https://x/3",
        );
        let list = |l: &[&str]| l.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(pull_list(Vec::new(), Some(a)), list(&[a]));
        assert_eq!(pull_list(list(&[a, b]), Some(a)), list(&[a, b]));
        // The one-link field edits the first.
        assert_eq!(pull_list(list(&[a, b]), Some(c)), list(&[c, b]));
        assert_eq!(pull_list(list(&[a, b]), None), list(&[b]));
        assert_eq!(pull_list(list(&[a, b, a]), Some(a)), list(&[a, b]));
        // An older file: the one link is the list.
        let mut task: Task = serde_json::from_str(&format!(
            r#"{{"id":"t","title":"T","status":"todo","createdAt":1,"pullRequest":"{a}"}}"#
        ))
        .unwrap();
        assert_eq!(task.pulls(), list(&[a]));
        task.pull_requests = list(&[a, b]);
        assert_eq!(task.pulls(), list(&[a, b]));
        // An older version changed the one link only: it is the first.
        task.pull_request = Some(c.to_owned());
        assert_eq!(task.pulls(), list(&[c, b]));
        task.pull_request = None;
        assert_eq!(task.pulls(), list(&[b]));
    }

    #[test]
    fn done_tasks_take_the_stable_version() {
        assert_eq!(stable("0.4.0-exp.3"), "0.4.0");
        assert_eq!(stable("v1.2.0-rc.1"), "v1.2.0");
        assert_eq!(stable("0.4.0"), "0.4.0");
        assert_eq!(stable("next-release"), "next-release");
        let mut p = project();
        let id = add(&mut p, "Ship it", None, None).unwrap();
        p.tasks[0].version = Some("0.4.0-exp.3".into());
        move_to(&mut p, &id, Status::DONE, None, "user").unwrap();
        let task = p.tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(task.version.as_deref(), Some("0.4.0"));
    }

    #[test]
    fn logs_who_changed_what_and_keeps_comments() {
        let mut p = project();
        let id = add(&mut p, "Ship it", None, None).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.status = Status::IN_PROGRESS;
        fields.tags = Some(vec![" #bug".into(), "Bug".into(), "ui".into()]);
        update(&mut p, &id, fields, AGENT).unwrap();
        // Saving again without a change logs nothing.
        let same = TaskFields::of(&p.tasks[0]);
        update(&mut p, &id, same, YOU).unwrap();
        comment(&mut p, &id, "Looks done", YOU).unwrap();
        let task = &p.tasks[0];
        assert_eq!(task.tags, ["bug", "ui"]);
        let log: Vec<(&str, &str, Option<&str>)> = task
            .activity
            .iter()
            .map(|a| (a.actor.as_str(), a.action.as_str(), a.to.as_deref()))
            .collect();
        assert_eq!(
            log,
            [
                (YOU, "created", None),
                (AGENT, "status", Some("inProgress")),
                (AGENT, "tags", Some("bug, ui")),
                (AGENT, "assignees", Some(YOU)),
                (YOU, "commented", None),
            ]
        );
        assert_eq!(task.comments[0].body, "Looks done");
    }

    #[test]
    fn sizes_are_kept_and_cleared() {
        let mut p = project();
        let id = add(&mut p, "Size it", None, None).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.size = Some(Some(Size::M));
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].size, Some(Size::M));
        // Left out, it stays.
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.size = None;
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].size, Some(Size::M));
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.size = Some(None);
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].size, None);
        let log: Vec<(&str, Option<&str>)> = p.tasks[0]
            .activity
            .iter()
            .map(|a| (a.action.as_str(), a.to.as_deref()))
            .collect();
        assert_eq!(log, [("created", None), ("size", Some("M")), ("size", None)]);
        // The UI and agents write it as XS to XL.
        let fields: TaskFields =
            serde_json::from_str(r#"{"title":"T","description":"","status":"todo","serviceId":null,"size":"XL"}"#)
                .unwrap();
        assert_eq!(fields.size, Some(Some(Size::Xl)));
    }

    #[test]
    fn sizes_read_as_people_write_them() {
        assert_eq!(Size::parse("xs"), Some(Size::Xs));
        assert_eq!(Size::parse(" M "), Some(Size::M));
        assert_eq!(Size::parse("Extra-large"), Some(Size::Xl));
        assert_eq!(Size::parse("small"), Some(Size::S));
        assert_eq!(Size::parse("2h"), None);
        let sizes: Vec<Size> = [30, 31, 120, 121, 480, 481, 1440, 1441]
            .into_iter()
            .map(Size::of_minutes)
            .collect();
        assert_eq!(
            sizes,
            [Size::Xs, Size::S, Size::S, Size::M, Size::M, Size::L, Size::L, Size::Xl]
        );
    }

    #[test]
    fn parents_add_up_their_sub_tasks_sizes_as_points() {
        let mut p = project();
        let epic = add(&mut p, "Epic", None, None).unwrap();
        let sub = add(&mut p, "Sub", Some(&epic), None).unwrap();
        let deep = add(&mut p, "Deep", Some(&sub), None).unwrap();
        let other = add(&mut p, "Other", None, None).unwrap();
        assert_eq!(total_points(&p, &epic), None);
        let set =
            |p: &mut Project, id: &str, size: Size| p.tasks.iter_mut().find(|t| t.id == id).unwrap().size = Some(size);
        set(&mut p, &sub, Size::S);
        set(&mut p, &deep, Size::Xs);
        set(&mut p, &other, Size::Xl);
        // No size of its own: the roll-up alone.
        assert_eq!(total_points(&p, &epic), Some(3));
        set(&mut p, &epic, Size::L);
        // Done sub-tasks still count.
        p.tasks.iter_mut().find(|t| t.id == deep).unwrap().status = Status::DONE;
        assert_eq!(total_points(&p, &epic), Some(8));
        assert_eq!(total_points(&p, &sub), Some(3));
    }

    #[test]
    fn sub_tasks_take_their_parents_tags_and_services_unless_given() {
        let mut p = project();
        p.services
            .push(serde_json::from_str(r#"{"id":"s1","name":"web","createdAt":1}"#).unwrap());
        let parent = add(&mut p, "Parent", None, Some("s1")).unwrap();
        p.tasks[0].tags = vec!["payments".into()];
        let sub = add(&mut p, "Sub", Some(&parent), None).unwrap();
        let task = p.tasks.iter().find(|t| t.id == sub).unwrap();
        assert_eq!(task.tags, ["payments"]);
        assert_eq!(task.service_ids, ["s1"]);
        let own = NewTask {
            title: "Own".into(),
            parent_id: Some(parent),
            tags: vec!["design".into()],
            ..Default::default()
        };
        create(&mut p, own, 1, YOU).unwrap();
        assert_eq!(p.tasks.last().unwrap().tags, ["design"]);
    }

    #[test]
    fn reads_durations_as_people_write_them() {
        assert_eq!(duration("2h"), Some(120));
        assert_eq!(duration("1h30"), Some(90));
        assert_eq!(duration("1h 30m"), Some(90));
        assert_eq!(duration("45m"), Some(45));
        assert_eq!(duration("1.5"), Some(90));
        assert_eq!(duration("1,25"), Some(75));
        assert_eq!(duration("0"), Some(0));
        assert_eq!(duration("soon"), None);
        assert_eq!(duration("-2h"), None);
        assert_eq!(duration("5000h"), None);
    }

    #[test]
    fn time_estimates_and_story_points_become_sizes() {
        let mut data: crate::store::Data = serde_json::from_str(
            r#"{"projects":[{"id":"p","name":"P","createdAt":1,"tasks":[
                {"id":"t","title":"T","createdAt":1,"estimate":5},
                {"id":"u","title":"U","createdAt":1,"estimateMinutes":90},
                {"id":"v","title":"V","createdAt":1,"estimateMinutes":2000},
                {"id":"w","title":"W","createdAt":1}]}]}"#,
        )
        .unwrap();
        migrate(&mut data);
        let sizes: Vec<Option<Size>> = data.projects[0].tasks.iter().map(|t| t.size).collect();
        assert_eq!(sizes, [Some(Size::M), Some(Size::S), Some(Size::Xl), None]);
        let saved = serde_json::to_value(&data.projects[0].tasks[0]).unwrap();
        assert_eq!(saved["size"], "M");
        assert!(saved.get("estimate").is_none());
        assert!(saved.get("estimateMinutes").is_none());
        assert!(serde_json::to_value(&data.projects[0].tasks[3]).unwrap()["size"].is_null());
    }

    #[test]
    fn an_older_avas_estimate_sizes_a_shared_task_only_until_it_has_a_size() {
        let old = serde_json::json!({"id":"t","title":"T","createdAt":1,"estimateMinutes":600});
        assert_eq!(from_value(&old).unwrap().size, Some(Size::L));
        // Sized here, then an older AVA changes its estimate: the size stays.
        let sized = serde_json::json!({"id":"t","title":"T","createdAt":1,"estimateMinutes":20,"size":"M"});
        assert_eq!(from_value(&sized).unwrap().size, Some(Size::M));
        // Cleared here: it stays cleared.
        let cleared = serde_json::json!({"id":"t","title":"T","createdAt":1,"estimateMinutes":20,"size":null});
        assert_eq!(from_value(&cleared).unwrap().size, None);
        let written = serde_json::to_value(from_value(&old).unwrap()).unwrap();
        assert!(written.get("estimateMinutes").is_none());
    }

    #[test]
    fn numbers_tasks_and_finds_them_by_key() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"Halden store","createdAt":1,"tasks":[
                {"id":"b","title":"B","createdAt":20,"serviceIds":[]},
                {"id":"a","title":"A","createdAt":10,"serviceIds":[]}]}"#,
        )
        .unwrap();
        number_tasks(&mut p);
        assert_eq!(p.key, "HAL");
        assert_eq!(p.task_seq, 2);
        assert_eq!(key_of(&p, &p.tasks[1]), "HAL-1");
        assert_eq!(task_id(&p, "hal-2").as_deref(), Some("b"));
        assert_eq!(task_id(&p, "1").as_deref(), Some("a"));
        assert_eq!(task_id(&p, "b").as_deref(), Some("b"));
        assert_eq!(task_id(&p, "XYZ-1"), None);
        // Deleting leaves a gap: numbers are never reused.
        delete(&mut p, "b").unwrap();
        let id = add(&mut p, "C", None, None).unwrap();
        assert_eq!(p.tasks.iter().find(|t| t.id == id).unwrap().number, 3);
        assert_eq!(key_from("42 !"), "TSK");
    }

    #[test]
    fn reads_the_checklist_and_the_wip_limit() {
        let text = "Intro\n- [x] one\n  * [ ] two\n+ [X] three\n- [] no\n- [y] no\n- [ ]no\n[ ] no";
        assert_eq!(checklist(text), (2, 3));
        assert_eq!(checklist("nothing"), (0, 0));
        let mut p = project();
        assert_eq!(wip_limit(&p, &Status::IN_PROGRESS), None);
        p.settings
            .insert("board.wipLimits".into(), serde_json::json!({ "inProgress": 3 }));
        assert_eq!(wip_limit(&p, &Status::IN_PROGRESS), Some(3));
        assert_eq!(wip_limit(&p, &Status::TODO), None);
    }

    #[test]
    fn moves_a_task_under_another_within_the_depth() {
        let mut p = project();
        let epic = add(&mut p, "Epic", None, None).unwrap();
        let office = add(&mut p, "Office", None, None).unwrap();
        let pet = add(&mut p, "Pet", Some(&office), None).unwrap();
        reparent(&mut p, &office, Some(epic.clone()), "agent").unwrap();
        let moved = p.tasks.iter().find(|t| t.id == office).unwrap();
        assert_eq!(moved.parent_id.as_deref(), Some(epic.as_str()));
        assert!(
            moved
                .activity
                .iter()
                .any(|a| a.action == "parent" && a.to.as_deref() == Some("Epic"))
        );
        assert_eq!(depth(&p.tasks, &pet), 2);
        // Not under itself or its own, and never three levels deep.
        assert!(reparent(&mut p, &epic, Some(pet.clone()), "agent").is_err());
        assert!(reparent(&mut p, &office, Some(office.clone()), "agent").is_err());
        let other = add(&mut p, "Other", None, None).unwrap();
        assert!(reparent(&mut p, &other, Some(pet.clone()), "agent").is_err());
        assert!(reparent(&mut p, &office, Some("nope".into()), "agent").is_err());
        // Back on the board.
        reparent(&mut p, &office, Some(String::new()), "agent").unwrap();
        assert_eq!(p.tasks.iter().find(|t| t.id == office).unwrap().parent_id, None);
    }

    #[test]
    fn assignees_are_people_and_bots_of_the_project() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"team":{"members":[{"id":"m1","botId":"b","createdAt":1}],
               "people":[{"id":"lucas","name":"Lucas"}]}}"#,
        )
        .unwrap();
        let id = add(&mut p, "Task", None, None).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.assignees = Some(vec![
            "lucas".into(),
            "ghost".into(),
            YOU.into(),
            "m1".into(),
            "lucas".into(),
        ]);
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].assignees, ["lucas", YOU, "m1"]);
        assert!(p.tasks[0].activity.iter().any(|a| a.action == "assignees"));
        // Fields from the UI without the key keep them.
        let kept: TaskFields =
            serde_json::from_str(r#"{"title":"T","description":"","status":"todo","serviceId":null}"#).unwrap();
        assert!(kept.assignees.is_none() && kept.kind.is_none());
        update(&mut p, &id, kept, YOU).unwrap();
        assert_eq!(p.tasks[0].assignees.len(), 3);
        assert_eq!(p.tasks[0].kind, TaskType::Feature);
    }

    #[test]
    fn a_task_in_progress_always_has_someone_on_it() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"team":{"members":[{"id":"m1","botId":"b","createdAt":1}],
               "people":[{"id":"lucas","name":"Lucas"}]}}"#,
        )
        .unwrap();
        let start = |p: &mut Project, id: &str, starter: Option<&str>| {
            let mut fields = TaskFields::of(p.tasks.iter().find(|t| t.id == id).unwrap());
            fields.status = Status::IN_PROGRESS;
            fields.starter = starter.map(Into::into);
            update(p, id, fields, YOU).unwrap();
            p.tasks.iter().find(|t| t.id == id).unwrap().assignees.clone()
        };
        // Started with no one on it: the user takes it, and the log says so.
        let a = add(&mut p, "A", None, None).unwrap();
        assert_eq!(start(&mut p, &a, None), [YOU]);
        assert!(
            p.tasks[0]
                .activity
                .iter()
                .any(|e| e.action == "assignees" && e.to.as_deref() == Some(YOU))
        );
        // Whoever is on it stays, alone.
        let b = add(&mut p, "B", None, None).unwrap();
        p.tasks[1].assignees = vec!["lucas".into()];
        assert_eq!(start(&mut p, &b, Some("m1")), ["lucas"]);
        // The last one taken off a task in progress: someone is put back.
        let mut fields = TaskFields::of(&p.tasks[1]);
        fields.assignees = Some(vec![]);
        update(&mut p, &b, fields, YOU).unwrap();
        assert_eq!(p.tasks[1].assignees, [YOU]);
        // A bulk edit: each task gets someone.
        let bulk: Vec<String> = ["C", "D"].iter().map(|t| add(&mut p, t, None, None).unwrap()).collect();
        for id in &bulk {
            assert_eq!(start(&mut p, id, None), [YOU]);
        }
        // Other columns need no one.
        let e = add(&mut p, "E", None, None).unwrap();
        let mut fields = TaskFields::of(p.tasks.last().unwrap());
        fields.status = Status::IN_REVIEW;
        update(&mut p, &e, fields, YOU).unwrap();
        assert!(p.tasks.last().unwrap().assignees.is_empty());
        // Dragged to the column.
        let f = add(&mut p, "F", None, None).unwrap();
        move_to(&mut p, &f, Status::IN_PROGRESS, None, YOU).unwrap();
        assert_eq!(p.tasks.last().unwrap().assignees, [YOU]);
        // Created in progress: the member that made it, or the user when the starter is no one of the project.
        for (starter, expected) in [(Some("m1"), "m1"), (Some("ghost"), YOU), (None, YOU)] {
            let task = NewTask {
                title: "G".into(),
                status: Some(Status::IN_PROGRESS),
                starter: starter.map(Into::into),
                ..Default::default()
            };
            create(&mut p, task, 1, AGENT).unwrap();
            assert_eq!(p.tasks.last().unwrap().assignees, [expected]);
        }
    }

    #[test]
    fn tasks_in_progress_from_before_the_rule_are_the_users() {
        let mut data: crate::store::Data = serde_json::from_str(
            r#"{"projects":[
               {"id":"p","name":"P","createdAt":1,"tasks":[
                 {"id":"a","title":"A","createdAt":1,"status":"inProgress"},
                 {"id":"b","title":"B","createdAt":1,"status":"inProgress","assignees":["m1"]},
                 {"id":"c","title":"C","createdAt":1,"status":"todo"}]},
               {"id":"s","name":"S","createdAt":1,"shared":{"server":"https://sync.example","id":"x"},"tasks":[
                 {"id":"d","title":"D","createdAt":1,"status":"inProgress"}]}]}"#,
        )
        .unwrap();
        migrate(&mut data);
        let assignees = |p: usize, t: usize| data.projects[p].tasks[t].assignees.clone();
        assert_eq!(assignees(0, 0), [YOU]);
        assert_eq!(assignees(0, 1), ["m1"]);
        assert!(assignees(0, 2).is_empty());
        assert!(assignees(1, 0).is_empty(), "a shared board's are left as they are");
    }

    #[test]
    fn the_old_single_assignee_becomes_the_first_of_the_list() {
        let mut data: crate::store::Data = serde_json::from_str(
            r#"{"projects":[{"id":"p","name":"P","createdAt":1,"tasks":[
               {"id":"t","title":"T","createdAt":1,"assignee":"m1","type":"bug"}]}]}"#,
        )
        .unwrap();
        migrate(&mut data);
        let task = &data.projects[0].tasks[0];
        assert_eq!(task.assignees, ["m1"]);
        assert_eq!(task.kind, TaskType::Bug);
        let saved = serde_json::to_value(task).unwrap();
        assert!(saved.get("assignee").is_none());
        assert_eq!(saved["type"], "bug");
    }

    #[test]
    fn tasks_block_others_without_loops() {
        let mut p = project();
        let api = add(&mut p, "API", None, None).unwrap();
        let ui = add(&mut p, "UI", None, None).unwrap();
        let docs = add(&mut p, "Docs", None, None).unwrap();
        let block = |p: &mut Project, id: &str, by: &[&str]| {
            let mut fields = TaskFields::of(p.tasks.iter().find(|t| t.id == id).unwrap());
            fields.blocked_by = Some(by.iter().map(|b| (*b).to_owned()).collect());
            update(p, id, fields, YOU)
        };
        block(&mut p, &ui, &[&api]).unwrap();
        block(&mut p, &docs, &[&ui]).unwrap();
        assert!(
            block(&mut p, &api, &[&docs]).is_err(),
            "API would wait on itself through Docs and UI"
        );
        assert!(block(&mut p, &api, &[&api]).is_err());
        let docs_task = p.tasks.iter().find(|t| t.id == docs).unwrap().clone();
        assert_eq!(open_blockers(&p, &docs_task).len(), 1);
        assert_eq!(
            p.tasks
                .iter()
                .find(|t| t.id == ui)
                .unwrap()
                .activity
                .last()
                .unwrap()
                .action,
            "blockedBy"
        );
        delete(&mut p, &ui).unwrap();
        assert!(
            p.tasks.iter().find(|t| t.id == docs).unwrap().blocked_by.is_empty(),
            "a deleted blocker goes"
        );
    }

    fn project() -> Project {
        serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"services":[{"id":"api","name":"API","createdAt":1}]}"#,
        )
        .unwrap()
    }

    fn add(project: &mut Project, title: &str, parent: Option<&str>, service: Option<&str>) -> Result<String> {
        let task = NewTask {
            title: title.into(),
            parent_id: parent.map(Into::into),
            status: None,
            service_id: service.map(Into::into),
            priority: None,
            version: None,
            kind: None,
            tags: Vec::new(),
            starter: None,
            ..Default::default()
        };
        create(project, task, 1, YOU)?;
        Ok(project.tasks.last().unwrap().id.clone())
    }

    fn titles(project: &Project) -> Vec<&str> {
        project.tasks.iter().map(|t| t.title.as_str()).collect()
    }

    #[test]
    fn sub_tasks_go_two_levels_deep_and_inherit_the_service() {
        let mut p = project();
        let top = add(&mut p, "Top", None, Some("api")).unwrap();
        let sub = add(&mut p, "Sub", Some(&top), None).unwrap();
        let subsub = add(&mut p, "Sub-sub", Some(&sub), None).unwrap();
        assert_eq!(p.tasks[2].service_id.as_deref(), Some("api"));
        assert!(add(&mut p, "Too deep", Some(&subsub), None).is_err());
        assert!(add(&mut p, "Unknown service", None, Some("nope")).is_err());
    }

    #[test]
    fn a_task_can_be_created_with_all_its_fields_at_once() {
        let mut p = project();
        let task = NewTask {
            title: "Whole".into(),
            description: Some("Why".into()),
            tags: vec!["#ui".into(), "UI".into()],
            assignees: vec![YOU.into(), "nobody".into()],
            estimate_minutes: Some(90),
            ..Default::default()
        };
        create(&mut p, task, 1, YOU).unwrap();
        let t = &p.tasks[0];
        assert_eq!((t.description.as_str(), t.size), ("Why", Some(Size::of_minutes(90))));
        assert_eq!(
            (t.tags.as_slice(), t.assignees.as_slice()),
            (&["ui".to_owned()][..], &[YOU.to_owned()][..])
        );
    }

    #[test]
    fn moves_before_a_task_or_last() {
        let mut p = project();
        let a = add(&mut p, "A", None, None).unwrap();
        add(&mut p, "B", None, None).unwrap();
        let c = add(&mut p, "C", None, None).unwrap();
        move_to(&mut p, &c, Status::IN_PROGRESS, Some(&a), YOU).unwrap();
        assert_eq!(titles(&p), ["C", "A", "B"]);
        assert_eq!(p.tasks[0].status, Status::IN_PROGRESS);
        move_to(&mut p, &c, Status::DONE, None, YOU).unwrap();
        assert_eq!(titles(&p), ["A", "B", "C"]);
    }

    #[test]
    fn deleting_a_task_deletes_its_sub_tasks() {
        let mut p = project();
        let top = add(&mut p, "Top", None, None).unwrap();
        let sub = add(&mut p, "Sub", Some(&top), None).unwrap();
        add(&mut p, "Sub-sub", Some(&sub), None).unwrap();
        add(&mut p, "Other", None, None).unwrap();
        delete(&mut p, &top).unwrap();
        assert_eq!(titles(&p), ["Other"]);
    }

    #[test]
    fn a_task_takes_several_services_and_sub_tasks_inherit_them() {
        let mut p: Project = serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"services":[{"id":"api","name":"API","createdAt":1},{"id":"web","name":"Web","createdAt":1}]}"#,
        )
        .unwrap();
        let top = add(&mut p, "Top", None, Some("api")).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.service_ids = Some(vec!["web".into(), "api".into(), "web".into()]);
        update(&mut p, &top, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].service_ids, ["web", "api"]);
        assert_eq!(p.tasks[0].service_id.as_deref(), Some("web"));
        add(&mut p, "Sub", Some(&top), None).unwrap();
        assert_eq!(p.tasks[1].service_ids, ["web", "api"]);
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.service_ids = Some(vec!["gone".into()]);
        assert!(update(&mut p, &top, fields, YOU).is_err());
    }

    #[test]
    fn archiving_a_task_archives_its_sub_tasks_and_back() {
        let mut p = project();
        let top = add(&mut p, "Top", None, None).unwrap();
        let sub = add(&mut p, "Sub", Some(&top), None).unwrap();
        add(&mut p, "Sub-sub", Some(&sub), None).unwrap();
        add(&mut p, "Other", None, None).unwrap();
        let archive = |p: &mut Project, archived: bool| {
            let mut fields = TaskFields::of(p.tasks.iter().find(|t| t.id == top).unwrap());
            fields.archived = archived;
            update(p, &top, fields, YOU).unwrap();
        };
        archive(&mut p, true);
        let archived: Vec<_> = p
            .tasks
            .iter()
            .filter(|t| t.archived)
            .map(|t| t.title.as_str())
            .collect();
        assert_eq!(archived, ["Top", "Sub", "Sub-sub"]);
        archive(&mut p, false);
        assert!(p.tasks.iter().all(|t| !t.archived));
    }
}

/// A date as `YYYY-MM-DD`, or none when empty.
fn day(value: Option<String>) -> Result<Option<String>> {
    let Some(value) = value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let parts: Vec<&str> = value.split('-').collect();
    let valid = parts.len() == 3
        && parts[0].len() == 4
        && parts[1].len() == 2
        && parts[2].len() == 2
        && parts.iter().all(|p| p.chars().all(|c| c.is_ascii_digit()));
    if valid {
        Ok(Some(value))
    } else {
        Err(format!("{value} is not a date (YYYY-MM-DD)."))
    }
}

/// A saved way to look at the board: its layout, filters and grouping, as the UI writes them.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub id: String,
    pub name: String,
    /// `board` or `list`.
    #[serde(default)]
    pub layout: String,
    /// The filters, kept as the UI sends them.
    #[serde(default)]
    pub filter: serde_json::Value,
    /// What the list groups by: `status`, `priority`, `version`, `service`.
    #[serde(default)]
    pub group_by: Option<String>,
    /// What the board's cards show (`key`, `priority`, `agents`…); the defaults when none.
    #[serde(default)]
    pub card_fields: Option<Vec<String>>,
    /// How sub-tasks show: `hidden` (in their parent only, when none), `cards` (their own cards) or `nested`
    /// (under their parent's card).
    #[serde(default)]
    pub sub_tasks: Option<String>,
}

/// Adds or replaces a saved view of the board.
#[tauri::command]
pub fn save_task_view(store: State<'_, Store>, project_id: String, view: TaskView) -> Result<Project> {
    let name = required(view.name.clone(), "view name")?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        let view = TaskView { name, ..view };
        match project.views.iter_mut().find(|v| v.id == view.id) {
            Some(existing) => *existing = view,
            None => project.views.push(view),
        }
        Ok(project.clone())
    })
}

#[tauri::command]
pub fn delete_task_view(store: State<'_, Store>, project_id: String, view_id: String) -> Result<Project> {
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.views.retain(|v| v.id != view_id);
        Ok(project.clone())
    })
}
