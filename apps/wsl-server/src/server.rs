//! The server: reads AVA's frames on its standard input, starts the processes and terminals they ask for, and sends
//! back their output and how they ended. Each process gets a group of its own, so `Kill` ends what it started too.
//! When AVA goes (the input ends), every process it started is killed and the server ends.

use std::collections::HashMap;
use std::io::{self, BufWriter, Read, Write};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};

use crate::protocol::{Frame, Io, Kind, Spawn, VERSION, size_of};

/// Frames out, from every thread: one frame at a time.
#[derive(Clone)]
struct Out(Arc<Mutex<Box<dyn Write + Send>>>);

impl Out {
    fn send(&self, kind: Kind, id: u32, payload: impl Into<Vec<u8>>) {
        let frame = Frame::new(kind, id, payload);
        if let Ok(mut out) = self.0.lock() {
            // AVA gone: the input ends next, and that ends the server.
            let _ = frame.write(&mut *out);
        }
    }
}

/// A process AVA started.
struct Proc {
    /// Where its input goes (`None` ends it); a thread writes it, so a process that reads slowly holds no one else up.
    stdin: Option<Sender<Option<Vec<u8>>>>,
    /// Its process group, ended by `Kill`.
    group: Option<i32>,
    /// A terminal's side, for `Resize`.
    master: Option<Box<dyn MasterPty + Send>>,
}

type Procs = Arc<Mutex<HashMap<u32, Proc>>>;

/// The connections agents opened on the ports AVA forwards, each one's way in (`None` ends it).
type Tunnels = Arc<Mutex<HashMap<u32, Sender<Option<Vec<u8>>>>>>;

/// Serves AVA on `input` and `output` until the input ends.
pub fn serve(mut input: impl Read, output: impl Write + Send + 'static) -> io::Result<()> {
    let out = Out(Arc::new(Mutex::new(Box::new(BufWriter::new(output)))));
    out.send(Kind::Hello, 0, VERSION.to_le_bytes());
    let procs: Procs = Arc::default();
    let tunnels: Tunnels = Arc::default();
    let result = loop {
        let frame = match Frame::read(&mut input) {
            Ok(Some(frame)) => frame,
            Ok(None) => break Ok(()),
            Err(e) => break Err(e),
        };
        if !tunnel(&frame, &out, &tunnels) {
            handle(frame, &out, &procs);
        }
    };
    // AVA has gone: so do the processes it started.
    if let Ok(procs) = procs.lock() {
        for group in procs.values().filter_map(|p| p.group) {
            kill_group(group);
        }
    }
    result
}

fn handle(frame: Frame, out: &Out, procs: &Procs) {
    let id = frame.id;
    match frame.kind {
        Kind::Spawn => match serde_json::from_slice::<Spawn>(&frame.payload) {
            Ok(request) => spawn(id, request, out, procs),
            Err(e) => out.send(Kind::Failed, id, format!("bad request: {e}")),
        },
        Kind::Stdin => {
            if let Some(feed) = procs.lock().ok().and_then(|p| p.get(&id).and_then(|p| p.stdin.clone())) {
                let _ = feed.send(Some(frame.payload));
            }
        }
        Kind::CloseStdin => {
            if let Some(feed) = procs
                .lock()
                .ok()
                .and_then(|mut p| p.get_mut(&id).and_then(|p| p.stdin.take()))
            {
                let _ = feed.send(None);
            }
        }
        Kind::Kill => {
            if let Some(group) = procs.lock().ok().and_then(|p| p.get(&id).and_then(|p| p.group)) {
                kill_group(group);
            }
        }
        Kind::Resize => {
            if let (Some((cols, rows)), Ok(procs)) = (size_of(&frame.payload), procs.lock())
                && let Some(master) = procs.get(&id).and_then(|p| p.master.as_ref())
            {
                let _ = master.resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
        // The server's own kinds, never sent to it.
        _ => {}
    }
}

/// The ports AVA forwards: listens in Linux, and carries each connection over AVA's input and output, so agents in WSL
/// reach AVA's servers on Windows without Windows listening on WSL's network. True when `frame` was about that.
fn tunnel(frame: &Frame, out: &Out, tunnels: &Tunnels) -> bool {
    match frame.kind {
        Kind::Listen => {
            let port = frame.id;
            match u16::try_from(port)
                .map_err(io::Error::other)
                .and_then(|p| std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, p)))
            {
                Ok(listener) => {
                    out.send(Kind::Listening, port, Vec::new());
                    let (out, tunnels) = (out.clone(), tunnels.clone());
                    thread::spawn(move || accept(&listener, port as u16, &out, &tunnels));
                }
                Err(e) => out.send(Kind::ListenFailed, port, e.to_string()),
            }
        }
        Kind::Data => {
            if let Some(feed) = tunnels.lock().ok().and_then(|t| t.get(&frame.id).cloned()) {
                let _ = feed.send(Some(frame.payload.clone()));
            }
        }
        Kind::Close => {
            if let Some(feed) = tunnels.lock().ok().and_then(|mut t| t.remove(&frame.id)) {
                let _ = feed.send(None);
            }
        }
        _ => return false,
    }
    true
}

/// Hands AVA each connection on `listener`: `Accepted`, then its bytes both ways until either side closes.
fn accept(listener: &std::net::TcpListener, port: u16, out: &Out, tunnels: &Tunnels) {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    for stream in listener.incoming().flatten() {
        let Ok(writing) = stream.try_clone() else {
            continue;
        };
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let feed = closing_feeder(writing);
        if let Ok(mut tunnels) = tunnels.lock() {
            tunnels.insert(id, feed);
        }
        out.send(Kind::Accepted, id, port.to_le_bytes());
        let out = out.clone();
        thread::spawn(move || {
            let mut stream = stream;
            let mut buf = vec![0u8; 64 * 1024];
            while let Ok(n @ 1..) = stream.read(&mut buf) {
                out.send(Kind::Data, id, buf[..n].to_vec());
            }
            out.send(Kind::Close, id, Vec::new());
        });
    }
}

/// [`feeder`] for a connection: its write side shut when AVA's side closes.
fn closing_feeder(to: std::net::TcpStream) -> Sender<Option<Vec<u8>>> {
    let (send, receive) = mpsc::channel::<Option<Vec<u8>>>();
    thread::spawn(move || {
        let mut to = to;
        while let Ok(Some(bytes)) = receive.recv() {
            if to.write_all(&bytes).is_err() {
                break;
            }
        }
        let _ = to.shutdown(std::net::Shutdown::Write);
    });
    send
}

fn kill_group(group: i32) {
    if group > 0 {
        // SAFETY: a plain signal to a process group this server started.
        unsafe {
            libc::killpg(group, libc::SIGKILL);
        }
    }
}

/// Why a process could not start, as `Failed` says it.
fn failure(program: &str, error: &io::Error) -> String {
    if error.kind() == io::ErrorKind::NotFound {
        format!("not found: {program}: {error}")
    } else {
        format!("{program}: {error}")
    }
}

/// An exit status as `Exit` sends it: the code, or 128 + the signal.
fn code_of(status: std::process::ExitStatus) -> i32 {
    status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0))
}

/// A thread that writes what comes for a process's input, and closes it on `None` or when the process goes.
fn feeder(mut to: impl Write + Send + 'static) -> Sender<Option<Vec<u8>>> {
    let (send, receive) = mpsc::channel::<Option<Vec<u8>>>();
    thread::spawn(move || {
        while let Ok(Some(bytes)) = receive.recv() {
            if to.write_all(&bytes).and_then(|()| to.flush()).is_err() {
                break;
            }
        }
    });
    send
}

/// A thread that sends what `from` gives as `kind` frames, then `end`.
fn pump(mut from: impl Read + Send + 'static, out: Out, id: u32, kind: Kind, end: Kind) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match from.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => out.send(kind, id, buf[..n].to_vec()),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                // A terminal's side reads EIO once its last process has gone.
                Err(_) => break,
            }
        }
        out.send(end, id, Vec::new());
    })
}

fn spawn(id: u32, request: Spawn, out: &Out, procs: &Procs) {
    if let Some((cols, rows)) = request.pty {
        spawn_pty(id, request, cols, rows, out, procs);
        return;
    }
    let mut command = Command::new(&request.program);
    command.args(&request.args);
    if let Some(cwd) = &request.cwd {
        command.current_dir(cwd);
    }
    for (key, value) in &request.env {
        match value {
            Some(value) => command.env(key, value),
            None => command.env_remove(key),
        };
    }
    let stdio = |io: Io| match io {
        Io::Piped => Stdio::piped(),
        Io::Null => Stdio::null(),
    };
    command
        .stdin(stdio(request.stdin))
        .stdout(stdio(request.stdout))
        .stderr(stdio(request.stderr))
        .process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            out.send(Kind::Failed, id, failure(&request.program, &e));
            return;
        }
    };
    let pid = child.id();
    let stdin = child.stdin.take().map(feeder);
    if let Ok(mut procs) = procs.lock() {
        procs.insert(
            id,
            Proc {
                stdin,
                group: i32::try_from(pid).ok(),
                master: None,
            },
        );
    }
    out.send(Kind::Spawned, id, pid.to_le_bytes());
    if let Some(stdout) = child.stdout.take() {
        pump(stdout, out.clone(), id, Kind::Stdout, Kind::StdoutEnd);
    }
    if let Some(stderr) = child.stderr.take() {
        pump(stderr, out.clone(), id, Kind::Stderr, Kind::StderrEnd);
    }
    let (out, procs) = (out.clone(), procs.clone());
    thread::spawn(move || {
        let code = child.wait().map_or(-1, code_of);
        if let Ok(mut procs) = procs.lock() {
            procs.remove(&id);
        }
        out.send(Kind::Exit, id, code.to_le_bytes());
    });
}

fn spawn_pty(id: u32, request: Spawn, cols: u16, rows: u16, out: &Out, procs: &Procs) {
    let started = (|| -> Result<_, String> {
        let pair = native_pty_system()
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("no terminal: {e}"))?;
        let mut command = CommandBuilder::new(&request.program);
        command.args(&request.args);
        if let Some(cwd) = &request.cwd {
            command.cwd(cwd);
        }
        for (key, value) in &request.env {
            match value {
                Some(value) => command.env(key, value),
                None => command.env_remove(key),
            }
        }
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| failure(&request.program, &io::Error::other(e.to_string())))?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        Ok((pair.master, child, reader, writer))
    })();
    let (master, mut child, reader, writer) = match started {
        Ok(parts) => parts,
        Err(e) => {
            out.send(Kind::Failed, id, e);
            return;
        }
    };
    let pid = child.process_id().unwrap_or(0);
    // The terminal's process leads a session and a group of its own.
    let group = master.process_group_leader().or_else(|| i32::try_from(pid).ok());
    if let Ok(mut procs) = procs.lock() {
        procs.insert(
            id,
            Proc {
                stdin: Some(feeder(writer)),
                group,
                master: Some(master),
            },
        );
    }
    out.send(Kind::Spawned, id, pid.to_le_bytes());
    let pumping = pump(reader, out.clone(), id, Kind::Stdout, Kind::StdoutEnd);
    let (out, procs) = (out.clone(), procs.clone());
    thread::spawn(move || {
        let code = child
            .wait()
            .map_or(-1, |status| i32::try_from(status.exit_code()).unwrap_or(-1));
        // The terminal's side goes with the entry: its reader then ends, the last output sent before `Exit`.
        if let Ok(mut procs) = procs.lock() {
            procs.remove(&id);
        }
        // Its last output first, unless something it left behind holds the terminal open.
        let (done, finished) = mpsc::channel();
        thread::spawn(move || {
            let _ = pumping.join();
            let _ = done.send(());
        });
        let _ = finished.recv_timeout(std::time::Duration::from_secs(2));
        out.send(Kind::Exit, id, code.to_le_bytes());
    });
}
