//! Screenshots of a design, taken by the UI (it has the DOM): the backend asks the page with an `ava://design-capture`
//! event and waits for its answer through `design_capture_done`.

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

/// The captures waiting for the UI: where to send each one's answer, by request id.
type Pending = HashMap<String, mpsc::Sender<Result<Vec<u8>>>>;

static PENDING: LazyLock<Mutex<Pending>> = LazyLock::new(Default::default);

fn pending() -> MutexGuard<'static, Pending> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Asks the UI for a PNG of `node` in the design file `file` and waits up to `timeout` for it. Call it without the
/// `Designs` lock held: the UI reads the design while it renders.
pub fn request(app: &AppHandle, file: &Path, node: &str, timeout: Duration) -> Result<Vec<u8>> {
    wait(
        |id| {
            app.emit(
                "ava://design-capture",
                json!({ "requestId": id, "file": file.to_string_lossy(), "node": node }),
            )
            .map_err(|e| e.to_string())
        },
        timeout,
    )
}

/// Registers a capture, lets `emit` ask for it under its request id, and waits up to `timeout` for the answer.
fn wait(emit: impl FnOnce(&str) -> Result<()>, timeout: Duration) -> Result<Vec<u8>> {
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::channel();
    pending().insert(id.clone(), sender);
    let answer = emit(&id).and_then(|()| receiver.recv_timeout(timeout).map_err(|_| NO_ANSWER.to_owned())?);
    pending().remove(&id);
    answer
}

/// The UI's answer to the capture `request_id`: the PNG as base64, or why it could not take it.
pub fn done(request_id: &str, png: Option<String>, error: Option<String>) -> Result<()> {
    let sender = pending()
        .remove(request_id)
        .ok_or("No screenshot is awaited under this id; it may have timed out.")?;
    let answer = match (png, error) {
        (_, Some(error)) => Err(error),
        (Some(png), None) => base64::engine::general_purpose::STANDARD
            .decode(png.as_bytes())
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
                    done(&id, Some(data), None).unwrap();
                });
                Ok(())
            },
            Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(png, [1, 2, 3]);
    }

    #[test]
    fn an_error_or_silence_is_an_error() {
        let e = wait(
            |id| done(id, None, Some("The node is hidden.".into())),
            Duration::from_secs(5),
        )
        .unwrap_err();
        assert_eq!(e, "The node is hidden.");
        let e = wait(|_| Ok(()), Duration::from_millis(50)).unwrap_err();
        assert_eq!(e, "AVA didn't answer: is it open?");
        assert!(done("nobody-waits", None, None).is_err());
    }
}
