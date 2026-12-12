//! The Design view's backend: design documents (`design/*.design.json` in a project's repository) that agents edit
//! through MCP tools and the user edits by hand.

pub mod capture;
pub mod change;
pub mod codegen;
pub mod diff;
pub mod docs;
pub mod mcp;
pub mod model;
pub mod tokens;

use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};

use crate::github::blocking;
use crate::store::Store;
use change::Change;
use docs::{DesignFile, DesignState, Designs, HistoryItem, file_path, ui_root};

type Result<T> = std::result::Result<T, String>;

/// The author of the batches made by hand in the Design view.
const YOU: &str = "you";

// The commands are async and do their file work on a blocking thread, so the main thread never waits on the disk or
// on the `Designs` lock (an agent's batch may hold it).

/// The design file the view means: `file` (`design/<name>.design.json`) in the view's copy of the project.
fn view_file(store: &Store, project_id: &str, file: Option<&str>) -> Result<PathBuf> {
    file_path(&ui_root(store, project_id)?, file)
}

/// What a hand edit gets when the view's copy of the project moved (a session or a repository was picked) since the
/// view opened its design.
const MOVED: &str = "The design changed under you — reopen it.";

/// `path`, the file the view's copy holds now, when it is the one the view shows (`expected`, an absolute path);
/// refused otherwise, so an edit never lands in a copy the user cannot see.
fn expected_file(path: PathBuf, expected: &str) -> Result<PathBuf> {
    if path.as_path() == std::path::Path::new(expected) {
        Ok(path)
    } else {
        Err(MOVED.into())
    }
}

/// Runs `f` with the open designs on a blocking thread.
async fn with_designs<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppHandle, &Designs) -> Result<T> + Send + 'static,
) -> Result<T> {
    blocking(move || f(&app, &app.state::<Designs>())).await
}

/// The project's design files in the view's copy, sorted, each with its screen count.
#[tauri::command]
pub async fn design_files(store: State<'_, Store>, project_id: String) -> Result<Vec<DesignFile>> {
    let root = ui_root(&store, &project_id)?;
    blocking(move || Ok(docs::list(&root))).await
}

/// The absolute path the design file `file` has, or would have, in the view's copy: what the view matches the
/// `ava://design` events and the folder watcher's changes against, before the file exists too.
#[tauri::command]
pub fn design_path(store: State<'_, Store>, project_id: String, file: Option<String>) -> Result<String> {
    Ok(view_file(&store, &project_id, file.as_deref())?
        .to_string_lossy()
        .into_owned())
}

/// Opens a design file (`design/app.design.json` when `file` is omitted); `Err("No design yet")` when it is missing.
#[tauri::command]
pub async fn design_open(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    let path = view_file(&store, &project_id, file.as_deref())?;
    with_designs(app, move |_, designs| designs.open(&path)).await
}

/// Creates `design/<slug of name>.design.json`, blank, and opens it; refused when it exists.
#[tauri::command]
pub async fn design_create(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    name: String,
) -> Result<DesignState> {
    let slug = crate::projects::slug(&name);
    if slug.is_empty() {
        return Err("Name the design.".into());
    }
    let path = view_file(&store, &project_id, Some(&format!("design/{slug}.design.json")))?;
    with_designs(app, move |_, designs| designs.create(&path)).await
}

/// Applies a batch made by hand. `expected` is the absolute path of the file the view shows: the batch is refused when
/// the view's copy is another one now.
#[tauri::command]
pub async fn design_apply(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    expected: String,
    label: String,
    changes: Vec<Change>,
) -> Result<DesignState> {
    let path = expected_file(view_file(&store, &project_id, file.as_deref())?, &expected)?;
    with_designs(app, move |app, designs| {
        designs.apply(Some(app), &path, YOU, &label, changes)
    })
    .await
}

/// Undoes the file's last batch, whoever made it; `expected` as for `design_apply`.
#[tauri::command]
pub async fn design_undo(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    expected: String,
) -> Result<DesignState> {
    let path = expected_file(view_file(&store, &project_id, file.as_deref())?, &expected)?;
    with_designs(app, move |app, designs| designs.undo(Some(app), &path)).await
}

/// Redoes the file's first undone batch; `expected` as for `design_apply`.
#[tauri::command]
pub async fn design_redo(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    expected: String,
) -> Result<DesignState> {
    let path = expected_file(view_file(&store, &project_id, file.as_deref())?, &expected)?;
    with_designs(app, move |app, designs| designs.redo(Some(app), &path)).await
}

/// Reads the file again if it changed on disk.
#[tauri::command]
pub async fn design_refresh(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
) -> Result<DesignState> {
    let path = view_file(&store, &project_id, file.as_deref())?;
    with_designs(app, move |app, designs| designs.refresh(Some(app), &path)).await
}

/// The file's history, oldest first, after reading it again if it changed on disk.
#[tauri::command]
pub async fn design_history(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
) -> Result<Vec<HistoryItem>> {
    let path = view_file(&store, &project_id, file.as_deref())?;
    with_designs(app, move |app, designs| {
        designs.refresh(Some(app), &path)?;
        Ok(designs.history(&path))
    })
    .await
}

/// The repository's own theme (CSS variables of its stylesheets) for the design `file`: the files the design names, or
/// the ones found in the project when it names none (or does not exist yet).
#[tauri::command]
pub async fn design_repo_tokens(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
) -> Result<tokens::RepoTokens> {
    let root = ui_root(&store, &project_id)?;
    let path = file_path(&root, file.as_deref())?;
    with_designs(app, move |_, designs| {
        let theme_files = designs.open(&path).map(|s| s.doc.theme_files).unwrap_or_default();
        Ok(tokens::read_repo_tokens(&root, &theme_files))
    })
    .await
}

/// A node of the design as code: React + Tailwind or HTML. `node` is the node's id, a screen or anything inside one;
/// the code uses the repository's own Tailwind colour classes where the design's tokens map to them.
#[tauri::command]
pub async fn design_code(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    node: String,
    format: codegen::Format,
) -> Result<String> {
    let root = ui_root(&store, &project_id)?;
    let path = file_path(&root, file.as_deref())?;
    with_designs(app, move |_, designs| {
        let doc = designs.open(&path)?.doc;
        let repo = tokens::read_repo_tokens(&root, &doc.theme_files);
        codegen::generate(&doc, &node, &repo, format)
    })
    .await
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

/// What the UI needs to render a node for a screenshot: the open design and the repository's theme it names.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSource {
    pub state: DesignState,
    pub repo_tokens: tokens::RepoTokens,
}

/// The repository root of a design file: `<root>/design/<name>.design.json`.
fn root_of_file(file: &std::path::Path) -> Result<&std::path::Path> {
    file.parent()
        .and_then(std::path::Path::parent)
        .ok_or_else(|| "That design isn't in a design/ folder.".to_owned())
}

/// The design at `path` and its repository's theme, when it is one of the open designs.
fn capture_source(designs: &Designs, path: &std::path::Path) -> Result<CaptureSource> {
    if !designs.is_open(path) {
        return Err("That design isn't open.".into());
    }
    let state = designs.open(path)?;
    let repo_tokens = tokens::read_repo_tokens(root_of_file(path)?, &state.doc.theme_files);
    Ok(CaptureSource { state, repo_tokens })
}

/// The design file at an absolute path, for a screenshot an agent asked for. Only designs already open in `Designs`
/// (the backend asked about one, so it is) can be read this way.
#[tauri::command]
pub async fn design_open_path(app: AppHandle, file: String) -> Result<CaptureSource> {
    with_designs(app, move |_, designs| {
        capture_source(designs, std::path::Path::new(&file))
    })
    .await
}

/// The system's file picker for an image to put in a design, opened in the view's copy of the project; `None` when
/// cancelled.
#[tauri::command]
pub async fn design_pick_image(store: State<'_, Store>, project_id: String) -> Result<Option<String>> {
    let start = ui_root(&store, &project_id).unwrap_or_else(|_| crate::folders::default_root());
    blocking(move || Ok(crate::folders::choose_image(&start))).await
}

/// Copies an image the user picked (`source_path`) into `design/assets/` of the view's copy and returns the `src` to
/// give an image node. `file` is the design it is for.
#[tauri::command]
pub async fn design_add_asset(
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    source_path: String,
) -> Result<String> {
    let root = ui_root(&store, &project_id)?;
    file_path(&root, file.as_deref())?;
    blocking(move || mcp::add_asset(&root, std::path::Path::new(&source_path), None, None)).await
}

/// The largest image `design_asset_url` reads, as in `mcp::add_asset`.
const MAX_ASSET_BYTES: u64 = 10 * 1024 * 1024;

/// The MIME type of an image file by its extension.
fn asset_mime(ext: &str) -> Option<&'static str> {
    Some(match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

/// An image of the design (`src` under `design/assets/` of `root`) as a `data:` URL. Refuses anything outside that
/// folder, a missing file, a file that is not an image and one over 10 MB.
fn asset_data_url(root: &std::path::Path, src: &str) -> Result<String> {
    use base64::Engine;
    if !src.starts_with("design/assets/") || src.split(['/', '\\']).any(|part| part == "..") {
        return Err("An image must live under design/assets/.".into());
    }
    let path = root.join(src);
    let mime = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(asset_mime)
        .ok_or_else(|| format!("{src} is not an image (png, jpg, gif, webp or svg)."))?;
    let meta = std::fs::metadata(&path).map_err(|_| format!("{src} does not exist."))?;
    if !meta.is_file() {
        return Err(format!("{src} is not a file."));
    }
    if meta.len() > MAX_ASSET_BYTES {
        return Err(format!("{src} is larger than 10 MB."));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// An image node's file as a `data:` URL the webview can show (the app has no asset protocol). `src` is the node's
/// `src`, below the root of the view's copy; `file` is the design it belongs to. With an empty `project_id`, `file` is
/// the absolute path of an open design instead (screenshots).
#[tauri::command]
pub async fn design_asset_url(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
    src: String,
) -> Result<String> {
    // A screenshot is rendered without a project: it names the design by its absolute path, which must be an open one.
    if project_id.is_empty() {
        let path = PathBuf::from(file.ok_or("That design isn't open.")?);
        return with_designs(app, move |_, designs| {
            if !designs.is_open(&path) {
                return Err("That design isn't open.".into());
            }
            asset_data_url(root_of_file(&path)?, &src)
        })
        .await;
    }
    let root = ui_root(&store, &project_id)?;
    file_path(&root, file.as_deref())?;
    blocking(move || asset_data_url(&root, &src)).await
}

#[cfg(test)]
mod asset_tests {
    use super::*;

    #[test]
    fn asset_url_refuses_paths_outside_assets() {
        let root = std::env::temp_dir();
        assert!(asset_data_url(&root, "../x.png").is_err());
        assert!(asset_data_url(&root, "design/assets/../../x.png").is_err());
        assert!(asset_data_url(&root, "other/x.png").is_err());
    }

    #[test]
    fn asset_url_encodes_an_image() {
        let dir = std::env::temp_dir().join(format!("ava-asset-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("design/assets")).unwrap();
        std::fs::write(dir.join("design/assets/a.png"), [1u8, 2, 3]).unwrap();
        assert_eq!(
            asset_data_url(&dir, "design/assets/a.png").unwrap(),
            "data:image/png;base64,AQID"
        );
        assert!(asset_data_url(&dir, "design/assets/a.txt").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod expected_tests {
    use super::*;

    #[test]
    fn a_hand_edit_refuses_another_copy_of_the_design() {
        let a = PathBuf::from("/a/design/app.design.json");
        assert_eq!(expected_file(a.clone(), "/a/design/app.design.json").unwrap(), a);
        assert_eq!(
            expected_file(a.clone(), "/b/design/app.design.json").unwrap_err(),
            "The design changed under you — reopen it."
        );
        assert_eq!(
            expected_file(a, "").unwrap_err(),
            "The design changed under you — reopen it."
        );
    }
}

#[cfg(test)]
mod capture_tests {
    use super::*;

    #[test]
    fn capture_source_refuses_a_design_that_is_not_open() {
        let designs = Designs::default();
        let path = std::env::temp_dir().join("nowhere/design/x.design.json");
        assert_eq!(capture_source(&designs, &path).unwrap_err(), "That design isn't open.");
        assert_eq!(
            root_of_file(&path).unwrap(),
            std::env::temp_dir().join("nowhere").as_path()
        );
    }
}
