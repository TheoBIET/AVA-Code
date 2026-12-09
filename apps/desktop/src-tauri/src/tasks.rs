//! A project's tasks: a kanban board. A sub-task is a task with a parent, nested at most `MAX_DEPTH` levels below a
//! board task. The order of `Project::tasks` is the order on the board and in sub-task lists.

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::projects::{find, not_found, now, required};
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The most story points a task can have.
pub const MAX_ESTIMATE: u32 = 100;

/// How many levels of sub-tasks a board task can have: sub-tasks, and their own sub-tasks.
pub const MAX_DEPTH: usize = 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// Ideas kept for later.
    Backlog,
    /// Being written: not ready to start.
    Draft,
    #[default]
    Todo,
    InProgress,
    InTesting,
    InReview,
    WaitingForMerge,
    Done,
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
    /// The pull request that delivers the task, a URL.
    #[serde(default)]
    pub pull_request: Option<String>,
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
    /// The team member working on it (`bots::Member::id`); the people of its pull request are shown apart.
    #[serde(default)]
    pub assignee: Option<String>,
    /// Story points.
    #[serde(default)]
    pub estimate: Option<u32>,
    /// Its number in the project, for its key (`STO-12`); 0 until numbered.
    #[serde(default)]
    pub number: u32,
    #[serde(default)]
    pub comments: Vec<Comment>,
    /// What happened to the task, oldest first: who changed what, from what to what.
    #[serde(default)]
    pub activity: Vec<Activity>,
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
    /// `created`, `status`, `priority`, `title`, `version`, `due`, `pullRequest`, `issue`, `tags`, `estimate`, `archived`,
    /// `restored`, `commented`.
    pub action: String,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

/// A task keeps its last changes, not all of them.
const ACTIVITY_KEPT: usize = 200;

fn log(task: &mut Task, actor: &str, action: &str, from: Option<String>, to: Option<String>) {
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
    /// Defaults to the parent's service.
    #[serde(default)]
    pub(crate) service_id: Option<String>,
    #[serde(default)]
    pub(crate) priority: Option<Priority>,
    #[serde(default)]
    pub(crate) version: Option<String>,
}

/// The editable fields of a task, all of them: the UI sends the task as it now is.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskFields {
    pub(crate) title: String,
    pub(crate) description: String,
    pub(crate) status: Status,
    pub(crate) service_id: Option<String>,
    /// Every service; when left out, `service_id` alone.
    #[serde(default)]
    pub(crate) service_ids: Option<Vec<String>>,
    #[serde(default)]
    pub(crate) priority: Option<Priority>,
    #[serde(default)]
    pub(crate) pull_request: Option<String>,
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
    /// The member working on it: left out, it stays; `null`, nobody.
    #[serde(default, deserialize_with = "given")]
    pub(crate) assignee: Option<Option<String>>,
    /// Story points: left out, they stay; `null`, none.
    #[serde(default, deserialize_with = "given")]
    pub(crate) estimate: Option<Option<u32>>,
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
            status: task.status,
            service_id: task.service_id.clone(),
            service_ids: Some(task.service_ids.clone()),
            priority: task.priority,
            pull_request: task.pull_request.clone(),
            issue: task.issue.clone(),
            version: task.version.clone(),
            due: task.due.clone(),
            archived: task.archived,
            tags: Some(task.tags.clone()),
            blocked_by: Some(task.blocked_by.clone()),
            assignee: Some(task.assignee.clone()),
            estimate: Some(task.estimate),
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
    }
    project.tasks.push(Task {
        id: Uuid::new_v4().to_string(),
        title,
        description: String::new(),
        status: task.status.unwrap_or_default(),
        service_id: service_ids.first().cloned(),
        service_ids,
        parent_id: task.parent_id,
        created_at,
        priority: task.priority,
        pull_request: None,
        issue: None,
        version: task.version.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()),
        due: None,
        archived: false,
        tags: Vec::new(),
        blocked_by: Vec::new(),
        assignee: None,
        estimate: None,
        number: {
            project.task_seq += 1;
            project.task_seq
        },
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
    let issue = link(fields.issue)?;
    let mut version = fields.version.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    if fields.status == Status::Done {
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
    let assignee = match fields.assignee {
        Some(Some(member)) => {
            let member = member.trim().to_owned();
            if member.is_empty() {
                None
            } else if project.team.members.iter().any(|m| m.id == member) {
                Some(member)
            } else {
                return Err("This member is not in the project's team.".into());
            }
        }
        Some(None) => None,
        None => project
            .tasks
            .iter()
            .find(|t| t.id == id)
            .and_then(|t| t.assignee.clone()),
    };
    let task = project.tasks.iter_mut().find(|t| t.id == id).ok_or_else(not_found)?;
    let estimate = fields.estimate.unwrap_or(task.estimate);
    if estimate.is_some_and(|e| e > MAX_ESTIMATE) {
        return Err(format!("An estimate goes up to {MAX_ESTIMATE} points."));
    }
    let tags = fields.tags.map_or_else(|| task.tags.clone(), clean_tags);
    let archiving = task.archived != archived;
    // What changed, for the activity log; the description and services are left out.
    let mut changes: Vec<(&str, Option<String>, Option<String>)> = vec![];
    let mut differs = |action: &'static str, from: Option<String>, to: Option<String>| {
        if from != to {
            changes.push((action, from, to));
        }
    };
    differs("title", Some(task.title.clone()), Some(title.clone()));
    differs("status", named(&task.status), named(&fields.status));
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
    differs("assignee", task.assignee.clone(), assignee.clone());
    differs(
        "estimate",
        task.estimate.map(|e| e.to_string()),
        estimate.map(|e| e.to_string()),
    );
    if archiving {
        changes.push((if archived { "archived" } else { "restored" }, None, None));
    }
    for (action, from, to) in changes {
        log(task, actor, action, from, to);
    }
    task.archived = archived;
    task.title = title;
    task.description = fields.description.trim().to_owned();
    task.status = fields.status;
    task.service_id = service_ids.first().cloned();
    task.service_ids = service_ids;
    task.priority = fields.priority;
    task.pull_request = pull_request;
    task.issue = issue;
    task.version = version;
    task.due = due;
    task.tags = tags;
    task.blocked_by = blocked_by;
    task.assignee = assignee;
    task.estimate = estimate;
    if archiving {
        let family = descendants(project, id);
        for sub in project.tasks.iter_mut().filter(|t| family.contains(&t.id)) {
            sub.archived = archived;
        }
    }
    Ok(())
}

/// A link of a task: a web address, or none when empty.
fn link(value: Option<String>) -> Result<Option<String>> {
    match value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty()) {
        Some(url) if url.starts_with("https://") || url.starts_with("http://") => Ok(Some(url)),
        Some(_) => Err("A link starts with https://.".into()),
        None => Ok(None),
    }
}

fn move_to(project: &mut Project, id: &str, status: Status, before: Option<&str>, actor: &str) -> Result<()> {
    let from = project.tasks.iter().position(|t| t.id == id).ok_or_else(not_found)?;
    let mut task = project.tasks.remove(from);
    if task.status != status {
        let was = named(&task.status);
        log(&mut task, actor, "status", was, named(&status));
    }
    if status == Status::Done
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

/// The tasks blocking `task` that are not done yet.
pub(crate) fn open_blockers<'a>(project: &'a Project, task: &Task) -> Vec<&'a Task> {
    task.blocked_by
        .iter()
        .filter_map(|b| project.tasks.iter().find(|t| &t.id == b))
        .filter(|t| t.status != Status::Done && !t.archived)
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
    for task in data.projects.iter_mut().flat_map(|p| p.tasks.iter_mut()) {
        if task.status == Status::Done
            && let Some(version) = &task.version
        {
            task.version = Some(stable(version));
        }
        if task.service_ids.is_empty()
            && let Some(id) = &task.service_id
        {
            task.service_ids.push(id.clone());
        }
    }
    for project in &mut data.projects {
        number_tasks(project);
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
pub(crate) fn wip_limit(project: &Project, status: Status) -> Option<u32> {
    let key = serde_json::to_value(status).ok()?;
    let limit = project.settings.get("board.wipLimits")?.get(key.as_str()?)?.as_u64()?;
    u32::try_from(limit).ok().filter(|n| *n > 0)
}

impl Status {
    /// The column's name.
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Backlog => "Backlog",
            Self::Draft => "Draft",
            Self::Todo => "Todo",
            Self::InProgress => "In progress",
            Self::InTesting => "In testing",
            Self::InReview => "In review",
            Self::WaitingForMerge => "Waiting for merge",
            Self::Done => "Done",
        }
    }
}

/// The board tasks in the column, archived ones and sub-tasks apart.
pub(crate) fn in_column(project: &Project, status: Status) -> usize {
    project
        .tasks
        .iter()
        .filter(|t| !t.archived && t.status == status)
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
    fn done_tasks_take_the_stable_version() {
        assert_eq!(stable("0.4.0-exp.3"), "0.4.0");
        assert_eq!(stable("v1.2.0-rc.1"), "v1.2.0");
        assert_eq!(stable("0.4.0"), "0.4.0");
        assert_eq!(stable("next-release"), "next-release");
        let mut p = project();
        let id = add(&mut p, "Ship it", None, None).unwrap();
        p.tasks[0].version = Some("0.4.0-exp.3".into());
        move_to(&mut p, &id, Status::Done, None, "user").unwrap();
        let task = p.tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(task.version.as_deref(), Some("0.4.0"));
    }

    #[test]
    fn logs_who_changed_what_and_keeps_comments() {
        let mut p = project();
        let id = add(&mut p, "Ship it", None, None).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.status = Status::InProgress;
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
                (YOU, "commented", None),
            ]
        );
        assert_eq!(task.comments[0].body, "Looks done");
    }

    #[test]
    fn estimates_are_kept_cleared_and_capped() {
        let mut p = project();
        let id = add(&mut p, "Size it", None, None).unwrap();
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.estimate = Some(Some(5));
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].estimate, Some(5));
        // Left out, it stays.
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.estimate = None;
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].estimate, Some(5));
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.estimate = Some(Some(101));
        assert!(update(&mut p, &id, fields, YOU).is_err());
        let mut fields = TaskFields::of(&p.tasks[0]);
        fields.estimate = Some(None);
        update(&mut p, &id, fields, YOU).unwrap();
        assert_eq!(p.tasks[0].estimate, None);
        let log: Vec<(&str, Option<&str>)> = p.tasks[0]
            .activity
            .iter()
            .map(|a| (a.action.as_str(), a.to.as_deref()))
            .collect();
        assert_eq!(log, [("created", None), ("estimate", Some("5")), ("estimate", None)]);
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
        assert_eq!(wip_limit(&p, Status::InProgress), None);
        p.settings
            .insert("board.wipLimits".into(), serde_json::json!({ "inProgress": 3 }));
        assert_eq!(wip_limit(&p, Status::InProgress), Some(3));
        assert_eq!(wip_limit(&p, Status::Todo), None);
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
    fn assignees_are_team_members() {
        let mut p = project();
        let id = add(&mut p, "Task", None, None).unwrap();
        let task = p.tasks.iter().find(|t| t.id == id).unwrap();
        let mut fields = TaskFields::of(task);
        fields.assignee = Some(Some("ghost".into()));
        assert!(update(&mut p, &id, fields, "you").is_err());
        // Fields from the UI without the key keep the assignee.
        let kept: TaskFields =
            serde_json::from_str(r#"{"title":"T","description":"","status":"todo","serviceId":null}"#).unwrap();
        assert_eq!(kept.assignee, None);
        let cleared: TaskFields =
            serde_json::from_str(r#"{"title":"T","description":"","status":"todo","serviceId":null,"assignee":null}"#)
                .unwrap();
        assert_eq!(cleared.assignee, Some(None));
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
    fn moves_before_a_task_or_last() {
        let mut p = project();
        let a = add(&mut p, "A", None, None).unwrap();
        add(&mut p, "B", None, None).unwrap();
        let c = add(&mut p, "C", None, None).unwrap();
        move_to(&mut p, &c, Status::InProgress, Some(&a), YOU).unwrap();
        assert_eq!(titles(&p), ["C", "A", "B"]);
        assert_eq!(p.tasks[0].status, Status::InProgress);
        move_to(&mut p, &c, Status::Done, None, YOU).unwrap();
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
