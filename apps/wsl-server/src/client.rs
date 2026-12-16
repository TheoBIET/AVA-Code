//! AVA's side: a connection to a running server, and the processes started through it. A process gives its standard
//! input as a `Write`, its output and error as `Read`s, and waits, ends or resizes as a local one would.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::Duration;

use crate::protocol::{Frame, Kind, Spawn, VERSION, size};

/// How long a process may take to start, and the server to say hello.
const START: Duration = Duration::from_secs(30);

/// How a process ended: its code, or `None` when the server went first.
#[derive(Default)]
struct Ending {
    ended: Mutex<Option<Option<i32>>>,
    changed: Condvar,
}

impl Ending {
    fn set(&self, code: Option<i32>) {
        if let Ok(mut ended) = self.ended.lock()
            && ended.is_none()
        {
            *ended = Some(code);
            self.changed.notify_all();
        }
    }

    fn get(&self) -> Option<Option<i32>> {
        self.ended.lock().ok().and_then(|e| *e)
    }

    fn wait(&self) -> Option<i32> {
        let Ok(mut ended) = self.ended.lock() else {
            return None;
        };
        loop {
            if let Some(code) = *ended {
                return code;
            }
            ended = match self.changed.wait(ended) {
                Ok(guard) => guard,
                Err(_) => return None,
            };
        }
    }
}

/// What the reader thread routes a process's frames to.
struct Slot {
    started: Option<SyncSender<Result<u32, String>>>,
    stdout: Option<Sender<Vec<u8>>>,
    stderr: Option<Sender<Vec<u8>>>,
    exited: bool,
    ending: Arc<Ending>,
}

impl Slot {
    fn done(&self) -> bool {
        self.exited && self.stdout.is_none() && self.stderr.is_none() && self.started.is_none()
    }
}

/// A running server.
pub struct Connection {
    /// The server's input; taken on drop, which tells the server to end what it started and go.
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    slots: Mutex<HashMap<u32, Slot>>,
    next: AtomicU32,
    alive: AtomicBool,
    /// The process that runs the server (`wsl.exe`), ended with the connection.
    server: Mutex<Option<Child>>,
}

impl Connection {
    /// Starts the server with `command` (`wsl.exe … ava-wsl-server serve`, or the binary itself) and waits for its
    /// hello.
    pub fn start(mut command: std::process::Command) -> io::Result<Arc<Self>> {
        let mut child = command
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err(io::Error::other("the server has no pipes"));
        };
        Self::over(Box::new(stdin) as Box<dyn Write + Send>, stdout, Some(child))
    }

    /// A connection over a server's `input` and `output`, `server` its process when there is one.
    pub fn over(
        input: Box<dyn Write + Send>,
        mut output: impl Read + Send + 'static,
        server: Option<Child>,
    ) -> io::Result<Arc<Self>> {
        let hello = (|| -> io::Result<u32> {
            let frame = Frame::read(&mut output)?.ok_or_else(|| io::Error::other("the server ended at once"))?;
            if frame.kind != Kind::Hello {
                return Err(io::Error::other(format!("the server said {:?} first", frame.kind)));
            }
            frame.u32().ok_or_else(|| io::Error::other("a hello without a version"))
        })();
        let version = match hello {
            Ok(version) => version,
            Err(e) => {
                if let Some(mut server) = server {
                    let _ = server.kill();
                    let _ = server.wait();
                }
                return Err(e);
            }
        };
        if version != VERSION {
            return Err(io::Error::other(format!(
                "the server speaks version {version}, not {VERSION}"
            )));
        }
        let connection = Arc::new(Self {
            writer: Mutex::new(Some(input)),
            slots: Mutex::default(),
            next: AtomicU32::new(1),
            alive: AtomicBool::new(true),
            server: Mutex::new(server),
        });
        // Weak: the connection goes when the last process and caller let go of it, not with this thread.
        let reading = Arc::downgrade(&connection);
        thread::spawn(move || Self::read(&reading, output));
        Ok(connection)
    }

    /// False once the server has gone: start another.
    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::Relaxed)
    }

    fn send(&self, kind: Kind, id: u32, payload: impl Into<Vec<u8>>) -> io::Result<()> {
        if !self.alive() {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "the WSL server has stopped"));
        }
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| io::Error::other("the WSL server's input is poisoned"))?;
        let writer = writer
            .as_mut()
            .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "the WSL server has stopped"))?;
        let sent = Frame::new(kind, id, payload).write(writer);
        if sent.is_err() {
            self.alive.store(false, Ordering::Relaxed);
        }
        sent
    }

    /// Routes the server's frames until it ends, then ends every process still waiting on it.
    fn read(connection: &Weak<Self>, mut output: impl Read) {
        while let Ok(Some(frame)) = Frame::read(&mut output) {
            let Some(this) = connection.upgrade() else {
                return;
            };
            let Ok(mut slots) = this.slots.lock() else {
                break;
            };
            let Some(slot) = slots.get_mut(&frame.id) else {
                continue;
            };
            match frame.kind {
                Kind::Spawned => {
                    if let Some(started) = slot.started.take() {
                        let _ = started.send(Ok(frame.u32().unwrap_or(0)));
                    }
                }
                Kind::Failed => {
                    if let Some(started) = slot.started.take() {
                        let _ = started.send(Err(String::from_utf8_lossy(&frame.payload).into_owned()));
                    }
                    slot.stdout = None;
                    slot.stderr = None;
                    slot.exited = true;
                    slot.ending.set(None);
                }
                Kind::Stdout => {
                    if let Some(to) = &slot.stdout {
                        let _ = to.send(frame.payload);
                    }
                }
                Kind::Stderr => {
                    if let Some(to) = &slot.stderr {
                        let _ = to.send(frame.payload);
                    }
                }
                Kind::StdoutEnd => slot.stdout = None,
                Kind::StderrEnd => slot.stderr = None,
                Kind::Exit => {
                    slot.exited = true;
                    slot.ending.set(Some(frame.i32().unwrap_or(-1)));
                }
                _ => {}
            }
            if slot.done() {
                slots.remove(&frame.id);
            }
        }
        let Some(this) = connection.upgrade() else {
            return;
        };
        this.alive.store(false, Ordering::Relaxed);
        if let Ok(mut slots) = this.slots.lock() {
            for (_, slot) in slots.drain() {
                if let Some(started) = slot.started {
                    let _ = started.send(Err("the WSL server has stopped".into()));
                }
                slot.ending.set(None);
            }
        }
    }

    /// Starts `request`'s process.
    pub fn spawn(self: &Arc<Self>, request: &Spawn) -> io::Result<Process> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (started, starting) = mpsc::sync_channel(1);
        let piped = |io| io == crate::protocol::Io::Piped;
        let pty = request.pty.is_some();
        let (stdout, stdout_rx) = channel(piped(request.stdout) || pty);
        let (stderr, stderr_rx) = channel(piped(request.stderr) && !pty);
        let ending = Arc::new(Ending::default());
        self.slots.lock().map_err(|_| io::Error::other("poisoned"))?.insert(
            id,
            Slot {
                started: Some(started),
                stdout,
                stderr,
                exited: false,
                ending: ending.clone(),
            },
        );
        let request_bytes = serde_json::to_vec(request).map_err(io::Error::other)?;
        if let Err(e) = self.send(Kind::Spawn, id, request_bytes) {
            self.forget(id);
            return Err(e);
        }
        let pid = match starting.recv_timeout(START) {
            Ok(Ok(pid)) => pid,
            Ok(Err(why)) => {
                self.forget(id);
                let kind = if why.starts_with("not found:") {
                    io::ErrorKind::NotFound
                } else {
                    io::ErrorKind::Other
                };
                return Err(io::Error::new(kind, why));
            }
            Err(_) => {
                self.forget(id);
                let _ = self.send(Kind::Kill, id, Vec::new());
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "the WSL server did not start the program",
                ));
            }
        };
        let handle = Handle {
            connection: self.clone(),
            id,
            pid,
            ending,
        };
        Ok(Process {
            stdin: (piped(request.stdin) || pty).then(|| Stdin {
                connection: self.clone(),
                id,
                closed: false,
            }),
            stdout: stdout_rx.map(Output::new),
            stderr: stderr_rx.map(Output::new),
            handle: Arc::new(handle),
        })
    }

    fn forget(&self, id: u32) {
        if let Ok(mut slots) = self.slots.lock() {
            slots.remove(&id);
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        // Its input closed, the server ends what it started, then itself; killed if it takes too long.
        if let Ok(mut writer) = self.writer.lock() {
            writer.take();
        }
        if let Ok(mut server) = self.server.lock()
            && let Some(mut server) = server.take()
        {
            thread::spawn(move || {
                for _ in 0..20 {
                    if matches!(server.try_wait(), Ok(Some(_))) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                let _ = server.kill();
                let _ = server.wait();
            });
        }
    }
}

/// A stream's two ends, or neither.
type Ends = (Option<Sender<Vec<u8>>>, Option<Receiver<Vec<u8>>>);

fn channel(wanted: bool) -> Ends {
    if wanted {
        let (send, receive) = mpsc::channel();
        (Some(send), Some(receive))
    } else {
        (None, None)
    }
}

/// What ends, waits for or resizes a process; cloned freely.
pub struct Handle {
    connection: Arc<Connection>,
    id: u32,
    pid: u32,
    ending: Arc<Ending>,
}

impl Handle {
    /// The process's pid in Linux.
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Ends the process and every process of its group.
    pub fn kill(&self) -> io::Result<()> {
        if self.ending.get().is_some() {
            return Ok(());
        }
        self.connection.send(Kind::Kill, self.id, Vec::new())
    }

    /// A terminal's new size.
    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        self.connection.send(Kind::Resize, self.id, size(cols, rows))
    }

    /// Waits for it to end: its exit code (128 + a signal), or an error when the server went first.
    pub fn wait(&self) -> io::Result<i32> {
        self.ending
            .wait()
            .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "the WSL server has stopped"))
    }

    /// Its exit code if it has ended.
    pub fn try_wait(&self) -> io::Result<Option<i32>> {
        match self.ending.get() {
            None => Ok(None),
            Some(Some(code)) => Ok(Some(code)),
            Some(None) => Err(io::Error::new(io::ErrorKind::BrokenPipe, "the WSL server has stopped")),
        }
    }
}

/// A process started through the server.
pub struct Process {
    pub stdin: Option<Stdin>,
    pub stdout: Option<Output>,
    pub stderr: Option<Output>,
    pub handle: Arc<Handle>,
}

/// A process's standard input (or a terminal's keyboard); dropping it closes it.
pub struct Stdin {
    connection: Arc<Connection>,
    id: u32,
    closed: bool,
}

impl Write for Stdin {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        // Frames of at most 64 KiB: a large write is several.
        let n = buf.len().min(64 * 1024);
        self.connection.send(Kind::Stdin, self.id, buf[..n].to_vec())?;
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for Stdin {
    fn drop(&mut self) {
        if !self.closed {
            self.closed = true;
            let _ = self.connection.send(Kind::CloseStdin, self.id, Vec::new());
        }
    }
}

/// A process's output or error, as it arrives; ends when the process's own does.
pub struct Output {
    from: Receiver<Vec<u8>>,
    chunk: Vec<u8>,
    at: usize,
}

impl Output {
    fn new(from: Receiver<Vec<u8>>) -> Self {
        Self {
            from,
            chunk: Vec::new(),
            at: 0,
        }
    }
}

impl Read for Output {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        while self.at >= self.chunk.len() {
            match self.from.recv() {
                Ok(chunk) => {
                    self.chunk = chunk;
                    self.at = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let n = (self.chunk.len() - self.at).min(buf.len());
        buf[..n].copy_from_slice(&self.chunk[self.at..self.at + n]);
        self.at += n;
        Ok(n)
    }
}
