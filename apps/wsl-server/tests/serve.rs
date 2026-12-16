//! The client against the real server binary, on this machine (macOS or Linux): what AVA on Windows gets from WSL.
#![cfg(unix)]

use std::io::{Read, Write};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ava_wsl_server::client::{Connection, Process};
use ava_wsl_server::protocol::{Io, Spawn};

fn server() -> Arc<Connection> {
    let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_ava-wsl-server"));
    command.arg("serve");
    Connection::start(command).expect("the server did not start")
}

fn sh(script: &str) -> Spawn {
    Spawn {
        program: "sh".into(),
        args: vec!["-c".into(), script.into()],
        stdout: Io::Piped,
        stderr: Io::Piped,
        ..Spawn::default()
    }
}

fn read_all(process: &mut Process) -> (String, String) {
    let mut out = String::new();
    let mut err = String::new();
    if let Some(stdout) = process.stdout.as_mut() {
        stdout.read_to_string(&mut out).unwrap();
    }
    if let Some(stderr) = process.stderr.as_mut() {
        stderr.read_to_string(&mut err).unwrap();
    }
    (out, err)
}

#[test]
fn output_error_and_exit_code_come_back() {
    let connection = server();
    let mut process = connection.spawn(&sh("printf out; printf err >&2; exit 3")).unwrap();
    assert_eq!(read_all(&mut process), ("out".into(), "err".into()));
    assert_eq!(process.handle.wait().unwrap(), 3);
}

#[test]
fn many_processes_share_one_server() {
    let connection = server();
    let started = Instant::now();
    let mut processes: Vec<Process> = (0..20)
        .map(|i| connection.spawn(&sh(&format!("printf {i}"))).unwrap())
        .collect();
    for (i, process) in processes.iter_mut().enumerate() {
        assert_eq!(read_all(process).0, i.to_string());
        assert_eq!(process.handle.wait().unwrap(), 0);
    }
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn the_directory_and_environment_are_the_ones_asked_for() {
    let connection = server();
    let dir = std::env::temp_dir().canonicalize().unwrap();
    let mut request = sh("pwd -P; printf \"$AVA_X|${HOME-gone}\"");
    request.cwd = Some(dir.to_string_lossy().into_owned());
    request.env = vec![("AVA_X".into(), Some("a b".into())), ("HOME".into(), None)];
    let mut process = connection.spawn(&request).unwrap();
    let (out, _) = read_all(&mut process);
    assert_eq!(out, format!("{}\na b|gone", dir.display()));
}

#[test]
fn input_goes_in_and_closing_it_ends_cat() {
    let connection = server();
    let mut request = sh("cat");
    request.stdin = Io::Piped;
    let mut process = connection.spawn(&request).unwrap();
    let mut stdin = process.stdin.take().unwrap();
    let big = vec![b'x'; 300_000];
    stdin.write_all(&big).unwrap();
    drop(stdin);
    let mut out = Vec::new();
    process.stdout.as_mut().unwrap().read_to_end(&mut out).unwrap();
    assert_eq!(out.len(), big.len());
    assert_eq!(process.handle.wait().unwrap(), 0);
}

#[test]
fn a_missing_program_is_not_found() {
    let connection = server();
    let error = connection
        .spawn(&Spawn {
            program: "no-such-program-ava".into(),
            ..Spawn::default()
        })
        .err()
        .unwrap();
    assert_eq!(error.kind(), std::io::ErrorKind::NotFound);
}

#[test]
fn kill_ends_the_process_and_what_it_started() {
    let connection = server();
    let marker = format!("ava-kill-{}", std::process::id());
    let mut process = connection
        .spawn(&sh(&format!("sleep 30 & echo $!; exec sleep 31 # {marker}")))
        .unwrap();
    let mut line = [0u8; 32];
    let n = process.stdout.as_mut().unwrap().read(&mut line).unwrap();
    let background: i32 = String::from_utf8_lossy(&line[..n]).trim().parse().unwrap();
    let started = Instant::now();
    process.handle.kill().unwrap();
    assert_eq!(process.handle.wait().unwrap(), 128 + 9);
    assert!(started.elapsed() < Duration::from_secs(5));
    std::thread::sleep(Duration::from_millis(200));
    // SAFETY: probing a pid with signal 0.
    assert_ne!(unsafe { libc_kill(background, 0) }, 0, "the background sleep survived");
}

unsafe extern "C" {
    #[link_name = "kill"]
    fn libc_kill(pid: i32, signal: i32) -> i32;
}

#[test]
fn a_terminal_runs_with_a_tty_and_takes_a_new_size() {
    let connection = server();
    let mut request = sh("stty size; read line; stty size; printf \"got $line\"");
    request.pty = Some((100, 30));
    let mut process = connection.spawn(&request).unwrap();
    let mut stdout = process.stdout.take().unwrap();
    let mut seen = String::new();
    let mut buf = [0u8; 256];
    while !seen.contains("30 100") {
        let n = stdout.read(&mut buf).unwrap();
        assert!(n > 0, "the terminal ended early: {seen:?}");
        seen.push_str(&String::from_utf8_lossy(&buf[..n]));
    }
    process.handle.resize(120, 40).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    process.stdin.as_mut().unwrap().write_all(b"hi\r").unwrap();
    let mut rest = String::new();
    stdout.read_to_string(&mut rest).unwrap();
    assert!(rest.contains("40 120"), "{rest:?}");
    assert!(rest.contains("got hi"), "{rest:?}");
    assert_eq!(process.handle.wait().unwrap(), 0);
}

#[test]
fn processes_end_with_the_server() {
    let marker_file = std::env::temp_dir().join(format!("ava-wsl-gone-{}", std::process::id()));
    let _ = std::fs::remove_file(&marker_file);
    {
        let connection = server();
        let process = connection
            .spawn(&sh(&format!("sleep 1; touch '{}'", marker_file.display())))
            .unwrap();
        drop(process);
        drop(connection);
    }
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!marker_file.exists(), "a process outlived the server");
}

/// A free port on the loopback.
fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn a_forwarded_port_reaches_the_server_here_both_ways() {
    // AVA's server on "Windows": answers each line in capitals, then closes.
    let here = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let to = here.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in here.incoming().flatten() {
            std::thread::spawn(move || {
                let mut stream = stream;
                let mut asked = Vec::new();
                let mut buf = [0u8; 4096];
                while !asked.ends_with(b"\n") {
                    let n = stream.read(&mut buf).unwrap();
                    assert!(n > 0);
                    asked.extend_from_slice(&buf[..n]);
                }
                stream.write_all(&asked.to_ascii_uppercase()).unwrap();
            });
        }
    });
    let connection = server();
    let port = free_port();
    connection.forward(port, to).unwrap();
    // Several agents at once, one of them sending more than a frame.
    let agents: Vec<_> = (0..4)
        .map(|i| {
            std::thread::spawn(move || {
                let mut agent = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
                let line = format!("{}{i}\n", "x".repeat(if i == 0 { 200_000 } else { 10 }));
                agent.write_all(line.as_bytes()).unwrap();
                let mut answer = String::new();
                agent.read_to_string(&mut answer).unwrap();
                assert_eq!(answer, line.to_uppercase());
            })
        })
        .collect();
    for agent in agents {
        agent.join().unwrap();
    }
    // A port taken in "Linux" says so.
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let error = connection.forward(taken.local_addr().unwrap().port(), to).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::AddrInUse);
}
