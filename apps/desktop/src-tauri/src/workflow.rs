//! A project's workflow: the columns of its board, in order, each with a name, a colour, a category and whether it is
//! hidden. A project that never changed it has none stored (`Project::workflow` empty) and uses the default eight,
//! backlog to done, with the ids tasks always had: old files, shared boards and agents keep working unchanged.
//!
//! The category says what a column means, so what reads the board does not depend on its names: Home's work in
//! flight, the inbox, claims, CI watching and automations ask for a category (`category`), or for the column work
//! starts in (`start`) or goes to for review (`review`), never for a fixed id. A workflow keeps at least one column of
//! each category (hide one instead of deleting it). The WIP limits stay in the project's `board.wipLimits` setting,
//! keyed by column id (`tasks::wip_limit`).

use std::collections::{BTreeMap, HashMap};
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::projects::find;
use crate::store::{Project, Store};
use crate::tasks::{self, Status};

type Result<T> = std::result::Result<T, String>;

/// What a column means.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    /// Not ready to start: ideas, drafts.
    Backlog,
    /// Ready, not started.
    Todo,
    /// Being worked on.
    Started,
    /// Waiting for someone to look at it.
    Review,
    /// Finished.
    Done,
}

impl Category {
    pub const ALL: [Self; 5] = [Self::Backlog, Self::Todo, Self::Started, Self::Review, Self::Done];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Backlog => "backlog",
            Self::Todo => "todo",
            Self::Started => "started",
            Self::Review => "review",
            Self::Done => "done",
        }
    }
}

/// One column of a board.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    /// What tasks store as their `status`.
    pub id: String,
    pub name: String,
    /// A colour of the theme (`COLOURS`); none for the column's usual one.
    #[serde(default)]
    pub colour: Option<String>,
    pub category: Category,
    /// Kept out of the board and the pickers; its tasks stay in it.
    #[serde(default)]
    pub hidden: bool,
}

/// The colours a column can take: tokens of `packages/theme/theme.css`.
pub const COLOURS: [&str; 8] = [
    "faint", "muted", "accent", "success", "warning", "danger", "series-2", "series-5",
];

/// The default workflow, as the board always had it.
static DEFAULT: LazyLock<Vec<Column>> = LazyLock::new(|| {
    [
        ("backlog", "Backlog", Category::Backlog),
        ("draft", "Draft", Category::Backlog),
        ("todo", "Todo", Category::Todo),
        ("inProgress", "In progress", Category::Started),
        ("inTesting", "In testing", Category::Started),
        ("inReview", "In review", Category::Review),
        ("waitingForMerge", "Waiting for merge", Category::Review),
        ("done", "Done", Category::Done),
    ]
    .into_iter()
    .map(|(id, name, category)| Column {
        id: id.into(),
        name: name.into(),
        colour: None,
        category,
        hidden: false,
    })
    .collect()
});

#[cfg(test)]
pub fn default_columns() -> &'static [Column] {
    &DEFAULT
}

/// The project's columns, in order: its own, or the default eight.
pub fn columns(project: &Project) -> &[Column] {
    if project.workflow.is_empty() {
        &DEFAULT
    } else {
        &project.workflow
    }
}

/// The column a task in `status` is in, when the project has it.
pub fn column<'a>(project: &'a Project, status: &Status) -> Option<&'a Column> {
    columns(project).iter().find(|c| c.id == status.as_str())
}

/// What a column means. A status the workflow lacks (a task from a shared board whose workflow changed since) counts
/// as its default column's category, else as todo.
pub fn category(project: &Project, status: &Status) -> Category {
    column(project, status)
        .or_else(|| DEFAULT.iter().find(|c| c.id == status.as_str()))
        .map_or(Category::Todo, |c| c.category)
}

/// The column's name, or its id when the project lacks it.
pub fn name(project: &Project, status: &Status) -> String {
    column(project, status)
        .or_else(|| DEFAULT.iter().find(|c| c.id == status.as_str()))
        .map_or_else(|| status.to_string(), |c| c.name.clone())
}

pub fn is_done(project: &Project, status: &Status) -> bool {
    category(project, status) == Category::Done
}

/// Started or in review: the work under way, whose pull requests are watched.
pub fn at_work(project: &Project, status: &Status) -> bool {
    matches!(category(project, status), Category::Started | Category::Review)
}

/// Not started yet: backlog or todo.
pub fn waiting(project: &Project, status: &Status) -> bool {
    matches!(category(project, status), Category::Backlog | Category::Todo)
}

/// The first column of a category, shown ones first. Every saved workflow has one of each.
pub fn first(project: &Project, category: Category) -> Status {
    let of = || columns(project).iter().filter(|c| c.category == category);
    of().find(|c| !c.hidden)
        .or_else(|| of().next())
        .or_else(|| DEFAULT.iter().find(|c| c.category == category))
        .map_or_else(Status::default, |c| Status::new(c.id.clone()))
}

/// Where work starts (`inProgress` by default): a claim moves a task there, and a task in it always has someone on it.
pub fn start(project: &Project) -> Status {
    first(project, Category::Started)
}

/// Where finished work goes to be looked at (`inReview` by default): the inbox asks for a review of a task entering
/// it.
pub fn review(project: &Project) -> Status {
    first(project, Category::Review)
}

/// Where done work goes (`done` by default).
pub fn done(project: &Project) -> Status {
    first(project, Category::Done)
}

pub fn is_start(project: &Project, status: &Status) -> bool {
    *status == start(project)
}

pub fn is_review(project: &Project, status: &Status) -> bool {
    *status == review(project)
}

/// The column a word names: a column's id or name (case aside), or one of the default ids or names, which stands for
/// the first column of its category, so agents that know only the default columns keep working.
pub fn resolve(project: &Project, word: &str) -> Option<Status> {
    let word = word.trim();
    let same = |a: &str| a.eq_ignore_ascii_case(word) || squash(a) == squash(word);
    let own = columns(project);
    if let Some(c) = own.iter().find(|c| c.id == word) {
        return Some(Status::new(c.id.clone()));
    }
    if let Some(c) = own.iter().find(|c| same(&c.id) || same(&c.name)) {
        return Some(Status::new(c.id.clone()));
    }
    DEFAULT
        .iter()
        .find(|c| same(&c.id) || same(&c.name))
        .map(|c| first(project, c.category))
}

/// A word without case, spaces, dashes or underscores: `in-progress`, `In progress` and `inProgress` are one.
fn squash(word: &str) -> String {
    word.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// A status the board takes: one of its columns, or a word `resolve` reads. `current` passes as it is, so saving a
/// task that sits in a column the workflow lost does not fail.
pub fn checked(project: &Project, status: Status, current: Option<&Status>) -> Result<Status> {
    if column(project, &status).is_some() || current == Some(&status) {
        return Ok(status);
    }
    resolve(project, status.as_str()).ok_or_else(|| {
        let names: Vec<&str> = columns(project).iter().map(|c| c.name.as_str()).collect();
        format!(
            "This board has no column “{status}”. Its columns: {}.",
            names.join(", ")
        )
    })
}

/// Sets a project's workflow. The tasks in a column that goes move to `moves[column]`, or to the first column of the
/// same category; their WIP limit goes, and the project's automations that fire on entering it follow its tasks.
#[tauri::command]
pub fn set_workflow(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    columns: Vec<Column>,
    moves: Option<HashMap<String, String>>,
) -> Result<Project> {
    store
        .write(|d| {
            let project = find(d, &project_id)?;
            crate::sync::check_writable(project)?;
            crate::sync::check_columns(project)?;
            let gone = apply(project, columns, &moves.unwrap_or_default(), tasks::YOU)?;
            let project = project.clone();
            for automation in d
                .automations
                .iter_mut()
                .filter(|a| a.project_id.as_deref() == Some(project_id.as_str()))
            {
                if let crate::automations::Trigger::TaskEnters { status } = &mut automation.trigger
                    && let Some(to) = gone.get(status.as_str())
                {
                    *status = to.clone();
                }
                // A rule's move follows the column's tasks too.
                for action in &mut automation.board_actions {
                    if let crate::automations::BoardAction::Move { status } = action
                        && let Some(to) = gone.get(status.as_str())
                    {
                        *status = to.clone();
                    }
                }
            }
            Ok(project)
        })
        .inspect(|project| {
            let _ = app.emit("project-changed", project);
        })
}

/// Checks and stores `columns` as the project's workflow, moves the tasks of the columns that go, and answers where
/// each removed column's tasks went.
pub(crate) fn apply(
    project: &mut Project,
    columns: Vec<Column>,
    moves: &HashMap<String, String>,
    actor: &str,
) -> Result<BTreeMap<String, Status>> {
    let columns = clean(columns)?;
    let old: Vec<Column> = self::columns(project).to_vec();
    let mut gone: BTreeMap<String, Status> = BTreeMap::new();
    for column in old.iter().filter(|o| !columns.iter().any(|c| c.id == o.id)) {
        let to = match moves.get(&column.id) {
            Some(to) => columns
                .iter()
                .find(|c| &c.id == to)
                .ok_or_else(|| format!("No column “{to}” to move the tasks of {} to.", column.name))?,
            None => first_in(&columns, column.category),
        };
        gone.insert(column.id.clone(), Status::new(to.id.clone()));
    }
    let new_project_view = |status: &Status| -> Option<Status> {
        if columns.iter().any(|c| c.id == status.as_str()) {
            return None;
        }
        if let Some(to) = gone.get(status.as_str()) {
            return Some(to.clone());
        }
        // A status neither workflow has: its category's first column.
        let category = old
            .iter()
            .chain(DEFAULT.iter())
            .find(|c| c.id == status.as_str())
            .map_or(Category::Todo, |c| c.category);
        Some(Status::new(first_in(&columns, category).id.clone()))
    };
    for task in &mut project.tasks {
        if let Some(to) = new_project_view(&task.status) {
            let from = task.status.to_string();
            tasks::log(task, actor, "status", Some(from), Some(to.to_string()));
            task.status = to;
        }
    }
    if let Some(serde_json::Value::Object(limits)) = project.settings.get_mut("board.wipLimits") {
        limits.retain(|id, _| columns.iter().any(|c| &c.id == id));
        if limits.is_empty() {
            project.settings.remove("board.wipLimits");
        }
    }
    project.workflow = if columns == *DEFAULT { Vec::new() } else { columns };
    Ok(gone)
}

/// The columns as `apply` keeps them, the default ones as none: what a shared board's server says is taken this way.
pub(crate) fn cleaned(columns: Vec<Column>) -> Result<Vec<Column>> {
    let columns = clean(columns)?;
    Ok(if columns == *DEFAULT { Vec::new() } else { columns })
}

fn first_in(columns: &[Column], category: Category) -> &Column {
    columns
        .iter()
        .find(|c| c.category == category && !c.hidden)
        .or_else(|| columns.iter().find(|c| c.category == category))
        .expect("a checked workflow has a column of each category")
}

/// The columns as kept: names trimmed, ids unique, a column of each category, known colours.
fn clean(columns: Vec<Column>) -> Result<Vec<Column>> {
    let mut out: Vec<Column> = Vec::new();
    for mut column in columns {
        column.name = column.name.trim().to_owned();
        column.id = column.id.trim().to_owned();
        if column.name.is_empty() {
            return Err("A column needs a name.".into());
        }
        if column.id.is_empty() {
            column.id = id_from(&column.name, &out);
        }
        if !column
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err(format!("A column id is letters, digits, - and _: “{}”.", column.id));
        }
        if out.iter().any(|c| c.id.eq_ignore_ascii_case(&column.id)) {
            return Err(format!("Two columns have the id “{}”.", column.id));
        }
        if out.iter().any(|c| c.name.eq_ignore_ascii_case(&column.name)) {
            return Err(format!("Two columns are named “{}”.", column.name));
        }
        column.colour = column
            .colour
            .map(|c| c.trim().to_owned())
            .filter(|c| COLOURS.contains(&c.as_str()));
        out.push(column);
    }
    for category in Category::ALL {
        if !out.iter().any(|c| c.category == category) {
            return Err(format!(
                "A board keeps at least one {} column: hide it rather than delete it.",
                category.as_str()
            ));
        }
    }
    Ok(out)
}

/// A new column's id: its name in camelCase, numbered when taken.
pub fn id_from(name: &str, taken: &[Column]) -> String {
    let mut id = String::new();
    for (i, word) in name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .enumerate()
    {
        let word = word.to_ascii_lowercase();
        if i == 0 {
            id.push_str(&word);
        } else {
            let mut chars = word.chars();
            if let Some(c) = chars.next() {
                id.push(c.to_ascii_uppercase());
                id.extend(chars);
            }
        }
    }
    if id.is_empty() {
        id.push_str("column");
    }
    let free = |id: &str| !taken.iter().any(|c| c.id.eq_ignore_ascii_case(id));
    if free(&id) {
        return id;
    }
    (2..)
        .map(|n| format!("{id}{n}"))
        .find(|candidate| free(candidate))
        .unwrap_or(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Project {
        serde_json::from_str(
            r#"{"id":"p","name":"P","createdAt":1,"tasks":[
                {"id":"a","title":"A","createdAt":1,"status":"waitingForMerge"},
                {"id":"b","title":"B","createdAt":1,"status":"inProgress"},
                {"id":"c","title":"C","createdAt":1,"status":"done"}]}"#,
        )
        .unwrap()
    }

    fn col(id: &str, name: &str, category: Category) -> Column {
        Column {
            id: id.into(),
            name: name.into(),
            colour: None,
            category,
            hidden: false,
        }
    }

    /// A team's flow: after the merge, a tag, a release and staging.
    fn team() -> Vec<Column> {
        let mut columns: Vec<Column> = DEFAULT.iter().filter(|c| c.id != "waitingForMerge").cloned().collect();
        let done = columns.pop().unwrap();
        columns.extend([
            col("waitingForTag", "Waiting for tag", Category::Review),
            col("staging", "Testing in staging", Category::Review),
            done,
        ]);
        columns
    }

    #[test]
    fn a_project_without_a_workflow_has_the_default_eight() {
        let p = project();
        assert!(p.workflow.is_empty());
        let ids: Vec<&str> = columns(&p).iter().map(|c| c.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "backlog",
                "draft",
                "todo",
                "inProgress",
                "inTesting",
                "inReview",
                "waitingForMerge",
                "done"
            ]
        );
        assert_eq!(start(&p), Status::IN_PROGRESS);
        assert_eq!(review(&p), Status::IN_REVIEW);
        assert_eq!(done(&p), Status::DONE);
        assert_eq!(category(&p, &Status::IN_TESTING), Category::Started);
        assert_eq!(category(&p, &Status::WAITING_FOR_MERGE), Category::Review);
        // Saving the default as it is stores nothing: the file stays as it was.
        let mut p = p;
        apply(&mut p, DEFAULT.clone(), &HashMap::new(), "you").unwrap();
        assert!(p.workflow.is_empty());
        assert!(!serde_json::to_string(&p).unwrap().contains("workflow"));
    }

    #[test]
    fn removed_columns_move_their_tasks() {
        let mut p = project();
        let moves = HashMap::from([("waitingForMerge".to_owned(), "waitingForTag".to_owned())]);
        let gone = apply(&mut p, team(), &moves, "you").unwrap();
        assert_eq!(gone["waitingForMerge"], Status::new("waitingForTag"));
        assert_eq!(p.tasks[0].status, Status::new("waitingForTag"));
        assert_eq!(p.tasks[0].activity.last().unwrap().to.as_deref(), Some("waitingForTag"));
        assert_eq!(p.tasks[1].status, Status::IN_PROGRESS);
        assert_eq!(p.workflow.len(), 9);
        // Without a pick, they go to the first column of the same kind.
        let mut p = project();
        apply(&mut p, team(), &HashMap::new(), "you").unwrap();
        assert_eq!(p.tasks[0].status, Status::IN_REVIEW);
        // Back to the default: stored as nothing again.
        apply(&mut p, DEFAULT.clone(), &HashMap::new(), "you").unwrap();
        assert!(p.workflow.is_empty());
    }

    #[test]
    fn a_workflow_keeps_one_column_of_each_kind_and_unique_names() {
        let mut p = project();
        let no_review: Vec<Column> = DEFAULT
            .iter()
            .filter(|c| c.category != Category::Review)
            .cloned()
            .collect();
        assert!(apply(&mut p, no_review, &HashMap::new(), "you").is_err());
        let mut twice = team();
        twice.push(col("", "testing in STAGING", Category::Review));
        assert!(apply(&mut p, twice, &HashMap::new(), "you").is_err());
        let bad_move = HashMap::from([("waitingForMerge".to_owned(), "nowhere".to_owned())]);
        assert!(apply(&mut p, team(), &bad_move, "you").is_err());
        // Nothing changed on a refusal.
        assert!(p.workflow.is_empty());
        assert_eq!(p.tasks[0].status, Status::WAITING_FOR_MERGE);
    }

    #[test]
    fn new_columns_get_an_id_from_their_name() {
        let mut p = project();
        let mut columns = team();
        columns.insert(3, col("", "Waiting for release!", Category::Started));
        apply(&mut p, columns, &HashMap::new(), "you").unwrap();
        assert_eq!(p.workflow[3].id, "waitingForRelease");
        assert_eq!(id_from("Todo", &p.workflow), "todo2");
    }

    #[test]
    fn words_name_columns_by_id_name_or_default() {
        let mut p = project();
        let mut columns = team();
        columns[3].name = "Doing".into();
        columns[3].colour = Some("success".into());
        columns[1].hidden = true;
        apply(&mut p, columns, &HashMap::new(), "you").unwrap();
        assert_eq!(p.workflow[3].colour.as_deref(), Some("success"));
        assert_eq!(resolve(&p, "staging"), Some(Status::new("staging")));
        assert_eq!(resolve(&p, "testing in staging"), Some(Status::new("staging")));
        assert_eq!(resolve(&p, "doing"), Some(Status::IN_PROGRESS));
        // A default column the workflow lost stands for the first of its kind.
        assert_eq!(resolve(&p, "waitingForMerge"), Some(Status::IN_REVIEW));
        assert_eq!(resolve(&p, "In progress"), Some(Status::IN_PROGRESS));
        assert_eq!(resolve(&p, "nowhere"), None);
        // The hidden draft column is skipped as the first of its kind, but still taken by name.
        assert_eq!(first(&p, Category::Backlog), Status::BACKLOG);
        assert_eq!(resolve(&p, "draft"), Some(Status::DRAFT));
        assert!(checked(&p, Status::new("nowhere"), None).is_err());
        assert_eq!(
            checked(&p, Status::new("nowhere"), Some(&Status::new("nowhere"))).unwrap(),
            Status::new("nowhere")
        );
        assert_eq!(name(&p, &Status::IN_PROGRESS), "Doing");
    }

    #[test]
    fn unknown_colours_are_dropped_and_wip_limits_follow_columns() {
        let mut p = project();
        p.settings.insert(
            "board.wipLimits".into(),
            serde_json::json!({ "inProgress": 3, "waitingForMerge": 2 }),
        );
        let mut columns = team();
        columns[0].colour = Some("hotpink".into());
        apply(&mut p, columns, &HashMap::new(), "you").unwrap();
        assert_eq!(p.workflow[0].colour, None);
        assert_eq!(p.settings["board.wipLimits"], serde_json::json!({ "inProgress": 3 }));
    }
}
