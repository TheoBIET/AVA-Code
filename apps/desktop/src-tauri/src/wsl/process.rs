//! Windows: the processes `Command` starts, whether AVA's server in WSL runs them (the usual way) or a `wsl.exe` of
//! their own (no server, or a Windows program). The same fields and methods as `std::process`'s, so the rest of the
//! backend does not tell them apart: `Stdio` says what it means (the server must know), `Child` waits, kills and gives
//! its pipes either way.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::os::windows::process::ExitStatusExt;
use std::process::{ExitStatus, Output};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, Weak};

use ava_wsl_server::client::{self, Connection, Handle};
use ava_wsl_server::protocol::{Io, Spawn};

/// A process's input, output or error: `std::process::Stdio`'s three, readable.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stdio {
    Piped,
    Null,
    Inherit,
}

impl Stdio {
    pub fn piped() -> Self {
        Self::Piped
    }

    pub fn null() -> Self {
        Self::Null
    }

    pub fn inherit() -> Self {
        Self::Inherit
    }

    /// For the server, which has nothing to inherit: AVA's own standard streams go nowhere useful anyway.
    fn io(self) -> Io {
        match self {
            Self::Piped => Io::Piped,
            Self::Null | Self::Inherit => Io::Null,
        }
    }
}

impl From<Stdio> for std::process::Stdio {
    fn from(stdio: Stdio) -> Self {
        match stdio {
            Stdio::Piped => Self::piped(),
            Stdio::Null => Self::null(),
            Stdio::Inherit => Self::inherit(),
        }
    }
}

/// The ids of the processes the server runs, from here up: far above Windows' own pids, so `kill_tree` tells them
/// apart.
const FIRST_ID: u32 = 0x4000_0000;
static NEXT_ID: AtomicU32 = AtomicU32::new(FIRST_ID);
static REMOTE: Mutex<Option<HashMap<u32, Weak<Handle>>>> = Mutex::new(None);

/// Ends a process the server runs, and its group; false when `id` is not one.
pub fn kill_remote(id: u32) -> bool {
    if id < FIRST_ID {
        return false;
    }
    let handle = REMOTE
        .lock()
        .ok()
        .and_then(|r| r.as_ref().and_then(|r| r.get(&id).and_then(Weak::upgrade)));
    if let Some(handle) = handle {
        let _ = handle.kill();
    }
    true
}

pub(super) fn remember(handle: &Arc<Handle>) -> u32 {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut remote) = REMOTE.lock() {
        let remote = remote.get_or_insert_with(HashMap::new);
        remote.retain(|_, h| h.strong_count() > 0);
        remote.insert(id, Arc::downgrade(handle));
    }
    id
}

/// What `wsl.exe` would run with `argv` (as `wsl_args` writes it: `-d`, `--cd`, `--exec`, then `env -u K K=V` and the
/// program), as a request for the server: its distro and the process.
pub fn request_of(argv: &[OsString]) -> Option<(Option<String>, Spawn)> {
    let text: Vec<String> = argv
        .iter()
        .map(|a| a.to_str().map(str::to_owned))
        .collect::<Option<_>>()?;
    let mut rest = text.into_iter();
    let mut distro = None;
    let mut cwd = None;
    loop {
        match rest.next()?.as_str() {
            "-d" => distro = Some(rest.next()?),
            "--cd" => cwd = Some(rest.next()?),
            "--exec" => break,
            _ => return None,
        }
    }
    let mut command: Vec<String> = rest.collect();
    let mut env = Vec::new();
    if command.first().is_some_and(|c| c == "env") {
        let mut words = std::mem::take(&mut command).into_iter().skip(1).peekable();
        while let Some(word) = words.peek() {
            if word == "-u" {
                words.next();
                env.push((words.next()?, None));
            } else if !word.starts_with('-') && word.contains('=') {
                let word = words.next()?;
                let (key, value) = word.split_once('=')?;
                env.push((key.to_owned(), Some(value.to_owned())));
            } else {
                break;
            }
        }
        command = words.collect();
    }
    let mut command = command.into_iter();
    let program = command.next()?;
    Some((
        distro,
        Spawn {
            program,
            args: command.collect(),
            cwd,
            env,
            ..Spawn::default()
        },
    ))
}

/// Starts `request` through the server, with its standard streams as given.
pub fn spawn_remote(
    connection: &Arc<Connection>,
    mut request: Spawn,
    stdin: Stdio,
    stdout: Stdio,
    stderr: Stdio,
) -> io::Result<Child> {
    request.stdin = stdin.io();
    request.stdout = stdout.io();
    request.stderr = stderr.io();
    let process = connection.spawn(&request)?;
    let id = remember(&process.handle);
    Ok(Child {
        stdin: process.stdin.map(ChildStdin::Remote),
        stdout: process.stdout.map(ChildOutput::Remote),
        stderr: process.stderr.map(ChildOutput::Remote),
        inner: Inner::Remote {
            handle: process.handle,
            id,
        },
    })
}

fn status_of(code: i32) -> ExitStatus {
    ExitStatus::from_raw(code as u32)
}

pub struct Child {
    pub stdin: Option<ChildStdin>,
    pub stdout: Option<ChildStdout>,
    pub stderr: Option<ChildStderr>,
    inner: Inner,
}

enum Inner {
    Local(std::process::Child),
    Remote { handle: Arc<Handle>, id: u32 },
}

impl From<std::process::Child> for Child {
    fn from(mut child: std::process::Child) -> Self {
        Self {
            stdin: child.stdin.take().map(ChildStdin::Local),
            stdout: child.stdout.take().map(ChildOutput::Out),
            stderr: child.stderr.take().map(ChildOutput::Err),
            inner: Inner::Local(child),
        }
    }
}

impl std::fmt::Debug for Child {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Child").field("id", &self.id()).finish_non_exhaustive()
    }
}

impl Child {
    pub fn id(&self) -> u32 {
        match &self.inner {
            Inner::Local(child) => child.id(),
            Inner::Remote { id, .. } => *id,
        }
    }

    pub fn kill(&mut self) -> io::Result<()> {
        match &mut self.inner {
            Inner::Local(child) => child.kill(),
            Inner::Remote { handle, .. } => handle.kill(),
        }
    }

    /// Waits for it to end, its input closed first (as `std::process::Child::wait` does).
    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        drop(self.stdin.take());
        match &mut self.inner {
            Inner::Local(child) => child.wait(),
            Inner::Remote { handle, .. } => handle.wait().map(status_of),
        }
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        match &mut self.inner {
            Inner::Local(child) => child.try_wait(),
            Inner::Remote { handle, .. } => Ok(handle.try_wait()?.map(status_of)),
        }
    }

    /// Its whole output and error, read together, and how it ended.
    pub fn wait_with_output(mut self) -> io::Result<Output> {
        drop(self.stdin.take());
        let stderr = self.stderr.take().map(|mut stderr| {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                stderr.read_to_end(&mut bytes).map(|_| bytes)
            })
        });
        let mut stdout = Vec::new();
        if let Some(out) = self.stdout.as_mut() {
            out.read_to_end(&mut stdout)?;
        }
        let stderr = match stderr {
            Some(reading) => reading
                .join()
                .map_err(|_| io::Error::other("reading stderr panicked"))??,
            None => Vec::new(),
        };
        let status = self.wait()?;
        Ok(Output { status, stdout, stderr })
    }
}

pub enum ChildStdin {
    Local(std::process::ChildStdin),
    Remote(client::Stdin),
}

impl Write for ChildStdin {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            Self::Local(stdin) => stdin.write(buf),
            Self::Remote(stdin) => stdin.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Self::Local(stdin) => stdin.flush(),
            Self::Remote(stdin) => stdin.flush(),
        }
    }
}

/// A process's output or error.
pub enum ChildOutput {
    Out(std::process::ChildStdout),
    Err(std::process::ChildStderr),
    Remote(client::Output),
}

pub type ChildStdout = ChildOutput;
pub type ChildStderr = ChildOutput;

impl Read for ChildOutput {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Self::Out(out) => out.read(buf),
            Self::Err(err) => err.read(buf),
            Self::Remote(out) => out.read(buf),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn a_wsl_command_line_becomes_a_request() {
        let (distro, request) = request_of(&args(&[
            "-d",
            "Ubuntu",
            "--cd",
            "/home/me",
            "--exec",
            "env",
            "-u",
            "GONE",
            "PATH=/bin:/usr/bin",
            "A=b=c",
            "git",
            "status",
        ]))
        .unwrap();
        assert_eq!(distro.as_deref(), Some("Ubuntu"));
        assert_eq!(request.cwd.as_deref(), Some("/home/me"));
        assert_eq!(request.program, "git");
        assert_eq!(request.args, ["status"]);
        assert_eq!(
            request.env,
            [
                ("GONE".to_owned(), None),
                ("PATH".to_owned(), Some("/bin:/usr/bin".to_owned())),
                ("A".to_owned(), Some("b=c".to_owned())),
            ]
        );
        let (distro, request) = request_of(&args(&["--exec", "ls"])).unwrap();
        assert_eq!((distro, request.program.as_str()), (None, "ls"));
        assert!(request_of(&args(&["--exec"])).is_none());
    }
}
