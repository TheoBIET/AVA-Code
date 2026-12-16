//! The Design view's backend: the code canvas (its model, its file with the history, captures and assets).

pub mod canvas;
pub mod capture;
pub mod edit;
pub mod jsx;
pub mod layout;
pub mod mcp;
pub mod media;
pub mod open;
pub mod proxy;
pub mod server;
pub mod sharpness;
pub mod source;

use std::path::{Path, PathBuf};

use tauri::{AppHandle, State};

use crate::store::Store;
use canvas::Canvas;
use edit::Change;
use layout::{NewFrame, frame_changes};
use open::{CanvasState, Canvases, HistoryItem, ui_root};

type Result<T> = std::result::Result<T, String>;

/// Lets go of what the design holds for `folder` and below, which is going away (a session removed, a project deleted):
/// its servers stop, and its open canvases are forgotten so that a folder made later at the same path starts fresh.
pub fn forget_folder(app: &AppHandle, folder: &Path) {
    server::stop_folder(app, folder);
    tauri::Manager::state::<Canvases>(app).forget(folder);
}

/// The root the UI shows, which must still be the one the project's design lives in.
fn shown_root(store: &Store, project_id: &str, root: &str) -> Result<PathBuf> {
    let current = ui_root(store, project_id)?;
    if current == Path::new(root) {
        Ok(current)
    } else {
        Err("The design changed under you — reopen it.".into())
    }
}

#[tauri::command]
pub fn design_canvas_open(
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
) -> Result<CanvasState> {
    canvases.open(&ui_root(&store, &project_id)?)
}

#[tauri::command]
pub fn design_canvas_apply(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
    root: String,
    label: String,
    changes: Vec<Change>,
) -> Result<CanvasState> {
    let root = shown_root(&store, &project_id, &root)?;
    canvases.apply(Some(&app), &root, "you", &label, changes)
}

#[tauri::command]
pub fn design_canvas_undo(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
    root: String,
) -> Result<CanvasState> {
    canvases.undo(Some(&app), &shown_root(&store, &project_id, &root)?, "you")
}

#[tauri::command]
pub fn design_canvas_redo(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
    root: String,
) -> Result<CanvasState> {
    canvases.redo(Some(&app), &shown_root(&store, &project_id, &root)?, "you")
}

/// Reads the file again, for when the UI suspects it changed on disk.
#[tauri::command]
pub fn design_canvas_refresh(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
) -> Result<CanvasState> {
    canvases.refresh(Some(&app), &ui_root(&store, &project_id)?)
}

#[tauri::command]
pub fn design_canvas_history(
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
) -> Result<Vec<HistoryItem>> {
    Ok(canvases.history(&ui_root(&store, &project_id)?))
}

/// Adds a frame (and its twin) from the toolbar; no arguments but the URL gives the default desktop and phone pair.
#[tauri::command]
pub fn design_frame_add(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
    root: String,
    spec: NewFrame,
) -> Result<CanvasState> {
    let root = shown_root(&store, &project_id, &root)?;
    let canvas: Canvas = canvases.open(&root)?.canvas;
    let (changes, ids) = frame_changes(&canvas, &spec, &mut || {
        uuid::Uuid::new_v4().simple().to_string()[..8].to_owned()
    })?;
    let label = match ids.len() {
        1 => "Add a frame",
        _ => "Add frames",
    };
    canvases.apply(Some(&app), &root, "you", label, changes)
}

/// The text of a request header, percent-decoded (the UI sends it through `encodeURIComponent`).
fn header(request: &tauri::ipc::Request<'_>, name: &str) -> String {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(crate::terminal::urlencoding_decode)
        .unwrap_or_default()
}

/// Keeps what the UI rendered: a capture, a frame's thumbnail or an image asset, sent as the request's raw body with
/// the headers `project`, `kind` (`capture`, `thumbnail` or `asset`), `frame`, `name` and `root` (the copy it was
/// taken of: refused when the view moved to another one since). Answers the path below the root.
#[tauri::command]
pub fn design_media_save(request: tauri::ipc::Request<'_>, store: State<'_, Store>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the file's bytes.".into());
    };
    let project = header(&request, "project");
    let root = match header(&request, "root") {
        asked if asked.is_empty() => ui_root(&store, &project)?,
        asked => shown_root(&store, &project, &asked)?,
    };
    let (frame, name) = (header(&request, "frame"), header(&request, "name"));
    match header(&request, "kind").as_str() {
        "capture" => media::save_capture(&root, bytes, &name),
        "thumbnail" => media::save_thumbnail(&root, &frame, bytes),
        "asset" => media::save_asset(&root, bytes, &name),
        other => Err(format!("Unknown kind {other:?}.")),
    }
}

/// An image of the design as a `data:` URL.
#[tauri::command]
pub fn design_media_url(store: State<'_, Store>, project_id: String, file: String) -> Result<String> {
    media::data_url(&ui_root(&store, &project_id)?, &file)
}

/// Asks for an image file in a native dialog; answers its path, or nothing when cancelled.
#[tauri::command]
pub fn design_pick_image(store: State<'_, Store>, project_id: String) -> Result<Option<String>> {
    let root = ui_root(&store, &project_id)?;
    Ok(crate::folders::choose_image(&root))
}

/// Keeps the image at `path` (below the home folder) as an asset; answers its path below the root.
#[tauri::command]
pub fn design_asset_from_path(store: State<'_, Store>, project_id: String, path: String) -> Result<String> {
    media::asset_from_path(&ui_root(&store, &project_id)?, Path::new(&path), &crate::agents::home())
}

/// Saves an exported PNG (the raw body, header `name`) in `~/Downloads`; answers where.
#[tauri::command]
pub fn design_export_png(request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the image's bytes.".into());
    };
    let downloads = crate::agents::home().join("Downloads");
    media::export_png(bytes, &header(&request, "name"), &downloads).map(|p| p.to_string_lossy().into_owned())
}

/// How the project's dev server starts: what was saved, else a guess from its scripts, else nothing yet.
#[tauri::command]
pub fn design_server_config(store: State<'_, Store>, project_id: String) -> Result<server::DesignServerConfig> {
    let root = ui_root(&store, &project_id)?;
    Ok(server::config_for(&store, &project_id, &root).unwrap_or_default())
}

#[tauri::command]
pub fn design_server_set_config(
    store: State<'_, Store>,
    project_id: String,
    config: server::DesignServerConfig,
) -> Result<()> {
    store.write(|d| {
        let project = d
            .projects
            .iter_mut()
            .find(|p| p.id == project_id)
            .ok_or("Unknown project.")?;
        project.design_server = Some(config);
        Ok(())
    })
}

#[tauri::command]
pub fn design_server_start(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
) -> Result<server::ServerStatus> {
    server::start(&app, &project_id, &ui_root(&store, &project_id)?)
}

#[tauri::command]
pub fn design_server_stop(app: AppHandle, store: State<'_, Store>, project_id: String) -> Result<server::ServerStatus> {
    Ok(server::stop(&app, &ui_root(&store, &project_id)?))
}

#[tauri::command]
pub fn design_server_status(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
) -> Result<server::ServerStatus> {
    Ok(server::status(&app, &ui_root(&store, &project_id)?))
}

/// The UI's answer to a screenshot an agent asked for (`ava://design-capture`): the PNG as base64, or why it could not
/// take it.
#[tauri::command]
pub fn design_capture_done(
    request_id: String,
    png: Option<String>,
    error: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<()> {
    capture::done(&request_id, png, error, width, height)
}
