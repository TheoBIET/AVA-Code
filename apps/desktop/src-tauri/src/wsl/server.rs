//! Windows: AVA's server in each distro (`apps/wsl-server`), as VS Code keeps its own there. Installed from the app's
//! resources into `~/.ava/wsl-server/<version>-<hash>/` the first time, started once with `wsl.exe`, then asked for every
//! program and terminal; started again when it stops. When it cannot start (no binary in a development build, a distro
//! that refuses it), AVA goes on with a `wsl.exe` per program for a minute before trying again.
//!
//! The server also carries AVA's own ports (the boards, the IDE, shared MCP servers) into the distro: it listens on
//! `127.0.0.1:<port>` in Linux and hands AVA each connection over the pipe AVA opened. Agents reach AVA at
//! `127.0.0.1`, and Windows never listens on WSL's network, so its firewall has nothing to ask nor to block. Should a
//! port not forward, AVA falls back for good to listening on WSL's address (`board::wsl_host`).

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{self, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::os::windows::process::CommandExt;
use std::process::Stdio;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use ava_wsl_server::client::Connection;

/// No console window for `wsl.exe`.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// How long AVA waits before trying again a server that would not start.
const RETRY: Duration = Duration::from_secs(60);

/// The server's Linux binary, built into the app (`build.rs`).
#[cfg(ava_wsl_server)]
static BUNDLED: &[u8] = include_bytes!(env!("AVA_WSL_SERVER_PATH"));
#[cfg(not(ava_wsl_server))]
static BUNDLED: &[u8] = &[];

/// The binary to install: `AVA_WSL_SERVER_BIN` (tests, development), else the one built in; none in a build without it.
fn binary() -> Option<std::borrow::Cow<'static, [u8]>> {
    if let Some(path) = std::env::var_os("AVA_WSL_SERVER_BIN") {
        return std::fs::read(path).ok().map(std::borrow::Cow::Owned);
    }
    (!BUNDLED.is_empty()).then_some(std::borrow::Cow::Borrowed(BUNDLED))
}

#[derive(Default)]
struct Servers {
    live: HashMap<String, Arc<Connection>>,
    failed: HashMap<String, Instant>,
}

static SERVERS: Mutex<Option<Servers>> = Mutex::new(None);

/// The running server of `distro` (`None`: WSL's default one), started when it is not; `None` when it cannot run.
pub fn connection(distro: Option<&str>) -> Option<Arc<Connection>> {
    if std::env::var_os("AVA_WSL_SERVER").is_some_and(|v| v == "0") {
        return None;
    }
    let key = distro.unwrap_or_default().to_owned();
    // Held while a server starts: the others asking wait for it rather than start their own.
    let mut servers = SERVERS.lock().unwrap_or_else(|e| e.into_inner());
    let servers = servers.get_or_insert_with(Servers::default);
    if let Some(live) = servers.live.get(&key) {
        if live.alive() {
            return Some(live.clone());
        }
        servers.live.remove(&key);
    }
    if servers.failed.get(&key).is_some_and(|at| at.elapsed() < RETRY) {
        return None;
    }
    match start(distro) {
        Ok(connection) => {
            servers.failed.remove(&key);
            servers.live.insert(key, connection.clone());
            // A server started again: AVA's ports go through it too.
            let ports = FORWARDING.lock().map(|f| f.ports.clone()).unwrap_or_default();
            for port in ports {
                apply(&connection, port);
            }
            Some(connection)
        }
        Err(e) => {
            eprintln!(
                "AVA's WSL server did not start in {}: {e}",
                distro.unwrap_or("the default distro")
            );
            servers.failed.insert(key, Instant::now());
            None
        }
    }
}

/// `wsl.exe [-d distro] --exec <args>`.
fn wsl(distro: Option<&str>, args: &[&str]) -> std::process::Command {
    let mut command = std::process::Command::new("wsl.exe");
    if let Some(distro) = distro {
        command.args(["-d", distro]);
    }
    command.arg("--exec").args(args).creation_flags(CREATE_NO_WINDOW);
    command
}

/// Installs the binary in the distro when this version is not there yet, then starts it.
fn start(distro: Option<&str>) -> io::Result<Arc<Connection>> {
    let bytes = binary().ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "no ava-wsl-server binary"))?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    let version = format!("{}-{:016x}", ava_wsl_server::protocol::VERSION, hasher.finish());
    let installed = installed(distro, &version)?.map_or_else(|| install(distro, &version, &bytes), Ok)?;
    let mut command = wsl(distro, &[&installed, "serve"]);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    Connection::start(command)
}

/// The installed binary's Linux path, when this version is there.
fn installed(distro: Option<&str>, version: &str) -> io::Result<Option<String>> {
    let output = wsl(
        distro,
        &[
            "sh",
            "-c",
            r#"f="$HOME/.ava/wsl-server/$1/ava-wsl-server"; [ -x "$f" ] && printf '%s' "$f"; exit 0"#,
            "sh",
            version,
        ],
    )
    .stdin(Stdio::null())
    .output()?;
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok((!path.is_empty()).then_some(path))
}

/// Writes the binary into the distro (streamed on `wsl.exe`'s input, faster than through `/mnt/c`) and gives its path.
fn install(distro: Option<&str>, version: &str, bytes: &[u8]) -> io::Result<String> {
    let mut child = wsl(
        distro,
        &[
            "sh",
            "-c",
            r#"d="$HOME/.ava/wsl-server/$1"; mkdir -p "$d" && cat > "$d/.part" && chmod +x "$d/.part" && mv -f "$d/.part" "$d/ava-wsl-server" && printf '%s' "$d/ava-wsl-server""#,
            "sh",
            version,
        ],
    )
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(bytes)?;
    }
    let output = child.wait_with_output()?;
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !output.status.success() || path.is_empty() {
        return Err(io::Error::other(format!(
            "could not install the server: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(path)
}

/// AVA's ports carried into the distro, and whether AVA gave up on that.
struct Forwarding {
    ports: Vec<u16>,
    fallen_back: bool,
}

static FORWARDING: Mutex<Forwarding> = Mutex::new(Forwarding {
    ports: Vec::new(),
    fallen_back: false,
});
static FELL_BACK: Condvar = Condvar::new();

/// The distro agents run in, whose server carries the ports.
fn agents_distro() -> Option<&'static str> {
    super::windows::distro().map(|d| d.name.as_str())
}

fn apply(connection: &Arc<Connection>, port: u16) {
    if connection.forwards(port) {
        return;
    }
    if let Err(e) = connection.forward(port, SocketAddr::from((Ipv4Addr::LOCALHOST, port))) {
        fall_back(&format!("port {port} not forwarded: {e}"));
    }
}

fn fall_back(why: &str) {
    let mut forwarding = FORWARDING.lock().unwrap_or_else(|e| e.into_inner());
    if !forwarding.fallen_back {
        eprintln!("ava: WSL: agents reach AVA on WSL's network instead ({why})");
        forwarding.fallen_back = true;
        FELL_BACK.notify_all();
    }
}

/// Carries `port` (AVA listening on `127.0.0.1:<port>` on Windows) into the distro; false when AVA uses WSL's network
/// instead.
pub fn forward(port: u16) -> bool {
    {
        let mut forwarding = FORWARDING.lock().unwrap_or_else(|e| e.into_inner());
        if forwarding.fallen_back {
            return false;
        }
        if !forwarding.ports.contains(&port) {
            forwarding.ports.push(port);
        }
    }
    match connection(agents_distro()) {
        Some(connection) => apply(&connection, port),
        None => fall_back("no server"),
    }
    forwarding()
}

/// Whether agents reach AVA at `127.0.0.1` through the server; false once AVA fell back to WSL's network.
pub fn forwarding() -> bool {
    if FORWARDING.lock().is_ok_and(|f| f.fallen_back) {
        return false;
    }
    if connection(agents_distro()).is_none() {
        fall_back("no server");
        return false;
    }
    true
}

/// Blocks until AVA falls back to WSL's network (never, when every port forwards).
pub fn wait_for_fallback() {
    let mut forwarding = FORWARDING.lock().unwrap_or_else(|e| e.into_inner());
    while !forwarding.fallen_back {
        forwarding = FELL_BACK.wait(forwarding).unwrap_or_else(|e| e.into_inner());
    }
}
