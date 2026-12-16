//! Pop-out windows: a session (its agents' terminals and chats) or one chat in a native window of its own. The window
//! loads the same page with `?window=popout&id=<label>`, which draws only that pane; what it shows (`spec`, the page's
//! own description of the tabs and their processes) is kept here until it closes. Terminals and chats stay the same
//! processes: the pop-out attaches to them (`terminal_attach`, `chat_attach`), and when it closes the main window is
//! told (`popout-closed`) and takes them back. The window plugin remembers each window's size and place by its label,
//! which the page derives from the session or the chat, so a session's window opens where it was last. The main window
//! updates what an open one shows as the session's tabs change (`popout_update`).

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

type Result<T> = std::result::Result<T, String>;

/// Labels of pop-out windows start with this: their capability (`capabilities/popout.json`) matches it.
pub const PREFIX: &str = "popout-";

/// What each open pop-out window shows, by its label.
#[derive(Default)]
pub struct Popouts(Mutex<HashMap<String, serde_json::Value>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Closed {
    label: String,
}

/// Whether `label` names a pop-out window: the prefix, then letters, digits and dashes.
pub fn is_popout(label: &str) -> bool {
    label.strip_prefix(PREFIX).is_some_and(|rest| {
        (1..=80).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

/// A window title of a reasonable length.
fn title_of(title: &str) -> String {
    let title = title.trim();
    if title.is_empty() {
        return "AVA Code".into();
    }
    title.chars().take(120).collect()
}

/// Opens the pop-out window `label` with its title, showing `spec`; one already open comes to the front instead, with
/// what it shows replaced.
#[tauri::command]
pub fn popout_open(
    app: AppHandle,
    popouts: State<'_, Popouts>,
    label: String,
    title: String,
    spec: serde_json::Value,
) -> Result<()> {
    if !is_popout(&label) {
        return Err("That is not a pop-out window.".into());
    }
    let title = title_of(&title);
    popouts
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(label.clone(), spec);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_title(&title);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit_to(&label, "popout-spec", ());
        return Ok(());
    }
    let url = WebviewUrl::App(format!("index.html?window=popout&id={label}").into());
    let builder = WebviewWindowBuilder::new(&app, &label, url)
        .title(&title)
        .inner_size(880.0, 640.0)
        .min_inner_size(420.0, 300.0)
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 18.0));
    // Windows: no frame, the page draws its caption buttons (`WindowControls`) as the main window's does.
    #[cfg(windows)]
    let builder = builder.decorations(false);
    let window = builder.build().map_err(|e| format!("Could not open the window: {e}"))?;
    if let Some(color) = crate::canvas_color(&app) {
        let _ = window.set_background_color(Some(color));
    }
    Ok(())
}

/// Changes what the pop-out window `label` shows (the main window's tabs changed) and its title, without bringing it to
/// the front. Nothing once it has closed.
#[tauri::command]
pub fn popout_update(
    app: AppHandle,
    popouts: State<'_, Popouts>,
    label: String,
    title: String,
    spec: serde_json::Value,
) {
    if !replace(&popouts, &label, spec) {
        return;
    }
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_title(&title_of(&title));
        let _ = window.emit_to(&label, "popout-spec", ());
    }
}

/// Puts `spec` in place of what the open window `label` shows; false when it is not open.
fn replace(popouts: &Popouts, label: &str, spec: serde_json::Value) -> bool {
    let mut open = popouts.0.lock().unwrap_or_else(|e| e.into_inner());
    open.get_mut(label).map(|shown| *shown = spec).is_some()
}

/// What the pop-out window `label` shows; `None` once it has closed.
#[tauri::command]
pub fn popout_spec(popouts: State<'_, Popouts>, label: String) -> Option<serde_json::Value> {
    popouts.0.lock().unwrap_or_else(|e| e.into_inner()).get(&label).cloned()
}

/// Closes the pop-out window `label`: what it showed goes back to the main window.
#[tauri::command]
pub fn popout_close(app: AppHandle, label: String) -> Result<()> {
    if !is_popout(&label) {
        return Err("That is not a pop-out window.".into());
    }
    match app.get_webview_window(&label) {
        Some(window) => window.close().map_err(|e| e.to_string()),
        // Already gone: the main window still has to hear it.
        None => {
            closed(&app, &label);
            Ok(())
        }
    }
}

/// Brings the pop-out window `label` to the front.
#[tauri::command]
pub fn popout_focus(app: AppHandle, label: String) -> Result<()> {
    let window = app
        .get_webview_window(&label)
        .filter(|_| is_popout(&label))
        .ok_or("This window has closed.")?;
    let _ = window.unminimize();
    window.set_focus().map_err(|e| e.to_string())
}

/// The pop-out window `label` has gone: forgotten, and the main window takes back what it showed.
pub fn closed(app: &AppHandle, label: &str) {
    if let Some(popouts) = app.try_state::<Popouts>() {
        popouts.0.lock().unwrap_or_else(|e| e.into_inner()).remove(label);
    }
    let _ = app.emit(
        "popout-closed",
        Closed {
            label: label.to_owned(),
        },
    );
}

/// Closes every pop-out window: they do not outlive the main one.
pub fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if is_popout(&label) {
            let _ = window.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_its_labels() {
        assert!(is_popout("popout-session-1a2b3c"));
        assert!(is_popout("popout-chat-4f0d"));
        assert!(!is_popout("popout-"));
        assert!(!is_popout("main"));
        assert!(!is_popout("companion"));
        assert!(!is_popout("popout-a/b"));
        assert!(!is_popout(&format!("popout-{}", "a".repeat(81))));
    }

    #[test]
    fn only_an_open_window_is_updated() {
        let popouts = Popouts::default();
        let label = "popout-session-1a2b3c";
        assert!(!replace(&popouts, label, serde_json::json!({ "tabs": [] })));
        popouts.0.lock().unwrap().insert(label.into(), serde_json::json!({}));
        assert!(replace(&popouts, label, serde_json::json!({ "tabs": [1] })));
        assert_eq!(popouts.0.lock().unwrap()[label]["tabs"][0], 1);
    }

    #[test]
    fn titles_are_short_and_never_empty() {
        assert_eq!(title_of("  "), "AVA Code");
        assert_eq!(title_of(" Stripe Elements "), "Stripe Elements");
        assert_eq!(title_of(&"x".repeat(300)).chars().count(), 120);
    }
}
