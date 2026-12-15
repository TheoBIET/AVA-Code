//! AVA's log, for what went wrong when nobody was watching: in a built app, standard error (every `eprintln!` of the
//! backend, panics with their backtrace, the page's errors through `log_ui_error`) goes to
//! `~/Library/Logs/<identifier>/ava.log`. A dev build keeps writing to the terminal that runs it.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

/// Past this size the log starts over; the previous one is kept as `ava.log.1`.
const MAX_LEN: u64 = 5 * 1024 * 1024;

/// Sends standard error to `dir/ava.log` (release builds only) and logs panics with their backtrace.
pub fn start(dir: &Path) {
    if !cfg!(debug_assertions)
        && let Err(err) = redirect(dir)
    {
        eprintln!("ava: no log file in {}: {err}", dir.display());
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        eprintln!(
            "{} panic in thread {}: {info}\n{}",
            now(),
            thread.name().unwrap_or("unnamed"),
            std::backtrace::Backtrace::force_capture()
        );
        previous(info);
    }));
    eprintln!("{} AVA {} started", now(), env!("CARGO_PKG_VERSION"));
}

/// Windows: standard error becomes the log file (a GUI app has none of its own).
#[cfg(windows)]
fn redirect(dir: &Path) -> std::io::Result<()> {
    use std::os::windows::io::IntoRawHandle;
    fs::create_dir_all(dir)?;
    let path = dir.join("ava.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_LEN) {
        let _ = fs::rename(&path, dir.join("ava.log.1"));
    }
    let file = OpenOptions::new().create(true).append(true).open(&path)?;
    // SAFETY: the handle is open and given away: it lives as long as the process does.
    if unsafe {
        windows_sys::Win32::System::Console::SetStdHandle(
            windows_sys::Win32::System::Console::STD_ERROR_HANDLE,
            file.into_raw_handle() as _,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(unix)]
fn redirect(dir: &Path) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    fs::create_dir_all(dir)?;
    let path = dir.join("ava.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() > MAX_LEN) {
        // Best effort: at worst the log keeps growing.
        let _ = fs::rename(&path, dir.join("ava.log.1"));
    }
    let file = OpenOptions::new().create(true).append(true).open(&path)?;
    // SAFETY: both are open descriptors; dup2 replaces standard error with the log file, which then lives as long as
    // the process does.
    if unsafe { libc::dup2(file.as_raw_fd(), libc::STDERR_FILENO) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// A failure worth a line in the log but not the user's attention: `result.log_err("could not …")` writes
/// `ava: could not …: <error>` and goes on.
pub trait LogErr {
    fn log_err(self, what: impl std::fmt::Display);
}

impl<T, E: std::fmt::Display> LogErr for Result<T, E> {
    fn log_err(self, what: impl std::fmt::Display) {
        if let Err(err) = self {
            eprintln!("ava: {what}: {err}");
        }
    }
}

fn now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

/// An error the page caught (a view that failed to render, an unhandled rejection), written to the log.
#[tauri::command]
pub fn log_ui_error(message: String) {
    let mut message = message;
    let mut end = message.len().min(8 * 1024);
    while !message.is_char_boundary(end) {
        end -= 1;
    }
    message.truncate(end);
    let _ = writeln!(std::io::stderr(), "{} ui error: {message}", now());
}
