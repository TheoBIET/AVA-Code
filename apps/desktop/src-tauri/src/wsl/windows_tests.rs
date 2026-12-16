//! Tests against a real WSL distro, on Windows only (the `windows-wsl` workflow runs them with `--ignored`).
//!
//! Each one is `#[ignore]`: a plain `cargo test` on a Windows machine without WSL still passes. They run the default
//! distro's own programs through [`super::Command`], as the rest of the backend does, and check what arrived in Linux.

use super::Stdio;
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

use super::windows::{Distro, distro, login_path};
use super::{Command, kill_tree, native_path, wsl_args};

/// The default distro; the workflow names the one it installed in `AVA_WSL_DISTRO`.
fn the_distro() -> &'static Distro {
    distro().expect("no default WSL distro: is one installed, and set as the default?")
}

/// Runs `command`, fails the test with its standard error unless it succeeds, and gives its trimmed standard output.
fn run(command: &mut Command) -> String {
    let output = command.output().expect("wsl.exe did not start");
    let stdout = String::from_utf8_lossy(&output.stdout).trim_end().to_owned();
    // wsl.exe writes its own errors in UTF-16; the lossy text still shows them, with NULs.
    let stderr = String::from_utf8_lossy(&output.stderr).replace('\0', "");
    assert!(
        output.status.success(),
        "{} — stdout: {stdout:?}, stderr: {stderr:?}",
        output.status
    );
    stdout
}

/// A folder of its own in the distro user's home, made from WSL and removed when dropped.
struct LinuxDir {
    linux: String,
}

impl LinuxDir {
    fn new(name: &str) -> Self {
        let linux = format!("{}/ava-wsl-test-{name}-{}", the_distro().home, std::process::id());
        run(Command::new("mkdir").args(["-p", &linux]));
        Self { linux }
    }

    fn share(&self) -> PathBuf {
        native_path(&self.linux)
    }
}

impl Drop for LinuxDir {
    fn drop(&mut self) {
        let _ = Command::new("rm").args(["-rf", &self.linux]).status();
    }
}

#[test]
#[ignore = "needs WSL"]
fn the_default_distro_is_found_with_a_linux_home_and_shell() {
    let distro = the_distro();
    if let Ok(expected) = std::env::var("AVA_WSL_DISTRO") {
        assert_eq!(distro.name, expected);
    }
    assert!(distro.home.starts_with('/'), "home: {}", distro.home);
    assert!(distro.shell.starts_with('/'), "shell: {}", distro.shell);
    // The shell is a real program of the distro.
    run(Command::new("test").args(["-x", &distro.shell]));
    // And the home, seen from Windows, is a folder.
    let home = native_path(&distro.home);
    assert!(home.is_dir(), "{} is not a folder", home.display());
}

#[test]
#[ignore = "needs WSL"]
fn git_runs_in_wsl() {
    let version = run(Command::new("git").arg("--version"));
    assert!(version.starts_with("git version"), "{version:?}");
    // It is the distro's git, not a Windows one: it reports a Linux build.
    let exec_path = run(Command::new("git").arg("--exec-path"));
    assert!(exec_path.starts_with('/'), "{exec_path:?}");
}

#[test]
#[ignore = "needs WSL"]
fn a_folder_made_in_wsl_is_seen_from_windows_and_is_a_working_directory() {
    let dir = LinuxDir::new("share");
    let share = dir.share();
    let expected = format!(r"\\wsl.localhost\{}\", the_distro().name);
    assert!(share.to_string_lossy().starts_with(&expected), "{}", share.display());
    assert!(share.is_dir(), "{} is not a folder from Windows", share.display());

    // A file written from Windows is read in WSL, and the other way round.
    std::fs::write(share.join("from-windows.txt"), "written on Windows").unwrap();
    let read = run(Command::new("cat").arg(format!("{}/from-windows.txt", dir.linux)));
    assert_eq!(read, "written on Windows");
    run(Command::new("touch").arg(format!("{}/from-linux.txt", dir.linux)));
    assert!(share.join("from-linux.txt").is_file());

    // A share path as the working directory: the program runs in the matching Linux folder.
    let pwd = run(Command::new("pwd").arg("-P").current_dir(&share));
    assert_eq!(pwd, dir.linux);
    // As `canonicalize` gives it too (`\\?\UNC\wsl.localhost\...`).
    let canonical = std::fs::canonicalize(&share).unwrap();
    let pwd = run(Command::new("pwd").arg("-P").current_dir(&canonical));
    assert_eq!(pwd, dir.linux, "from {}", canonical.display());
}

#[test]
#[ignore = "needs WSL"]
fn environment_values_arrive_in_linux_form_and_can_be_removed() {
    let distro = the_distro();
    let home = native_path(&distro.home);
    let value = run(Command::new("printenv").arg("AVA_DIR").env("AVA_DIR", &home));
    assert_eq!(value, distro.home);
    let value = run(Command::new("printenv")
        .arg("AVA_DRIVE")
        .env("AVA_DRIVE", r"C:\Windows"));
    assert_eq!(value, "/mnt/c/Windows");
    // A plain value is left alone.
    let value = run(Command::new("printenv").arg("AVA_PLAIN").env("AVA_PLAIN", "a b;c"));
    assert_eq!(value, "a b;c");

    // WSL sets `WSL_DISTRO_NAME` in every process; `env_remove` takes it away. `--exec` leaves `$…` to `sh`.
    let script = r#"printf '%s' "${WSL_DISTRO_NAME-unset}""#;
    let value = run(Command::new("sh").args(["-c", script]));
    assert_eq!(value, distro.name);
    let value = run(Command::new("sh").args(["-c", script]).env_remove("WSL_DISTRO_NAME"));
    assert_eq!(value, "unset");
}

#[test]
#[ignore = "needs WSL"]
fn path_falls_back_to_the_login_shells() {
    let login = login_path().expect("the login shell's PATH was not read");
    assert!(login.split(':').any(|dir| dir == "/usr/bin"), "{login}");
    let path = run(Command::new("printenv").arg("PATH"));
    assert_eq!(path, login);

    // A PATH the caller gives wins, Windows separators and paths turned Linux.
    let given = format!(r"C:\Windows;\\wsl.localhost\{}\usr\bin", the_distro().name);
    let path = run(Command::new("printenv").arg("PATH").env("PATH", given));
    assert_eq!(path, "/mnt/c/Windows:/usr/bin");
}

#[test]
#[ignore = "needs WSL"]
fn a_share_path_argument_arrives_as_its_linux_path() {
    let distro = the_distro();
    let echoed = run(Command::new("echo").arg(native_path(&distro.home)));
    assert_eq!(echoed, distro.home);
    // A drive's path is its mount, which exists in the distro.
    run(Command::new("test").args(["-d", r"C:\Windows"]));
    // The program's own path as a share path runs it too.
    let program = native_path("/usr/bin/echo");
    let echoed = run(Command::new(&program).arg("from a share path"));
    assert_eq!(echoed, "from a share path");
}

#[test]
#[ignore = "needs WSL"]
fn arguments_keep_their_boundaries_and_quotes() {
    let printed = run(Command::new("printf").args(["[%s]", "a b", "", r#"say "hi""#, r"back\slash", "$HOME", "50%"]));
    assert_eq!(printed, r#"[a b][][say "hi"][back\slash][$HOME][50%]"#);
}

#[test]
#[ignore = "needs WSL"]
fn a_windows_program_stays_native() {
    let echoed = run(Command::new("cmd.exe").args(["/c", "echo", "hi"]));
    assert_eq!(echoed, "hi");
    // Its working directory stays a Windows one, untranslated.
    let cwd = run(Command::new("cmd.exe").args(["/c", "cd"]).current_dir(r"C:\Windows"));
    assert!(cwd.eq_ignore_ascii_case(r"C:\Windows"), "{cwd:?}");
    // And it gets Windows' environment, not the distro's.
    let os = run(Command::new("cmd.exe").args(["/c", "echo", "%OS%"]));
    assert_eq!(os, "Windows_NT");
}

#[test]
#[ignore = "needs WSL"]
fn wsl_exe_in_conpty_gives_the_output_back() {
    let distro = the_distro();
    let pty = native_pty_system()
        .openpty(PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    // `printf` joins its arguments: the marker is in the output only, never in the command line ConPTY echoes as the
    // window's title.
    let args: Vec<OsString> = ["%s-%s-%s\\n", "ava", "conpty", "ok"].map(OsString::from).into();
    let mut cmd = CommandBuilder::new("wsl.exe");
    cmd.args(wsl_args(
        Some(&distro.name),
        OsStr::new("printf"),
        &args,
        Some(&native_path(&distro.home)),
        &[("AVA_TERMINAL".into(), Some("1".into()))],
    ));
    let mut child = pty.slave.spawn_command(cmd).unwrap();
    drop(pty.slave);

    // ConPTY keeps its output open while the master lives: read on a thread, wait for the marker with a deadline.
    let mut reader = pty.master.try_clone_reader().unwrap();
    let mut writer = pty.master.take_writer().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(60);
    let mut seen = Vec::new();
    let mut answered = false;
    while !String::from_utf8_lossy(&seen).contains("ava-conpty-ok") {
        // portable-pty opens ConPTY with PSEUDOCONSOLE_INHERIT_CURSOR: it asks where the cursor is (`ESC[6n`) and
        // holds every output back until the terminal answers, as xterm.js does in AVA.
        if !answered && seen.windows(4).any(|w| w == b"\x1b[6n") {
            writer.write_all(b"\x1b[1;1R").unwrap();
            writer.flush().unwrap();
            answered = true;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok(chunk) => seen.extend(chunk),
            Err(_) => panic!("no output from wsl.exe in ConPTY: {:?}", String::from_utf8_lossy(&seen)),
        }
    }
    let status = child.wait().unwrap();
    assert!(status.success(), "{status:?}");
}

#[test]
#[ignore = "needs WSL"]
fn kill_tree_ends_a_program_running_in_wsl() {
    // An odd duration, so the Linux process can be told apart from any other `sleep`.
    const PATTERN: &str = "^sleep 4242$";
    let mut child = Command::new("sleep")
        .arg("4242")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let running = || {
        Command::new("pgrep")
            .args(["-f", PATTERN])
            .stdout(Stdio::null())
            .status()
            .unwrap()
            .success()
    };
    // Wait until it runs in the distro.
    let started = Instant::now();
    while !running() {
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "sleep never started in WSL"
        );
        assert!(child.try_wait().unwrap().is_none(), "wsl.exe ended early");
        std::thread::sleep(Duration::from_millis(200));
    }

    kill_tree(child.id());

    // wsl.exe ends on Windows…
    let killed = Instant::now();
    while child.try_wait().unwrap().is_none() {
        assert!(killed.elapsed() < Duration::from_secs(10), "wsl.exe still runs");
        std::thread::sleep(Duration::from_millis(100));
    }
    // …and the program with it in Linux.
    while running() {
        if killed.elapsed() > Duration::from_secs(15) {
            let _ = Command::new("pkill").args(["-f", PATTERN]).status();
            panic!("sleep still runs in WSL after kill_tree");
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
#[ignore = "needs WSL"]
fn short_commands_share_a_loop_and_keep_their_output() {
    the_distro();
    let started = Instant::now();
    for i in 0..20 {
        let output = Command::new("sh")
            .args(["-c", &format!("printf \"{i} $HOME\"; printf e >&2; exit 2")])
            .current_dir(native_path("/tmp"))
            .output()
            .expect("the command did not run");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.starts_with(&format!("{i} /")), "{stdout}");
        assert_eq!(output.stderr, b"e");
        assert_eq!(output.status.code(), Some(2));
    }
    // A wsl.exe each would take seconds; one loop, well under.
    eprintln!("20 commands in {:?}", started.elapsed());
}

#[test]
#[ignore = "needs WSL"]
fn the_server_in_wsl_runs_programs() {
    let connection = super::server::connection(Some(&the_distro().name))
        .expect("AVA's WSL server did not start: was it built first (pnpm build:wsl-server)?");
    assert!(connection.alive());
    // Through it: input in, output and exit code out, a missing program said so.
    let mut child = Command::new("sh")
        .args(["-c", "read line; printf \"got $line\"; exit 3"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    assert!(child.id() >= 0x4000_0000, "not through the server: {}", child.id());
    child.stdin.take().unwrap().write_all(b"hello\n").unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(String::from_utf8_lossy(&output.stdout), "got hello");
    assert_eq!(output.status.code(), Some(3));
    let missing = Command::new("no-such-program-ava").output().unwrap_err();
    assert_eq!(missing.kind(), std::io::ErrorKind::NotFound);
}

#[test]
#[ignore = "needs WSL"]
fn an_agent_in_wsl_reaches_avas_port_at_the_loopback() {
    // AVA's server on Windows, on its loopback only, as the boards' is.
    let windows = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = windows.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in windows.incoming().flatten() {
            let mut stream = stream;
            let mut line = [0u8; 5];
            stream.read_exact(&mut line).unwrap();
            stream.write_all(b"pong from windows").unwrap();
        }
    });
    assert!(super::server::forward(port), "the port was not forwarded");
    assert!(super::server::forwarding());
    assert_eq!(crate::board::wsl_host::host(), "127.0.0.1");
    // From Linux, 127.0.0.1 is the distro's own: the server there carries it to Windows.
    let answer = run(Command::new("bash").args([
        "-c",
        &format!("exec 3<>/dev/tcp/127.0.0.1/{port}; printf 'ping\\n' >&3; cat <&3"),
    ]));
    assert_eq!(answer, "pong from windows");
}

#[test]
#[ignore = "needs WSL"]
fn a_terminal_runs_in_a_linux_pty_of_the_server() {
    let argv = wsl_args(
        Some(&the_distro().name),
        OsStr::new("sh"),
        &[
            OsString::from("-c"),
            OsString::from("stty size; read x; echo \"got $x\"; stty size"),
        ],
        None,
        &[],
    );
    let size = |cols, rows| PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    let mut pty = super::pty::open(&argv, size(100, 30))
        .expect("AVA's WSL server did not start")
        .expect("the terminal did not open");
    let (said, saying) = mpsc::channel();
    let mut reader = pty.reader;
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n @ 1..) = reader.read(&mut buf) {
            let _ = said.send(String::from_utf8_lossy(&buf[..n]).into_owned());
        }
    });
    let mut text = String::new();
    let mut until = |wanted: &str| {
        let started = Instant::now();
        while !text.contains(wanted) {
            assert!(started.elapsed() < Duration::from_secs(20), "no {wanted:?} in {text:?}");
            if let Ok(more) = saying.recv_timeout(Duration::from_millis(200)) {
                text.push_str(&more);
            }
        }
    };
    until("30 100");
    pty.master.resize(size(120, 40)).unwrap();
    pty.writer.write_all(b"hi\r").unwrap();
    until("got hi");
    until("40 120");
    assert_eq!(pty.child.wait().unwrap().exit_code(), 0);
}
