//! A canvas zoomed in stays sharp: WebKit draws the composited parts of a page (fixed bars, what scrolls) at the screen's
//! density and stretches them under a CSS transform, so the window's web view is told a denser screen meanwhile. The
//! page's layout does not change (its width and breakpoints are in CSS pixels).

/// The densest a window is drawn: a layer as large as the window takes 16 times its memory at 4.
const MAX_DENSITY: f64 = 4.0;

/// The density to draw at for `times` the screen's `native` one; None for the screen's own.
fn density(native: f64, times: f64) -> Option<f64> {
    let wanted = (native * times).min(MAX_DENSITY);
    (times > 1.0 && wanted > native).then_some(wanted)
}

#[tauri::command]
pub fn design_sharpness(webview: tauri::Webview, times: f64) -> Result<(), String> {
    let native = webview.window().scale_factor().map_err(|e| e.to_string())?;
    draw_at(&webview, density(native, times))
}

#[cfg(target_os = "macos")]
fn draw_at(webview: &tauri::Webview, density: Option<f64>) -> Result<(), String> {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};
    webview
        .with_webview(move |platform| {
            // SAFETY: the platform view is the WKWebView and this runs on the main thread; the setter is WebKit's own
            // and takes a CGFloat (0: the screen's density). A system without it is left alone.
            unsafe {
                let Some(view) = platform.inner().cast::<AnyObject>().as_ref() else {
                    return;
                };
                let known: Bool = msg_send![view, respondsToSelector: sel!(_setOverrideDeviceScaleFactor:)];
                if known.as_bool() {
                    let _: () = msg_send![view, _setOverrideDeviceScaleFactor: density.unwrap_or(0.0)];
                }
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn draw_at(_webview: &tauri::Webview, _density: Option<f64>) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::density;

    #[test]
    fn a_zoomed_canvas_is_drawn_denser_up_to_the_limit() {
        assert_eq!(density(1.0, 1.0), None);
        assert_eq!(density(1.0, 2.0), Some(2.0));
        assert_eq!(density(2.0, 2.0), Some(4.0));
        assert_eq!(density(2.0, 4.0), Some(4.0));
        assert_eq!(density(4.0, 2.0), None);
    }
}
