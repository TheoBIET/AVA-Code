//! The Design view's backend. v2 is a code canvas (Tasks 2+); until then only the screenshot round trip stays.

// Used by the canvas commands and the MCP tools of Tasks 3 and 4.
#[allow(dead_code)]
pub mod canvas;
pub mod capture;
// Used by the canvas commands and the MCP tools of Tasks 3 and 4.
#[allow(dead_code)]
pub mod edit;
// Used by the canvas commands and the MCP tools of Tasks 3 and 4.
#[allow(dead_code)]
pub mod layout;

type Result<T> = std::result::Result<T, String>;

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
