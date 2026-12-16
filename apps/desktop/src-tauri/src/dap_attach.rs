//! Attaching the debugger to a program already running: the user's processes, for `${command:pickProcess}`, and what
//! each adapter needs to reach one. js-debug speaks to an inspector port, so a Node process given by its id is made to
//! open one (SIGUSR1, as `kill -USR1` or VS Code does); CodeLLDB and debugpy take the id as a number.

use crate::wsl::Command;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::agents::run;
use crate::dap_adapters::Adapter;

type Result<T> = std::result::Result<T, String>;

/// A process to attach to.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DebugProcess {
    pid: u32,
    /// The program's file name.
    name: String,
    /// Its command line, or the title it gave itself (`next-server`).
    command: String,
    /// Seconds since it started.
    elapsed: u64,
    node: bool,
}

/// Node by its executable: its command line may be a title it gave itself. Linux names the main thread.
fn is_node(executable: &str, command: &str) -> bool {
    let program = command.split_whitespace().next().unwrap_or_default();
    let name = program.rsplit('/').next().unwrap_or_default();
    executable.starts_with("node") || name == "node" || name == "nodejs"
}

/// `pid name` lines, the name with its spaces.
fn parse_names(text: &str) -> HashMap<u32, String> {
    text.lines()
        .filter_map(|line| {
            let (pid, name) = line.trim().split_once(char::is_whitespace)?;
            Some((pid.parse().ok()?, name.trim().to_owned()))
        })
        .collect()
}

/// `pid elapsed command` lines, joined with the executables' names; the newest first.
fn parse_processes(text: &str, names: &HashMap<u32, String>) -> Vec<DebugProcess> {
    let mut out: Vec<DebugProcess> = text
        .lines()
        .filter_map(|line| {
            let (pid, rest) = line.trim().split_once(char::is_whitespace)?;
            let (elapsed, command) = rest.trim_start().split_once(char::is_whitespace)?;
            let pid = pid.parse().ok()?;
            let command = command.trim().to_owned();
            let executable = names.get(&pid).cloned().unwrap_or_default();
            let node = is_node(&executable, &command);
            let name = match () {
                () if node => "node".to_owned(),
                () if executable.is_empty() => command.clone(),
                () => executable,
            };
            Some(DebugProcess {
                pid,
                name,
                command,
                elapsed: crate::status::parse_elapsed(elapsed),
                node,
            })
        })
        .collect();
    out.sort_by(|a, b| a.elapsed.cmp(&b.elapsed).then(b.pid.cmp(&a.pid)));
    out
}

/// The user's own processes: another user's cannot be debugged without being root.
pub(crate) fn processes() -> Vec<DebugProcess> {
    let ps = |columns: &str| {
        run(Command::new("ps").args(["-xww", "-o", columns]), Duration::from_secs(5))
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    };
    let names = parse_names(&ps("pid=,ucomm="));
    let mut list = parse_processes(&ps("pid=,etime=,command="), &names);
    let own = std::process::id();
    list.retain(|p| p.pid != own && p.name != "ps");
    list
}

#[tauri::command]
pub async fn debug_processes() -> Result<Vec<DebugProcess>> {
    crate::github::blocking(|| Ok(processes())).await
}

// ---- Node by its process id ---------------------------------------------------------------------------------------

/// Whether a Node inspector answers on a port of this machine.
fn is_inspector(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(300)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let ask = format!("GET /json/version HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(ask.as_bytes()).is_err() {
        return false;
    }
    let mut answer = vec![];
    let mut buffer = [0u8; 1024];
    while let Ok(n) = stream.read(&mut buffer) {
        answer.extend_from_slice(&buffer[..n]);
        if n == 0 || answer.len() > 4096 {
            break;
        }
    }
    let text = String::from_utf8_lossy(&answer);
    text.contains("Protocol-Version") && text.contains("node.js")
}

/// The inspector port of a Node process, opened by SIGUSR1 when it has none.
fn inspector_port(pid: u32) -> Result<u16> {
    let find = |known: &[u16]| {
        crate::status::ports_of(pid)
            .into_iter()
            .filter(|p| !known.contains(p))
            .find(|p| is_inspector(*p))
    };
    let before = crate::status::ports_of(pid);
    if let Some(port) = before.iter().copied().find(|p| is_inspector(*p)) {
        return Ok(port);
    }
    // SIGUSR1 ends a program that does not handle it: only Node gets it.
    if !processes().iter().any(|p| p.pid == pid && p.node) {
        return Err(format!("Process {pid} is not a Node process that is running."));
    }
    let sent = run(
        Command::new("kill").args(["-USR1", &pid.to_string()]),
        Duration::from_secs(5),
    );
    if !sent.is_some_and(|o| o.status.success()) {
        return Err(format!("Could not signal process {pid}."));
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if let Some(port) = find(&before) {
            return Ok(port);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(format!(
        "Process {pid} did not open its inspector: another Node process may hold port 9229. Stop that one, or start \
         this one with --inspect=0."
    ))
}

/// A process id, written as a number or a string.
fn pid_of(value: &Value) -> Option<u32> {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .or_else(|| value.as_str()?.trim().parse().ok())
}

/// An `attach` configuration as the adapter takes it, its variables filled.
pub(crate) fn prepare_attach(adapter: Adapter, config: &mut Map<String, Value>) -> Result<()> {
    let key = if adapter == Adapter::Lldb { "pid" } else { "processId" };
    let Some(value) = config.get(key).filter(|v| !v.is_null()).cloned() else {
        return Ok(());
    };
    let pid = pid_of(&value).ok_or_else(|| format!("“{key}” is not a process id: {value}."))?;
    if adapter == Adapter::Node {
        // js-debug's own server leaves this to its VS Code extension.
        config.remove(key);
        config.insert("address".into(), json!("127.0.0.1"));
        config.insert("port".into(), json!(inspector_port(pid)?));
    } else {
        config.insert(key.into(), json!(pid));
    }
    Ok(())
}

/// Where a debugpy attach configuration's server listens (`connect`, or `host` and `port`): none for a process id.
pub(crate) fn debugpy_server(config: &Map<String, Value>) -> Result<Option<std::net::SocketAddr>> {
    let place = config.get("connect").unwrap_or(&Value::Null);
    let port = place.get("port").or_else(|| config.get("port"));
    let Some(port) = port.filter(|p| !p.is_null()) else {
        return Ok(None);
    };
    let port = port
        .as_u64()
        .or_else(|| port.as_str()?.parse().ok())
        .and_then(|p| u16::try_from(p).ok())
        .ok_or_else(|| format!("“port” is not a port: {port}."))?;
    let host = place
        .get("host")
        .or_else(|| config.get("host"))
        .and_then(Value::as_str)
        .unwrap_or("127.0.0.1");
    std::net::ToSocketAddrs::to_socket_addrs(&(host, port))
        .map_err(|e| format!("Could not find {host}: {e}"))?
        .min_by_key(|a| !a.is_ipv4())
        .map(Some)
        .ok_or_else(|| format!("Could not find {host}."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_where_debugpy_listens() {
        let server = |config: Value| debugpy_server(config.as_object().unwrap()).unwrap();
        assert_eq!(server(json!({ "processId": 4 })), None);
        assert_eq!(
            server(json!({ "connect": { "host": "127.0.0.1", "port": 5678 } })),
            Some(([127, 0, 0, 1], 5678).into())
        );
        assert_eq!(
            server(json!({ "host": "localhost", "port": "5679" })),
            Some(([127, 0, 0, 1], 5679).into())
        );
        assert!(debugpy_server(json!({ "port": "x" }).as_object().unwrap()).is_err());
    }

    #[test]
    fn lists_processes_newest_first() {
        let names = parse_names("  41 node\n  42 Google Chrome He\n  43 node\n 44 MainThread\n");
        assert_eq!(names[&42], "Google Chrome He");
        let list = parse_processes(
            "  41    02:10 next-server (v15.1.0)\n  42 1-00:00:00 /Applications/Google Chrome.app/x --type=gpu\n  43 00:05 node server.js --port 3000\n  44 00:06 /usr/bin/node a.js\n",
            &names,
        );
        let short: Vec<(u32, &str, bool, u64)> = list
            .iter()
            .map(|p| (p.pid, p.name.as_str(), p.node, p.elapsed))
            .collect();
        assert_eq!(
            short,
            [
                (43, "node", true, 5),
                (44, "node", true, 6),
                // A server that renamed itself is still Node.
                (41, "node", true, 130),
                (42, "Google Chrome He", false, 86_400),
            ]
        );
        assert_eq!(list[2].command, "next-server (v15.1.0)");
    }

    #[test]
    fn takes_process_ids_as_numbers() {
        let mut lldb = json!({ "pid": "812" }).as_object().cloned().unwrap();
        prepare_attach(Adapter::Lldb, &mut lldb).unwrap();
        assert_eq!(lldb["pid"], 812);
        let mut python = json!({ "processId": 9, "justMyCode": false })
            .as_object()
            .cloned()
            .unwrap();
        prepare_attach(Adapter::Python, &mut python).unwrap();
        assert_eq!(python["processId"], 9);
        let mut bad = json!({ "pid": "web" }).as_object().cloned().unwrap();
        assert!(
            prepare_attach(Adapter::Lldb, &mut bad)
                .unwrap_err()
                .contains("not a process id")
        );
        // By port: nothing to look for.
        let mut node = json!({ "port": 9229 }).as_object().cloned().unwrap();
        prepare_attach(Adapter::Node, &mut node).unwrap();
        assert_eq!(node["port"], 9229);
    }

    #[test]
    fn never_signals_what_is_not_node() {
        let mut child = Command::new("sleep").arg("20").spawn().unwrap();
        let error = inspector_port(child.id()).unwrap_err();
        assert!(error.contains("not a Node process"), "{error}");
        assert!(child.try_wait().unwrap().is_none(), "still running");
        let _ = child.kill();
        let _ = child.wait();
    }
}
