//! The Design view's backend: design documents (`design/*.design.json` in a project's repository) that agents edit
//! through MCP tools and the user edits by hand.

// Later tasks use these types; remove this once every one of them is wired up.
#![allow(dead_code)]

pub mod change;
pub mod diff;
pub mod docs;
pub mod model;

use tauri::{AppHandle, State};

use crate::store::Store;
use change::Change;
use docs::{DesignFile, DesignState, Designs, HistoryItem, file_path, ui_root};

type Result<T> = std::result::Result<T, String>;

/// The author of the batches made by hand in the Design view.
const YOU: &str = "you";

/// The design file the view means: `file` (`design/<name>.design.json`) in the view's copy of the project.
fn view_file(store: &Store, project_id: &str, file: Option<&str>) -> Result<std::path::PathBuf> {
    file_path(&ui_root(store, project_id)?, file)
}

/// The project's design files in the view's copy, sorted, each with its screen count.
#[tauri::command]
pub fn design_files(store: State<'_, Store>, project_id: String) -> Result<Vec<DesignFile>> {
    Ok(docs::list(&ui_root(&store, &project_id)?))
}

/// Opens a design file (`design/app.design.json` when `file` is omitted); `Err("No design yet")` when it is missing.
#[tauri::command]
pub fn design_open(
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    designs.open(&view_file(&store, &project_id, file.as_deref())?)
}

/// Creates `design/<slug of name>.design.json`, blank, and opens it; refused when it exists.
#[tauri::command]
pub fn design_create(
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    name: String,
) -> Result<DesignState> {
    let slug = crate::projects::slug(&name);
    if slug.is_empty() {
        return Err("Name the design.".into());
    }
    designs.create(&view_file(
        &store,
        &project_id,
        Some(&format!("design/{slug}.design.json")),
    )?)
}

/// Applies a batch made by hand.
#[tauri::command]
pub fn design_apply(
    app: AppHandle,
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
    label: String,
    changes: Vec<Change>,
) -> Result<DesignState> {
    let path = view_file(&store, &project_id, file.as_deref())?;
    designs.apply(Some(&app), &path, YOU, &label, changes)
}

/// Undoes the file's last batch, whoever made it.
#[tauri::command]
pub fn design_undo(
    app: AppHandle,
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    designs.undo(Some(&app), &view_file(&store, &project_id, file.as_deref())?)
}

/// Redoes the file's first undone batch.
#[tauri::command]
pub fn design_redo(
    app: AppHandle,
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    designs.redo(Some(&app), &view_file(&store, &project_id, file.as_deref())?)
}

/// Reads the file again if it changed on disk.
#[tauri::command]
pub fn design_refresh(
    app: AppHandle,
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    designs.refresh(Some(&app), &view_file(&store, &project_id, file.as_deref())?)
}

/// The file's history, oldest first, after reading it again if it changed on disk.
#[tauri::command]
pub fn design_history(
    app: AppHandle,
    store: State<'_, Store>,
    designs: State<'_, Designs>,
    project_id: String,
    file: Option<String>,
) -> Result<Vec<HistoryItem>> {
    let path = view_file(&store, &project_id, file.as_deref())?;
    designs.refresh(Some(&app), &path)?;
    Ok(designs.history(&path))
}
