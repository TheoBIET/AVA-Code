//! A few `sh` loops kept running in WSL that run AVA's short commands (git status, gh, which…) one after another, in
//! place of a `wsl.exe` each: starting one costs about 180 ms, seconds when Defender scans it, and AVA runs hundreds.
//! Orca does the same (its `wsl-command-loop`). A loop that fails its first command turns the loops off for the session;
//! a command no loop is free for runs through its own `wsl.exe`, as before.

use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, ExitStatus, Output, Stdio};
#[cfg(windows)]
use std::sync::Mutex;
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use base64::Engine;

/// The loop, run as `sh -c SCRIPT ava-loop <marker>`. A request is a line, the base64 of a script; the answer a line
/// `<marker> <exit code> <stdout's length> <stderr's length>`, then those bytes. A command reads nothing.
const SCRIPT: &str = r#"d=$(mktemp -d) || exit 1
trap 'rm -rf "$d"' EXIT
while IFS= read -r req; do
  printf '%s' "$req" | base64 -d > "$d/cmd" || exit 1
  sh "$d/cmd" </dev/null >"$d/out" 2>"$d/err"
  code=$?
  printf '%s %s %s %s\n' "$1" "$code" "$(wc -c <"$d/out")" "$(wc -c <"$d/err")"
  cat "$d/out" "$d/err"
done"#;

/// The arguments that start a loop after the shell's own path: `-c SCRIPT ava-loop <marker>`.
fn loop_args(marker: &str) -> [&str; 4] {
    ["-c", SCRIPT, "ava-loop", marker]
}

/// One running loop.
pub struct Loop {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    marker: String,
    /// When it last finished a command: the pool ends the ones idle too long.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub idle_since: Instant,
}

impl Loop {
    /// Starts a loop with `command` (`wsl.exe … --exec sh`, or `sh` in tests), to which the loop's arguments are added.
    pub fn start(mut command: std::process::Command) -> io::Result<Self> {
        let marker = format!("ava-loop-{}", uuid::Uuid::new_v4().simple());
        let mut child = command
            .args(loop_args(&marker))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err(io::Error::other("the loop has no pipes"));
        };
        let mut running = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            marker,
            idle_since: Instant::now(),
        };
        // It works, or it is not used.
        let check = running.run("printf ok")?;
        if !check.status.success() || check.stdout != b"ok" {
            return Err(io::Error::other("the loop's check failed"));
        }
        Ok(running)
    }

    /// Runs `script` with `sh` and waits for it. An error leaves the loop unusable.
    pub fn run(&mut self, script: &str) -> io::Result<Output> {
        let mut request = base64::engine::general_purpose::STANDARD.encode(script);
        request.push('\n');
        self.stdin.write_all(request.as_bytes())?;
        self.stdin.flush()?;
        let mut header = String::new();
        if self.stdout.read_line(&mut header)? == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the loop ended"));
        }
        let mut words = header.split_whitespace();
        if words.next() != Some(self.marker.as_str()) {
            return Err(io::Error::other(format!("the loop answered {header:?}")));
        }
        let mut number = || -> io::Result<usize> {
            words
                .next()
                .and_then(|w| w.parse().ok())
                .ok_or_else(|| io::Error::other(format!("the loop answered {header:?}")))
        };
        let (code, out, err) = (number()?, number()?, number()?);
        let mut stdout = vec![0; out];
        self.stdout.read_exact(&mut stdout)?;
        let mut stderr = vec![0; err];
        self.stdout.read_exact(&mut stderr)?;
        Ok(Output {
            status: exit_status(code),
            stdout,
            stderr,
        })
    }
}

impl Drop for Loop {
    fn drop(&mut self) {
        // The shell in WSL sees its input close and ends.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
fn exit_status(code: usize) -> ExitStatus {
    use std::os::windows::process::ExitStatusExt;
    ExitStatus::from_raw(u32::try_from(code).unwrap_or(1))
}

#[cfg(unix)]
fn exit_status(code: usize) -> ExitStatus {
    use std::os::unix::process::ExitStatusExt;
    ExitStatus::from_raw(i32::try_from(code).unwrap_or(1) << 8)
}

/// `arg` quoted for `sh`.
fn quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', r"'\''"))
}

/// The distro (`None`: WSL's default) and the script that run what `wsl.exe` would with `args` (as `wsl_args` writes
/// them: `-d`, `--cd`, then `--exec` and the program); `None` when an argument is not UTF-8.
pub fn script_of(args: &[OsString]) -> Option<(Option<String>, String)> {
    let mut distro = None;
    let mut dir = None;
    let mut rest = args.iter();
    let argv: Vec<&str> = loop {
        match rest.next()?.to_str()? {
            "-d" => distro = Some(rest.next()?.to_str()?.to_owned()),
            "--cd" => dir = Some(rest.next()?.to_str()?),
            "--exec" => break rest.map(|a| a.to_str()).collect::<Option<_>>()?,
            _ => return None,
        }
    };
    if argv.is_empty() {
        return None;
    }
    let mut script = String::new();
    if let Some(dir) = dir {
        script.push_str(&format!("cd -- {} || exit 1\n", quote(dir)));
    }
    let words: Vec<String> = argv.iter().map(|a| quote(a)).collect();
    script.push_str(&format!("exec {}\n", words.join(" ")));
    Some((distro, script))
}

/// The loops, by distro: the idle ones, and how many there are.
#[cfg(windows)]
struct Pool {
    idle: Vec<(Option<String>, Loop)>,
    live: usize,
}

#[cfg(windows)]
static POOL: Mutex<Pool> = Mutex::new(Pool {
    idle: Vec::new(),
    live: 0,
});
/// Set when a loop failed to start: every command takes its own `wsl.exe` from then on.
#[cfg(windows)]
static OFF: AtomicBool = AtomicBool::new(false);
/// At most this many loops at once; a command finding them all busy takes its own `wsl.exe`.
#[cfg(windows)]
const MOST: usize = 4;
/// A loop idle for this long ends, so a quiet AVA does not keep the distro awake.
#[cfg(windows)]
const IDLE: std::time::Duration = std::time::Duration::from_secs(20);

/// Runs what `wsl.exe` would with `args` in a loop; `None` when none is free (or the loops are off): the caller runs
/// its own `wsl.exe`.
#[cfg(windows)]
pub fn output(args: &[OsString]) -> Option<io::Result<Output>> {
    if OFF.load(Ordering::Relaxed) {
        return None;
    }
    let (distro, script) = script_of(args)?;
    let taken = {
        let mut pool = POOL.lock().unwrap_or_else(|e| e.into_inner());
        match pool.idle.iter().position(|(d, _)| *d == distro) {
            Some(at) => Some(pool.idle.swap_remove(at).1),
            None if pool.live < MOST => {
                pool.live += 1;
                None
            }
            None => return None,
        }
    };
    let mut running = match taken {
        Some(running) => running,
        None => match Loop::start(launcher(distro.as_deref())) {
            Ok(running) => {
                start_reaper();
                running
            }
            Err(e) => {
                eprintln!("WSL command loop off: {e}");
                OFF.store(true, Ordering::Relaxed);
                POOL.lock().unwrap_or_else(|e| e.into_inner()).live -= 1;
                return None;
            }
        },
    };
    let result = running.run(&script);
    let mut pool = POOL.lock().unwrap_or_else(|e| e.into_inner());
    if result.is_ok() {
        running.idle_since = Instant::now();
        pool.idle.push((distro, running));
    } else {
        pool.live -= 1;
    }
    Some(result)
}

/// `wsl.exe [-d distro] --exec sh`, without a console window.
#[cfg(windows)]
fn launcher(distro: Option<&str>) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new("wsl.exe");
    if let Some(distro) = distro {
        command.args(["-d", distro]);
    }
    command.args(["--exec", "sh"]).creation_flags(0x0800_0000);
    command
}

/// Ends the loops idle for `IDLE`, every few seconds.
#[cfg(windows)]
fn start_reaper() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(5));
                let old: Vec<Loop> = {
                    let mut pool = POOL.lock().unwrap_or_else(|e| e.into_inner());
                    let (old, kept) = std::mem::take(&mut pool.idle)
                        .into_iter()
                        .partition(|(_, l)| l.idle_since.elapsed() >= IDLE);
                    pool.idle = kept;
                    let old: Vec<Loop> = old.into_iter().map(|(_, l): (Option<String>, Loop)| l).collect();
                    pool.live -= old.len();
                    old
                };
                // Killed outside the lock.
                drop(old);
            }
        });
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn a_script_runs_what_wsl_would() {
        let (distro, script) = script_of(&args(&[
            "-d",
            "Ubuntu",
            "--cd",
            "/home/me/it's",
            "--exec",
            "env",
            "A=b c",
            "git",
            "status",
        ]))
        .unwrap();
        assert_eq!(distro.as_deref(), Some("Ubuntu"));
        assert_eq!(
            script,
            "cd -- '/home/me/it'\\''s' || exit 1\nexec 'env' 'A=b c' 'git' 'status'\n"
        );
        assert_eq!(script_of(&args(&["--exec", "true"])).unwrap().0, None);
        assert!(script_of(&args(&["--cd", "/tmp"])).is_none());
        assert!(script_of(&args(&["--weird", "--exec", "true"])).is_none());
    }

    #[test]
    fn a_loop_runs_commands_one_after_another() {
        let mut running = Loop::start(std::process::Command::new("sh")).unwrap();
        let dir = std::env::temp_dir();
        let dir = dir.to_str().unwrap();
        let (_, script) = script_of(&args(&[
            "--cd",
            dir,
            "--exec",
            "sh",
            "-c",
            "printf 'a\\nb'; printf 'oops' >&2; exit 3",
        ]))
        .unwrap();
        let out = running.run(&script).unwrap();
        assert_eq!(out.stdout, b"a\nb");
        assert_eq!(out.stderr, b"oops");
        assert_eq!(out.status.code(), Some(3));
        // Binary output and nothing on stdin.
        let (_, script) = script_of(&args(&["--exec", "sh", "-c", "printf '\\000\\377'; cat"])).unwrap();
        let out = running.run(&script).unwrap();
        assert_eq!(out.stdout, [0, 255]);
        assert!(out.status.success());
        let (_, script) = script_of(&args(&["--exec", "no-such-program-ava"])).unwrap();
        assert_eq!(running.run(&script).unwrap().status.code(), Some(127));
    }
}
