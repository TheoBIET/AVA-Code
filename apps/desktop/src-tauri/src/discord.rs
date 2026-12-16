//! Discord Rich Presence, as the vscord extension does for VS Code: what one works on shows on one's Discord profile.
//! Discord's desktop app listens on a local socket (`discord-ipc-N` in the temp folder); a thread keeps the
//! connection, sends the latest activity, and comes back when Discord starts later. The page builds the activity from
//! settings.json's templates; this module only carries it.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tauri::State;

const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;

#[derive(Default)]
struct Wanted {
    app_id: String,
    /// `None` clears the presence.
    activity: Option<Value>,
    /// Bumped at each change, so the thread knows there is something to send.
    version: u64,
}

/// The thread's inbox: the latest activity wanted.
#[derive(Clone, Default)]
pub struct Presence(Arc<(Mutex<Wanted>, Condvar)>);

impl Presence {
    pub fn start() -> Self {
        let presence = Self::default();
        let inbox = presence.0.clone();
        std::thread::spawn(move || run(&inbox));
        presence
    }
}

/// Discord's socket on macOS and Linux, its named pipe on Windows.
#[cfg(unix)]
type UnixStream = std::os::unix::net::UnixStream;
#[cfg(windows)]
type UnixStream = std::fs::File;

#[cfg(unix)]
fn open(path: &std::path::Path) -> std::io::Result<UnixStream> {
    let stream = UnixStream::connect(path)?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    Ok(stream)
}

#[cfg(windows)]
fn open(path: &std::path::Path) -> std::io::Result<UnixStream> {
    std::fs::OpenOptions::new().read(true).write(true).open(path)
}

#[cfg(windows)]
fn sockets() -> Vec<PathBuf> {
    (0..10)
        .map(|n| PathBuf::from(format!(r"\\.\pipe\discord-ipc-{n}")))
        .collect()
}

#[cfg(unix)]
fn sockets() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
        .iter()
        .filter_map(|v| std::env::var_os(v).map(PathBuf::from))
        .collect();
    dirs.push(PathBuf::from("/tmp"));
    dirs.iter()
        .flat_map(|dir| (0..10).map(move |n| dir.join(format!("discord-ipc-{n}"))))
        .collect()
}

fn send(stream: &mut UnixStream, op: u32, payload: &Value) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload)?;
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend_from_slice(&op.to_le_bytes());
    frame.extend_from_slice(&u32::try_from(body.len()).unwrap_or(u32::MAX).to_le_bytes());
    frame.extend_from_slice(&body);
    stream.write_all(&frame)
}

/// One answer from Discord: its opcode and JSON.
fn receive(stream: &mut UnixStream) -> std::io::Result<(u32, Value)> {
    let mut header = [0u8; 8];
    stream.read_exact(&mut header)?;
    let op = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    let mut body = vec![0u8; len.min(1 << 20)];
    stream.read_exact(&mut body)?;
    Ok((op, serde_json::from_slice(&body).unwrap_or(Value::Null)))
}

fn connect(app_id: &str) -> Option<UnixStream> {
    for path in sockets() {
        let Ok(mut stream) = open(&path) else {
            continue;
        };
        if send(&mut stream, HANDSHAKE, &json!({ "v": 1, "client_id": app_id })).is_err() {
            continue;
        }
        // READY, or an error (a wrong application id says so here).
        match receive(&mut stream) {
            Ok((FRAME, answer)) if answer["evt"] == "READY" => return Some(stream),
            _ => continue,
        }
    }
    None
}

fn set_activity(stream: &mut UnixStream, activity: Option<&Value>) -> std::io::Result<()> {
    let payload = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": std::process::id(), "activity": activity },
        "nonce": uuid::Uuid::new_v4().to_string(),
    });
    send(stream, FRAME, &payload)?;
    let (_, answer) = receive(stream)?;
    if answer["evt"] == "ERROR" {
        return Err(std::io::Error::other(answer["data"]["message"].to_string()));
    }
    Ok(())
}

fn run(inbox: &(Mutex<Wanted>, Condvar)) {
    let (lock, wake) = inbox;
    let mut stream: Option<(String, UnixStream)> = None;
    let mut sent = 0u64;
    loop {
        // Waits for something new, or 15 s, to come back when Discord has started.
        let (app_id, activity, version) = {
            let wanted = lock.lock().unwrap_or_else(|e| e.into_inner());
            let wanted = if wanted.version == sent {
                wake.wait_timeout(wanted, Duration::from_secs(15))
                    .map(|(w, _)| w)
                    .unwrap_or_else(|e| e.into_inner().0)
            } else {
                wanted
            };
            (wanted.app_id.clone(), wanted.activity.clone(), wanted.version)
        };
        if version == sent || app_id.is_empty() {
            continue;
        }
        if stream.as_ref().is_some_and(|(id, _)| *id != app_id) {
            stream = None;
        }
        if stream.is_none() {
            if activity.is_none() {
                // Nothing shown, nothing to clear.
                sent = version;
                continue;
            }
            stream = connect(&app_id).map(|s| (app_id.clone(), s));
        }
        let Some((_, socket)) = stream.as_mut() else {
            continue;
        };
        match set_activity(socket, activity.as_ref()) {
            Ok(()) => sent = version,
            // Discord closed: try again at the next round.
            Err(_) => stream = None,
        }
        // Discord allows 5 updates in 20 s.
        std::thread::sleep(Duration::from_secs(4));
    }
}

/// Shows `activity` on the user's Discord profile, as the application `app_id`; `null` clears it.
#[tauri::command]
pub fn discord_presence(presence: State<'_, Presence>, app_id: String, activity: Option<Value>) {
    let (lock, wake) = &*presence.0;
    let mut wanted = lock.lock().unwrap_or_else(|e| e.into_inner());
    if wanted.app_id == app_id && wanted.activity == activity {
        return;
    }
    wanted.app_id = app_id;
    wanted.activity = activity;
    wanted.version += 1;
    wake.notify_one();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn frames_have_the_opcode_and_the_length() {
        let (mut a, mut b) = UnixStream::pair().unwrap();
        send(&mut a, FRAME, &json!({ "evt": "READY" })).unwrap();
        let (op, value) = receive(&mut b).unwrap();
        assert_eq!(op, FRAME);
        assert_eq!(value["evt"], "READY");
    }
}
