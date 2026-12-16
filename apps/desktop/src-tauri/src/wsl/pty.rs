//! Windows: a terminal whose shell runs in a real Linux pty, which AVA's server in WSL opens, rather than in the
//! Windows console (ConPTY) around a `wsl.exe`: no console in between to hold the first output back, translate keys or
//! redraw. Seen by `terminal.rs` as portable_pty's own master and child.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::sync::{Arc, Mutex};

use ava_wsl_server::client::Handle;
use portable_pty::{Child, ChildKiller, ExitStatus, MasterPty, PtySize};

/// A terminal's ends: its master (resize), its child (wait, kill), what it writes and where to type.
pub struct Pty {
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn Child + Send + Sync>,
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
}

/// Opens `wsl_argv` (what `wsl.exe` would be given) in a pty of the server's; `None` without a server, and the caller
/// opens the console's.
pub fn open(wsl_argv: &[OsString], size: PtySize) -> Option<io::Result<Pty>> {
    let (distro, mut request) = super::process::request_of(wsl_argv)?;
    let connection = super::server::connection(distro.as_deref())?;
    request.pty = Some((size.cols, size.rows));
    request.stdin = ava_wsl_server::protocol::Io::Piped;
    request.stdout = ava_wsl_server::protocol::Io::Piped;
    let process = match connection.spawn(&request) {
        Ok(process) => process,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Some(Err(e)),
        Err(e) => {
            eprintln!("AVA's WSL server could not open a terminal: {e}");
            return None;
        }
    };
    let id = super::process::remember(&process.handle);
    let (Some(stdin), Some(stdout)) = (process.stdin, process.stdout) else {
        let _ = process.handle.kill();
        return Some(Err(io::Error::other("the terminal has no input or output")));
    };
    Some(Ok(Pty {
        master: Box::new(Master {
            handle: process.handle.clone(),
            size: Mutex::new(size),
        }),
        child: Box::new(Remote {
            handle: process.handle,
            id,
        }),
        reader: Box::new(stdout),
        writer: Box::new(stdin),
    }))
}

struct Master {
    handle: Arc<Handle>,
    size: Mutex<PtySize>,
}

impl MasterPty for Master {
    fn resize(&self, size: PtySize) -> anyhow::Result<()> {
        self.handle.resize(size.cols, size.rows)?;
        *self.size.lock().unwrap_or_else(|e| e.into_inner()) = size;
        Ok(())
    }

    fn get_size(&self) -> anyhow::Result<PtySize> {
        Ok(*self.size.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn try_clone_reader(&self) -> anyhow::Result<Box<dyn Read + Send>> {
        anyhow::bail!("a WSL terminal's output is read once, from Pty::reader")
    }

    fn take_writer(&self) -> anyhow::Result<Box<dyn Write + Send>> {
        anyhow::bail!("a WSL terminal's input is Pty::writer")
    }
}

#[derive(Clone)]
struct Remote {
    handle: Arc<Handle>,
    id: u32,
}

impl std::fmt::Debug for Remote {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Remote").field("id", &self.id).finish_non_exhaustive()
    }
}

fn status(code: i32) -> ExitStatus {
    ExitStatus::with_exit_code(code as u32)
}

impl ChildKiller for Remote {
    fn kill(&mut self) -> io::Result<()> {
        self.handle.kill()
    }

    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
        Box::new(self.clone())
    }
}

impl Child for Remote {
    fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        Ok(self.handle.try_wait()?.map(status))
    }

    fn wait(&mut self) -> io::Result<ExitStatus> {
        self.handle.wait().map(status)
    }

    fn process_id(&self) -> Option<u32> {
        Some(self.id)
    }

    fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
        None
    }
}
