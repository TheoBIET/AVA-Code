//! The app icon chosen in Settings › Appearance: macOS shows it in the Dock while AVA runs.

use base64::Engine;

/// Sets the Dock icon from a PNG, as base64; `None` puts back the icon of the app bundle.
#[tauri::command]
pub fn set_app_icon(app: tauri::AppHandle, png: Option<String>) -> Result<(), String> {
    let bytes = match png {
        Some(png) => Some(
            base64::engine::general_purpose::STANDARD
                .decode(png.trim())
                .map_err(|e| format!("not an image: {e}"))?,
        ),
        None => None,
    };
    #[cfg(target_os = "macos")]
    app.run_on_main_thread(move || dock::set(bytes.as_deref()))
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = (app, bytes);
    Ok(())
}

#[cfg(target_os = "macos")]
mod dock {
    use objc2::AllocAnyThread;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    /// Runs on the main thread, as AppKit wants.
    pub fn set(png: Option<&[u8]>) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let app = NSApplication::sharedApplication(mtm);
        let image = png.and_then(|png| NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(png)));
        unsafe { app.setApplicationIconImage(image.as_deref()) };
    }
}

// Grounds for the app icon made by Codex's image generation, from the user's words. Kept in the app data dir
// (`icon-backgrounds/<id>.<ext>`, the words in `<id>.txt`); the page draws AVA over the chosen one.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;
use tauri::{Manager, State};

use crate::agents::{self, AgentKind};
use crate::store::Store;

const IMAGE_TYPES: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
/// The most kept: each is a megabyte or two.
const KEPT: usize = 12;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconBackground {
    id: String,
    prompt: String,
    /// A `data:` URL.
    url: String,
}

fn backgrounds_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("icon-backgrounds");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_TYPES.contains(&e.to_ascii_lowercase().as_str()))
}

fn read_background(path: &Path) -> Option<IconBackground> {
    let id = path.file_stem()?.to_str()?.to_owned();
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    let bytes = std::fs::read(path).ok()?;
    let mime = if ext == "jpg" { "jpeg" } else { &ext };
    Some(IconBackground {
        prompt: std::fs::read_to_string(path.with_extension("txt")).unwrap_or_default(),
        url: format!(
            "data:image/{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
        id,
    })
}

/// The images in `dir`, newest first.
fn images_in(dir: &Path) -> Vec<(SystemTime, PathBuf)> {
    let mut found: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| is_image(p))
        .filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p)))
        .collect();
    found.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    found
}

/// The newest image under `dir`, at any depth, made at `since` or later: what Codex just generated.
fn newest_image(dir: &Path, since: SystemTime) -> Option<PathBuf> {
    let mut best: Option<(SystemTime, PathBuf)> = None;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if is_image(&path)
                && let Ok(modified) = entry.metadata().and_then(|m| m.modified())
                && modified >= since
                && best.as_ref().is_none_or(|(t, _)| modified > *t)
            {
                best = Some((modified, path));
            }
        }
    }
    best.map(|(_, path)| path)
}

/// The grounds made so far, newest first.
#[tauri::command]
pub fn icon_backgrounds(app: tauri::AppHandle) -> Result<Vec<IconBackground>, String> {
    let dir = backgrounds_dir(&app)?;
    Ok(images_in(&dir).iter().filter_map(|(_, p)| read_background(p)).collect())
}

#[tauri::command]
pub fn delete_icon_background(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Not a background.".into());
    }
    let dir = backgrounds_dir(&app)?;
    for ext in IMAGE_TYPES.iter().chain(&["txt"]) {
        let _ = std::fs::remove_file(dir.join(format!("{id}.{ext}")));
    }
    Ok(())
}

/// Asks Codex, with the active account, for a square ground described by `prompt`; a minute or two.
#[tauri::command]
pub async fn generate_icon_background(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    prompt: String,
) -> Result<IconBackground, String> {
    let words = prompt.trim().to_owned();
    if words.is_empty() {
        return Err("Describe the background.".into());
    }
    let (program, env) = agents::launch_for(&store, AgentKind::Codex, None)?;
    let codex_home = env
        .iter()
        .find(|(key, _)| key == "CODEX_HOME")
        .and_then(|(_, value)| value.clone())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("CODEX_HOME").map(PathBuf::from))
        .unwrap_or_else(|| agents::home().join(".codex"));
    let dir = backgrounds_dir(&app)?;
    crate::github::blocking(move || {
        use std::io::Write;
        use crate::wsl::Command;
        use std::process::Stdio;

        let scratch = std::env::temp_dir().join(format!("ava-icon-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&scratch).map_err(|e| e.to_string())?;
        let started = SystemTime::now();
        let instruction = format!(
            "Use your image generation tool to make one square image, 1024 by 1024: the background of a macOS app \
             icon. {words}\n\nIt fills the whole square, edge to edge, with no border, frame, rounded corners, text, \
             letters or logo: AVA, a small round character, goes on top of it, so keep its middle calm enough for that. Then copy the \
             image into the current folder as background.png. Do nothing else."
        );
        let mut command = Command::new(&program);
        command
            .current_dir(&scratch)
            .args(["exec", "--skip-git-repo-check", "--sandbox", "workspace-write", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        for (key, value) in &env {
            match value {
                Some(v) => command.env(key, v),
                None => command.env_remove(key),
            };
        }
        let mut child = command.spawn().map_err(|e| format!("Codex did not start: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(instruction.as_bytes()).map_err(|e| e.to_string())?;
        }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        let made =
            newest_image(&scratch, started).or_else(|| newest_image(&codex_home.join("generated_images"), started));
        let result = match made {
            Some(path) => {
                let id = uuid::Uuid::new_v4().to_string();
                let ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("png")
                    .to_ascii_lowercase();
                let target = dir.join(format!("{id}.{ext}"));
                std::fs::copy(&path, &target).map_err(|e| e.to_string())?;
                std::fs::write(dir.join(format!("{id}.txt")), &words).map_err(|e| e.to_string())?;
                // The oldest go past the limit.
                for (_, old) in images_in(&dir).iter().skip(KEPT) {
                    let _ = std::fs::remove_file(old);
                    let _ = std::fs::remove_file(old.with_extension("txt"));
                }
                read_background(&target).ok_or_else(|| "The image could not be read.".to_owned())
            }
            None => {
                let error = String::from_utf8_lossy(&output.stderr);
                Err(format!(
                    "Codex made no image. {}",
                    error.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or_default()
                ))
            }
        };
        let _ = std::fs::remove_dir_all(&scratch);
        result
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_image_codex_just_made() {
        let dir = std::env::temp_dir().join(format!("ava-icon-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("session/a")).unwrap();
        std::fs::write(dir.join("old.png"), b"x").unwrap();
        let since = SystemTime::now();
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.join("session/a/ig_1.png"), b"x").unwrap();
        std::fs::write(dir.join("session/a/notes.txt"), b"x").unwrap();
        assert_eq!(newest_image(&dir, since), Some(dir.join("session/a/ig_1.png")));
        assert_eq!(newest_image(&dir.join("missing"), since), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
