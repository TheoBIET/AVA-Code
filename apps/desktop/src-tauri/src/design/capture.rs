//! Screenshots of a design, taken by the UI (it has the DOM): the backend asks the page with an `ava://design-capture`
//! event and waits for its answer through `design_capture_done`.

// `request` and `Shot` are used by the MCP tools of Task 4.
#![allow(dead_code)]

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard, mpsc};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::canvas::Canvas;
use super::open::Canvases;
use super::server::{self, ServerStatus};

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

/// Asks the UI for a PNG of the frame `frame` of the canvas of `root` (of the element at the CSS selector `path` in its
/// page when given, else its whole viewport) at the pixel `ratio`, and waits up to `timeout` for it. Call it without the
/// canvas lock held: it reads the canvas to tell the UI the frame's page and size.
pub fn request(
    app: &AppHandle,
    root: &Path,
    frame: &str,
    path: Option<&str>,
    ratio: f64,
    timeout: Duration,
) -> Result<Shot> {
    let canvas = app.state::<Canvases>().open(root).map(|s| s.canvas).ok();
    let status = server::status(app, root);
    wait(
        |id| {
            app.emit(
                "ava://design-capture",
                payload(id, root, frame, path, ratio, canvas.as_ref(), &status),
            )
            .map_err(|e| e.to_string())
        },
        timeout,
    )
}

/// The event asking for a capture: what to capture, and what the UI needs to load the frame when it is not on screen
/// (its page and viewport, null when the canvas has no such frame, and the root's design server).
fn payload(
    id: &str,
    root: &Path,
    frame: &str,
    path: Option<&str>,
    ratio: f64,
    canvas: Option<&Canvas>,
    server: &ServerStatus,
) -> Value {
    let found = canvas
        .and_then(|c| c.find_frame(frame))
        .map(|(_, f)| json!({ "url": f.url, "width": f.width, "height": f.height }));
    json!({
        "requestId": id,
        "root": root.to_string_lossy(),
        "frameId": frame,
        "path": path,
        "ratio": ratio,
        "frame": found,
        "server": server,
    })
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
    fn the_request_says_where_the_frame_loads() {
        let canvas: Canvas = serde_json::from_value(json!({
            "version": 1,
            "pages": [{ "id": "p", "name": "Page", "sections": [], "images": [], "frames": [
                { "id": "b", "name": "B", "url": "/checkout", "x": 0, "y": 0, "width": 390, "height": 844, "z": 1 }
            ]}]
        }))
        .unwrap();
        let status = ServerStatus {
            state: server::ServerState::Running,
            folder: "/work/shop".into(),
            command: "pnpm dev".into(),
            upstream: Some("http://localhost:3000".into()),
            proxy: Some("http://127.0.0.1:5555".into()),
            terminal: Some(3),
            log: vec![],
            error: None,
            exit_code: None,
        };
        let root = Path::new("/work/shop");
        let p = payload("r1", root, "b", Some("button.pay"), 2.0, Some(&canvas), &status);
        assert_eq!(p["frameId"], "b");
        assert_eq!(p["path"], "button.pay");
        assert_eq!(
            p["frame"],
            json!({ "url": "/checkout", "width": 390.0, "height": 844.0 })
        );
        assert_eq!(p["server"]["proxy"], "http://127.0.0.1:5555");
        assert_eq!(p["server"]["state"], "running");
        let unknown = payload("r2", root, "nope", None, 1.0, Some(&canvas), &status);
        assert!(unknown["frame"].is_null());
        assert!(unknown["path"].is_null());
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
