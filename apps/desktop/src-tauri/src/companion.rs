//! The companion: AVA, alive on the desktop. Which AVA it is (the app icon's by default, or one of its own) and the
//! time spent with it are kept in `ava.json`; its window over the desktop is here too. Every agent's own AVA (a bot's,
//! a session's) is drawn by the UI from a recipe, see `bots::Bot::ava`.

use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What the companion's time is counted under.
const AVA: &str = "ava";

/// An AVA as the 3D kit's parts: a body, eyes and accessories, by their ids in the kit's manifest. The background is
/// the app icon's own and never drawn on a character.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AvaLook {
    pub body: String,
    pub eyes: String,
    #[serde(default)]
    pub accessories: Vec<String>,
}

fn valid_part(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

impl AvaLook {
    /// Whether every part is named the way the kit names them: the UI falls back to the original for ones it lacks.
    pub fn valid(&self) -> bool {
        valid_part(&self.body)
            && valid_part(&self.eyes)
            && self.accessories.len() <= 12
            && self.accessories.iter().all(|a| valid_part(a))
    }
}

/// What the user chose, kept in `ava.json`.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Companion {
    /// The companion's own AVA; unset, it is the app icon's. (Files from the time of Codex pets still hold their
    /// `favourites`, `pet` and `assigned`: they are ignored.)
    #[serde(default)]
    pub ava: Option<AvaLook>,
    /// Day (`YYYY-MM-DD`, local) → who → seconds spent with it.
    #[serde(default)]
    pub time: BTreeMap<String, BTreeMap<String, u64>>,
}

fn valid_day(day: &str) -> bool {
    day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}

fn add_time(c: &mut Companion, day: &str, seconds: u64) -> Result<()> {
    if !valid_day(day) {
        return Err("A day is YYYY-MM-DD.".into());
    }
    *c.time
        .entry(day.to_owned())
        .or_default()
        .entry(AVA.to_owned())
        .or_default() += seconds.min(900);
    Ok(())
}

fn changed(app: &tauri::AppHandle, companion: &Companion) {
    let _ = app.emit("companion-changed", companion);
}

/// The companion's state.
#[tauri::command]
pub fn companion_state(store: State<'_, Store>) -> Companion {
    store.read(|d| d.companion.clone())
}

/// Gives the companion an AVA of its own, or `None` to follow the app icon again.
#[tauri::command]
pub fn set_companion_ava(app: tauri::AppHandle, store: State<'_, Store>, ava: Option<AvaLook>) -> Result<Companion> {
    if ava.as_ref().is_some_and(|a| !a.valid()) {
        return Err("This AVA has parts AVA does not know.".into());
    }
    let c = store.write(|d| {
        d.companion.ava = ava;
        Ok(d.companion.clone())
    })?;
    changed(&app, &c);
    Ok(c)
}

/// Adds time spent with the companion; at most 15 minutes a call.
#[tauri::command]
pub fn track_companion_time(app: tauri::AppHandle, store: State<'_, Store>, day: String, seconds: u64) -> Result<()> {
    let c = store.write(|d| {
        add_time(&mut d.companion, &day, seconds)?;
        Ok(d.companion.clone())
    })?;
    changed(&app, &c);
    Ok(())
}

// The desktop companion ------------------------------------------------------------------------------------------

/// The companion's own window when it roams the desktop (`companion.roam`): transparent, borderless and above
/// everything, on every Space, over the whole work area of a screen (the menu bar and the Dock left out), so the
/// companion can be carried anywhere on it, fall to the Dock's line and walk along it. Clicks go through it except on
/// the companion, whose box the page reports (`companion_hit`).
pub const WINDOW: &str = "companion";

/// Where the companion is in its window, in points, and whether it is held (then the whole window takes the mouse,
/// so a fast drag never slips off it).
#[derive(Debug, Clone, Copy, PartialEq)]
struct Hit {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    held: bool,
}

static HIT: Mutex<Option<Hit>> = Mutex::new(None);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

impl Hit {
    fn takes(&self, x: f64, y: f64) -> bool {
        self.held || (x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height)
    }
}

/// The work area of the screen AVA's window is on, in logical points: x, y, width, height.
fn work_area(app: &tauri::AppHandle) -> Option<(f64, f64, f64, f64)> {
    let main = app.get_webview_window("main");
    let monitor = main
        .as_ref()
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Some((
        f64::from(area.position.x) / scale,
        f64::from(area.position.y) / scale,
        f64::from(area.size.width) / scale,
        f64::from(area.size.height) / scale,
    ))
}

/// Shows the companion on the desktop, over the work area of the screen AVA's window is on, or hides it.
#[tauri::command]
pub fn companion_window(app: tauri::AppHandle, show: bool) -> Result<()> {
    let existing = app.get_webview_window(WINDOW);
    if !show {
        // Closed, not hidden: its webview holds 80 to 150 MB, and the next one asks for its view when it loads.
        if let Some(window) = existing {
            window.destroy().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let (x, y, w, h) = work_area(&app).ok_or("No screen to show the companion on.")?;
    let window = match existing {
        Some(window) => window,
        None => WebviewWindowBuilder::new(&app, WINDOW, WebviewUrl::App("index.html?window=companion".into()))
            .title("Companion")
            .inner_size(w, h)
            .position(x, y)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            // Never the key window: showing the companion must not take the keyboard from what the user types in.
            .focusable(false)
            .focused(false)
            .accept_first_mouse(true)
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?,
    };
    window.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    window
        .set_position(LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    if !window.is_visible().unwrap_or(false) {
        // Clicks go through until the cursor is on the companion.
        let _ = window.set_ignore_cursor_events(true);
        window.show().map_err(|e| e.to_string())?;
    }
    watch_cursor(app);
    Ok(())
}

/// Where the companion is in its window, in points, and whether it is held, each time it moves.
#[tauri::command]
pub fn companion_hit(x: f64, y: f64, width: f64, height: f64, held: bool) {
    let hit = [x, y, width, height].iter().all(|v| v.is_finite()).then_some(Hit {
        x,
        y,
        width,
        height,
        held,
    });
    *HIT.lock().unwrap_or_else(|e| e.into_inner()) = hit;
}

/// Lets clicks through the window except on the companion, and tells the page where the cursor is (for its eyes and
/// to know you are there): a window that ignores the mouse gets no events, so the cursor is read from the system a
/// few times a second.
fn watch_cursor(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let mut over: Option<bool> = None;
        let mut last: Option<(f64, f64)> = None;
        while let Some(window) = app.get_webview_window(WINDOW) {
            if !window.is_visible().unwrap_or(false) {
                over = None;
                std::thread::sleep(Duration::from_millis(400));
                continue;
            }
            std::thread::sleep(Duration::from_millis(50));
            let (Ok(cursor), Ok(at), Ok(scale)) =
                (app.cursor_position(), window.outer_position(), window.scale_factor())
            else {
                continue;
            };
            let (cx, cy) = (
                (cursor.x - f64::from(at.x)) / scale,
                (cursor.y - f64::from(at.y)) / scale,
            );
            let hit = *HIT.lock().unwrap_or_else(|e| e.into_inner());
            let now = hit.is_some_and(|h| h.takes(cx, cy));
            if over != Some(now) {
                over = Some(now);
                let _ = window.set_ignore_cursor_events(!now);
            }
            if last != Some((cx, cy)) {
                last = Some((cx, cy));
                let _ = window.emit_to(WINDOW, "companion-cursor", [cx, cy]);
            }
        }
        WATCHING.store(false, Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_is_capped_and_checked() {
        let mut c = Companion::default();
        add_time(&mut c, "2026-12-09", 5000).unwrap();
        add_time(&mut c, "2026-12-09", 60).unwrap();
        assert_eq!(c.time["2026-12-09"][AVA], 960);
        assert!(add_time(&mut c, "yesterday", 1).is_err());
    }

    #[test]
    fn the_window_takes_the_mouse_on_the_companion_only() {
        let hit = Hit {
            x: 100.0,
            y: 500.0,
            width: 80.0,
            height: 80.0,
            held: false,
        };
        assert!(hit.takes(100.0, 500.0));
        assert!(hit.takes(179.0, 579.0));
        assert!(!hit.takes(180.0, 540.0));
        assert!(!hit.takes(20.0, 20.0));
        assert!(Hit { held: true, ..hit }.takes(20.0, 20.0));
    }

    #[test]
    fn an_ava_is_checked_by_its_parts() {
        let ava = |body: &str, accessories: &[&str]| AvaLook {
            body: body.into(),
            eyes: "eyes-happy".into(),
            accessories: accessories.iter().map(|a| (*a).to_owned()).collect(),
        };
        assert!(ava("body-original", &["acc-laptop"]).valid());
        assert!(!ava("../body", &[]).valid());
        assert!(!ava("", &[]).valid());
        assert!(!ava("body-original", &["Acc Laptop"]).valid());
        assert!(!ava("body-original", &["a"; 13]).valid());
    }

    #[test]
    fn old_files_with_codex_pets_still_load() {
        let c: Companion = serde_json::from_str(
            r#"{"favourites":["boba"],"pet":"boba","assigned":{"p|member:1":"boba"},"seeded":true,"time":{"2026-12-09":{"boba":60}}}"#,
        )
        .unwrap();
        assert_eq!(c.ava, None);
        assert_eq!(c.time["2026-12-09"]["boba"], 60);
    }
}
