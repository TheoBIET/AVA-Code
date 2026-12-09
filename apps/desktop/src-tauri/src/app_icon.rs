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
