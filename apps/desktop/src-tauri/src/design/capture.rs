//! Screenshots of a design, taken by the UI (it has the DOM): the backend asks the page with an `ava://design-capture`
//! event and waits for its answer through `design_capture_done`.

// `request` and `Shot` are used by the MCP tools of Task 4.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard, mpsc};
use std::time::Duration;

use base64::Engine as _;
use serde_json::json;
use tauri::{AppHandle, Emitter};

type Result<T> = std::result::Result<T, String>;

/// What a request gets when the UI never answers.
const NO_ANSWER: &str = "AVA didn't answer: is it open?";

/// A screenshot: the PNG and the node's size in CSS pixels as the UI measured it (the PNG is larger by the pixel ratio).
#[derive(Debug, Clone, PartialEq)]
pub struct Shot {
    pub png: Vec<u8>,
    pub size: Option<(f64, f64)>,
}

/// The captures waiting for the UI: where to send each one's answer, by request id.
type Pending = HashMap<String, mpsc::Sender<Result<Shot>>>;

static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

fn pending() -> MutexGuard<'static, Pending> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Asks the UI for a PNG of the frame `frame` of the canvas of `root` (of the page `path` of that frame when given,
/// else its own URL) at the pixel `ratio`, and waits up to `timeout` for it. Call it without the canvas lock held: the
/// UI reads the canvas while it renders.
pub fn request(
    app: &AppHandle,
    root: &Path,
    frame: &str,
    path: Option<&str>,
    ratio: f64,
    timeout: Duration,
) -> Result<Shot> {
    wait(
        |id| {
            app.emit(
                "ava://design-capture",
                json!({
                    "requestId": id,
                    "root": root.to_string_lossy(),
                    "frameId": frame,
                    "path": path,
                    "ratio": ratio,
                }),
            )
            .map_err(|e| e.to_string())
        },
        timeout,
    )
}

/// Registers a capture, lets `emit` ask for it under its request id, and waits up to `timeout` for the answer.
fn wait(emit: impl FnOnce(&str) -> Result<()>, timeout: Duration) -> Result<Shot> {
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::channel();
    pending().insert(id.clone(), sender);
    let answer = emit(&id).and_then(|()| receiver.recv_timeout(timeout).map_err(|_| NO_ANSWER.to_owned())?);
    pending().remove(&id);
    answer
}

/// The UI's answer to the capture `request_id`: the PNG as base64 with the node's size in CSS pixels, or why it could
/// not take it.
pub fn done(
    request_id: &str,
    png: Option<String>,
    error: Option<String>,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<()> {
    let sender = pending()
        .remove(request_id)
        .ok_or("No screenshot is awaited under this id; it may have timed out.")?;
    let answer = match (png, error) {
        (_, Some(error)) => Err(error),
        (Some(png), None) => base64::engine::general_purpose::STANDARD
            .decode(png.as_bytes())
            .map(|png| Shot {
                png,
                size: width.zip(height).filter(|(w, h)| *w > 0.0 && *h > 0.0),
            })
            .map_err(|e| format!("The screenshot is not base64: {e}")),
        (None, None) => Err("The screenshot came back empty.".into()),
    };
    // The request may have given up in between; then nobody needs the answer.
    let _ = sender.send(answer);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_reaches_the_request() {
        let png = wait(
            |id| {
                let id = id.to_owned();
                std::thread::spawn(move || {
                    let data = base64::engine::general_purpose::STANDARD.encode([1, 2, 3]);
                    done(&id, Some(data), None, Some(390.0), Some(844.0)).unwrap();
                });
                Ok(())
            },
            Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(png.png, [1, 2, 3]);
        assert_eq!(png.size, Some((390.0, 844.0)));
    }

    #[test]
    fn an_error_or_silence_is_an_error() {
        let e = wait(
            |id| done(id, None, Some("The node is hidden.".into()), None, None),
            Duration::from_secs(5),
        )
        .unwrap_err();
        assert_eq!(e, "The node is hidden.");
        let e = wait(|_| Ok(()), Duration::from_millis(50)).unwrap_err();
        assert_eq!(e, "AVA didn't answer: is it open?");
        assert!(done("nobody-waits", None, None, None, None).is_err());
    }
}
