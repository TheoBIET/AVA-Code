//! Prechecks: whether an automation has anything to do, decided cheaply before an agent starts. New GitHub issues
//! since its last run, outdated dependencies (the project's own package managers), new CI failures, new commits, the
//! board moving, or a command of the user's (exit 0: work, 1: nothing to do). Nothing to do: the run is recorded as
//! skipped (runs.rs `skip`), with the reason, and no agent starts, no token is spent.
//!
//! A precheck that cannot tell (no `gh`, no network, an unknown lockfile, a command that fails otherwise) lets the
//! run go ahead: skipping work is worse than a run that finds nothing. What it found reaches the prompt as
//! `{{precheck}}`. A run started by hand is never prechecked.

use crate::wsl::Command;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How long one command of a precheck may take (an `outdated` reads the registry).
const TIMEOUT: Duration = Duration::from_secs(120);
/// How long `git fetch` may take before the log is read anyway.
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);
/// Items named in a reason; the rest are counted.
const NAMED: usize = 5;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Precheck {
    /// Always run.
    #[default]
    None,
    /// GitHub issues opened since the last run (`gh issue list`).
    NewIssues,
    /// Dependencies with a newer version (pnpm, npm, Cargo, uv).
    OutdatedDeps,
    /// CI runs that failed since the last run (`gh run list`).
    CiFailures,
    /// Commits on any branch since the last run, after a fetch.
    NewCommits,
    /// New commits or board changes since the last run.
    Activity,
    /// A shell command in the project's folder: exit 0 means work, 1 nothing to do.
    Command { command: String },
}

/// What a precheck decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Run, with what it found (or why it could not tell).
    Work(String),
    /// Nothing to do, and why.
    Skip(String),
}

impl Decision {
    fn unsure(why: impl std::fmt::Display) -> Self {
        Self::Work(format!("Could not check ({why}), so it runs."))
    }
}

/// What a precheck knows besides what its commands say.
pub struct Inputs<'a> {
    /// The project's folder; `None` for one of Home's (only a command makes sense there).
    pub dir: Option<&'a Path>,
    /// When its last run that went through started, in milliseconds; `None` before the first.
    pub since: Option<u64>,
    /// Tasks created or changed on its board since then.
    pub board_changes: usize,
}

/// A command a precheck runs.
#[derive(Debug, Clone)]
pub struct Call {
    pub program: String,
    pub args: Vec<String>,
    pub dir: PathBuf,
    pub timeout: Duration,
    pub env: Vec<(String, String)>,
}

/// What it said; `code` is `None` when it was stopped at its timeout.
#[derive(Debug, Clone, Default)]
pub struct Out {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Out {
    fn ok(&self) -> bool {
        self.code == Some(0)
    }

    /// Its error, in a line.
    fn why(&self) -> String {
        match self.code {
            None => "it took too long".to_owned(),
            Some(code) => first_line(&self.stderr)
                .or_else(|| first_line(&self.stdout))
                .map_or_else(|| format!("it exited with {code}"), str::to_owned),
        }
    }
}

fn first_line(text: &str) -> Option<&str> {
    text.lines().map(str::trim).find(|l| !l.is_empty())
}

fn last_line(text: &str) -> Option<&str> {
    text.lines().map(str::trim).rfind(|l| !l.is_empty())
}

/// Runs a call; `None` when it did not start.
pub type Exec<'a> = &'a dyn Fn(&Call) -> Option<Out>;

/// "Dec 12, 09:00", in local time.
fn when(ms: u64) -> String {
    i64::try_from(ms)
        .ok()
        .and_then(|ms| Local.timestamp_millis_opt(ms).single())
        .map_or_else(|| "the last run".to_owned(), |t| t.format("%b %-d, %H:%M").to_string())
}

fn utc(ms: u64) -> Option<DateTime<Utc>> {
    Utc.timestamp_millis_opt(i64::try_from(ms).ok()?).single()
}

/// After `since`, for a GitHub time (`2026-12-12T09:00:00Z`).
fn after(time: Option<&str>, since: u64) -> bool {
    let Some(time) = time.and_then(|t| DateTime::parse_from_rfc3339(t).ok()) else {
        return false;
    };
    u64::try_from(time.timestamp_millis()).is_ok_and(|t| t > since)
}

/// "#41 Checkout fails on Safari, #42 …, and 3 more".
fn named(items: &[String]) -> String {
    let mut out = items.iter().take(NAMED).cloned().collect::<Vec<_>>().join(", ");
    if items.len() > NAMED {
        out.push_str(&format!(", and {} more", items.len() - NAMED));
    }
    out
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// Decides, running what it needs through `exec`. `None` for no precheck.
pub fn decide(precheck: &Precheck, inputs: &Inputs<'_>, exec: Exec<'_>) -> Option<Decision> {
    let call = |dir: &Path, program: &str, args: &[&str], timeout: Duration| -> Option<Out> {
        let mut env = Vec::new();
        if let Some(since) = inputs.since {
            env.push(("AVA_SINCE_MS".to_owned(), since.to_string()));
            if let Some(time) = utc(since) {
                env.push(("AVA_SINCE".to_owned(), time.to_rfc3339()));
            }
        }
        exec(&Call {
            program: program.to_owned(),
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            dir: dir.to_owned(),
            timeout,
            env,
        })
    };
    let decision = match precheck {
        Precheck::None => return None,
        Precheck::Command { command } => {
            let dir = inputs.dir.map_or_else(crate::agents::home, Path::to_owned);
            if command.trim().is_empty() {
                return Some(Decision::unsure("no command given"));
            }
            match call(&dir, "/bin/sh", &["-c", command], TIMEOUT) {
                None => Decision::unsure("the command did not start"),
                Some(out) => match out.code {
                    Some(0) => Decision::Work(last_line(&out.stdout).unwrap_or("Your check found work.").to_owned()),
                    Some(1) => Decision::Skip(
                        last_line(&out.stdout)
                            .unwrap_or("your check found nothing to do")
                            .to_owned(),
                    ),
                    _ => Decision::unsure(format!("the command: {}", out.why())),
                },
            }
        }
        _ => {
            let Some(dir) = inputs.dir else {
                return Some(Decision::unsure("no project folder"));
            };
            match precheck {
                Precheck::OutdatedDeps => outdated(dir, &call),
                _ => match inputs.since {
                    None => Decision::Work("First run: nothing to compare with yet.".into()),
                    Some(since) => since_last(precheck, dir, since, inputs.board_changes, &call),
                },
            }
        }
    };
    Some(decision)
}

type Caller<'a> = dyn Fn(&Path, &str, &[&str], Duration) -> Option<Out> + 'a;

/// The prechecks that compare with the last run.
fn since_last(precheck: &Precheck, dir: &Path, since: u64, board_changes: usize, call: &Caller<'_>) -> Decision {
    let at = when(since);
    match precheck {
        Precheck::NewIssues => {
            let day = utc(since).map(|t| t.format("%Y-%m-%d").to_string()).unwrap_or_default();
            let search = format!("created:>={day}");
            let args = [
                "issue",
                "list",
                "--state",
                "open",
                "--search",
                &search,
                "--json",
                "number,title,createdAt",
                "--limit",
                "100",
            ];
            match call(dir, "gh", &args, TIMEOUT) {
                None => Decision::unsure("gh is not installed"),
                Some(out) if !out.ok() => Decision::unsure(format!("gh: {}", out.why())),
                Some(out) => match new_issues(&out.stdout, since) {
                    None => Decision::unsure("gh's answer did not read"),
                    Some(issues) if issues.is_empty() => Decision::Skip(format!("no new issue since {at}")),
                    Some(issues) => Decision::Work(format!(
                        "{}: {}",
                        plural(issues.len(), "new issue", "new issues"),
                        named(&issues)
                    )),
                },
            }
        }
        Precheck::CiFailures => {
            let args = [
                "run",
                "list",
                "--status",
                "failure",
                "--limit",
                "30",
                "--json",
                "databaseId,createdAt,workflowName,headBranch",
            ];
            match call(dir, "gh", &args, TIMEOUT) {
                None => Decision::unsure("gh is not installed"),
                Some(out) if !out.ok() => Decision::unsure(format!("gh: {}", out.why())),
                Some(out) => match ci_failures(&out.stdout, since) {
                    None => Decision::unsure("gh's answer did not read"),
                    Some(runs) if runs.is_empty() => Decision::Skip(format!("no CI failure since {at}")),
                    Some(runs) => Decision::Work(format!(
                        "{}: {}",
                        plural(runs.len(), "failed CI run", "failed CI runs"),
                        named(&runs)
                    )),
                },
            }
        }
        Precheck::NewCommits | Precheck::Activity => {
            let commits = commits_since(dir, since, call);
            let activity = matches!(precheck, Precheck::Activity);
            match commits {
                Ok(commits) if !commits.is_empty() => {
                    let mut found = format!(
                        "{}: {}",
                        plural(commits.len(), "new commit", "new commits"),
                        named(&commits)
                    );
                    if activity && board_changes > 0 {
                        found.push_str(&format!(
                            "; {} on the board",
                            plural(board_changes, "task changed", "tasks changed")
                        ));
                    }
                    Decision::Work(found)
                }
                _ if activity && board_changes > 0 => Decision::Work(format!(
                    "{} on the board since {at}",
                    plural(board_changes, "task changed", "tasks changed")
                )),
                Ok(_) if activity => Decision::Skip(format!("no commit and no board change since {at}")),
                Ok(_) => Decision::Skip(format!("no new commit since {at}")),
                Err(why) => Decision::unsure(why),
            }
        }
        _ => Decision::unsure("an unknown check"),
    }
}

/// The issues created after `since`, as `#41 Title`; `None` when the JSON does not read.
pub(crate) fn new_issues(json: &str, since: u64) -> Option<Vec<String>> {
    let list: Vec<Value> = serde_json::from_str(json.trim()).ok()?;
    Some(
        list.iter()
            .filter(|i| after(i.get("createdAt").and_then(Value::as_str), since))
            .map(|i| {
                let number = i.get("number").and_then(Value::as_u64).unwrap_or_default();
                let title = i.get("title").and_then(Value::as_str).unwrap_or_default();
                format!("#{number} {title}")
            })
            .collect(),
    )
}

/// The failed CI runs created after `since`, as `CI on main`.
pub(crate) fn ci_failures(json: &str, since: u64) -> Option<Vec<String>> {
    let list: Vec<Value> = serde_json::from_str(json.trim()).ok()?;
    Some(
        list.iter()
            .filter(|r| after(r.get("createdAt").and_then(Value::as_str), since))
            .map(|r| {
                let workflow = r.get("workflowName").and_then(Value::as_str).unwrap_or("A workflow");
                match r.get("headBranch").and_then(Value::as_str) {
                    Some(branch) if !branch.is_empty() => format!("{workflow} on {branch}"),
                    _ => workflow.to_owned(),
                }
            })
            .collect(),
    )
}

/// The commits on any branch after `since` (fetched first), as `abc1234 Subject`.
fn commits_since(dir: &Path, since: u64, call: &Caller<'_>) -> Result<Vec<String>, String> {
    // A fetch that fails (offline, no remote) still lets the local branches tell.
    let _ = call(dir, "git", &["fetch", "--quiet", "--all", "--prune"], FETCH_TIMEOUT);
    let since = utc(since).ok_or("a bad time")?.to_rfc3339();
    let since = format!("--since={since}");
    let args = ["log", "--branches", "--remotes", &since, "--format=%h %s", "-n", "50"];
    match call(dir, "git", &args, TIMEOUT) {
        None => Err("git did not run".into()),
        Some(out) if !out.ok() => Err(format!("git: {}", out.why())),
        Some(out) => Ok(out
            .stdout
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(str::to_owned)
            .collect()),
    }
}

/// A package manager AVA can ask what is outdated: its lockfile, and its command.
struct Manager {
    name: &'static str,
    lockfile: &'static str,
    program: &'static str,
    args: &'static [&'static str],
    read: fn(&Out) -> Option<Vec<String>>,
}

const MANAGERS: &[Manager] = &[
    Manager {
        name: "pnpm",
        lockfile: "pnpm-lock.yaml",
        program: "pnpm",
        args: &["outdated", "-r", "--format", "json"],
        read: read_js_outdated,
    },
    Manager {
        name: "npm",
        lockfile: "package-lock.json",
        program: "npm",
        args: &["outdated", "--json"],
        read: read_js_outdated,
    },
    Manager {
        name: "Cargo",
        lockfile: "Cargo.lock",
        program: "cargo",
        args: &["update", "--dry-run"],
        read: read_arrow_lines,
    },
    Manager {
        name: "uv",
        lockfile: "uv.lock",
        program: "uv",
        args: &["lock", "--upgrade", "--dry-run"],
        read: read_arrow_lines,
    },
];

/// `pnpm outdated --format json` and `npm outdated --json`: an object keyed by package (an array in some pnpm
/// versions). They exit 1 when something is outdated.
pub(crate) fn read_js_outdated(out: &Out) -> Option<Vec<String>> {
    if !matches!(out.code, Some(0 | 1)) {
        return None;
    }
    let text = out.stdout.trim();
    if text.is_empty() {
        return (out.code == Some(0)).then(Vec::new);
    }
    match serde_json::from_str::<Value>(text).ok()? {
        Value::Object(map) => Some(map.keys().cloned().collect()),
        Value::Array(list) => Some(
            list.iter()
                .filter_map(|p| {
                    p.get("packageName")
                        .or_else(|| p.get("name"))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                })
                .collect(),
        ),
        _ => None,
    }
}

/// `cargo update --dry-run` and `uv lock --upgrade --dry-run`: a line `Updating serde v1.0.1 -> v1.0.2` per update,
/// on stderr.
pub(crate) fn read_arrow_lines(out: &Out) -> Option<Vec<String>> {
    if !out.ok() {
        return None;
    }
    Some(
        out.stderr
            .lines()
            .chain(out.stdout.lines())
            .map(str::trim)
            .filter(|l| l.contains(" -> "))
            .filter_map(|l| {
                let mut words = l.split_whitespace();
                let verb = words.next()?;
                ["Updat", "Upgrad", "Downgrad"]
                    .iter()
                    .any(|v| verb.starts_with(v))
                    .then(|| words.next().map(str::to_owned))
                    .flatten()
            })
            .collect(),
    )
}

fn outdated(dir: &Path, call: &Caller<'_>) -> Decision {
    let present: Vec<&Manager> = MANAGERS.iter().filter(|m| dir.join(m.lockfile).is_file()).collect();
    if present.is_empty() {
        return Decision::unsure("no lockfile of pnpm, npm, Cargo or uv");
    }
    let mut found = Vec::new();
    let mut unread = Vec::new();
    let mut clear = Vec::new();
    for manager in present {
        let packages = call(dir, manager.program, manager.args, TIMEOUT).and_then(|out| (manager.read)(&out));
        match packages {
            None => unread.push(manager.name),
            Some(list) if list.is_empty() => clear.push(manager.name),
            Some(list) => found.push(format!(
                "{} {}: {}",
                manager.name,
                plural(list.len(), "update", "updates"),
                named(&list)
            )),
        }
    }
    if !found.is_empty() {
        return Decision::Work(found.join("; "));
    }
    if !unread.is_empty() {
        return Decision::unsure(format!("{} did not answer", unread.join(", ")));
    }
    Decision::Skip(format!("dependencies up to date ({})", clear.join(", ")))
}

/// Runs a call for real: the program on the login shell's PATH, killed with its children at its timeout.
pub fn exec(call: &Call) -> Option<Out> {
    let program = if call.program.starts_with('/') {
        PathBuf::from(&call.program)
    } else if call.program == "gh" {
        crate::github::gh_path()?
    } else {
        crate::agents::find_program(&call.program)?
    };
    let mut command = Command::new(program);
    command
        .args(&call.args)
        .current_dir(&call.dir)
        .env("PATH", crate::agents::program_path())
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .envs(call.env.iter().map(|(k, v)| (k, v)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().ok()?;
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let stdout = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let deadline = Instant::now() + call.timeout;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status.code().unwrap_or(-1)),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                #[cfg(unix)]
                if let Ok(pid) = i32::try_from(child.id()) {
                    // SAFETY: signals the process group this call leads (made with `process_group(0)`).
                    unsafe { libc::kill(-pid, libc::SIGKILL) };
                }
                #[cfg(windows)]
                crate::wsl::kill_tree(child.id());
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    Some(Out {
        code,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const SINCE: u64 = 1_765_530_000_000; // 2025-12-12T09:00:00Z

    fn out(code: i32, stdout: &str, stderr: &str) -> Out {
        Out {
            code: Some(code),
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }

    /// A folder of its own, removed when dropped.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("ava-precheck-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("a temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn inputs(dir: &Path, since: Option<u64>) -> Inputs<'_> {
        Inputs {
            dir: Some(dir),
            since,
            board_changes: 0,
        }
    }

    #[test]
    fn no_precheck_decides_nothing() {
        let never = |_: &Call| -> Option<Out> { panic!("nothing runs") };
        assert_eq!(decide(&Precheck::None, &inputs(Path::new("/"), None), &never), None);
    }

    #[test]
    fn new_issues_since_the_last_run() {
        let calls = RefCell::new(Vec::new());
        let answer = |call: &Call| {
            calls.borrow_mut().push(call.args.join(" "));
            Some(out(
                0,
                r#"[{"number":41,"title":"Checkout fails on Safari","createdAt":"2025-12-12T10:00:00Z"},
                    {"number":40,"title":"Old","createdAt":"2025-12-12T08:00:00Z"}]"#,
                "",
            ))
        };
        let decision = decide(&Precheck::NewIssues, &inputs(Path::new("/"), Some(SINCE)), &answer);
        assert_eq!(
            decision,
            Some(Decision::Work("1 new issue: #41 Checkout fails on Safari".into()))
        );
        assert!(
            calls.borrow()[0].contains("created:>=2025-12-12"),
            "{:?}",
            calls.borrow()
        );
        let none = |_: &Call| Some(out(0, "[]", ""));
        assert!(matches!(
            decide(&Precheck::NewIssues, &inputs(Path::new("/"), Some(SINCE)), &none),
            Some(Decision::Skip(reason)) if reason.starts_with("no new issue since")
        ));
        // The first run has nothing to compare with; gh failing lets it run.
        assert!(matches!(
            decide(&Precheck::NewIssues, &inputs(Path::new("/"), None), &none),
            Some(Decision::Work(_))
        ));
        let signed_out = |_: &Call| Some(out(4, "", "gh auth login required\n"));
        assert_eq!(
            decide(&Precheck::NewIssues, &inputs(Path::new("/"), Some(SINCE)), &signed_out),
            Some(Decision::Work(
                "Could not check (gh: gh auth login required), so it runs.".into()
            ))
        );
        let missing = |_: &Call| None;
        assert!(matches!(
            decide(&Precheck::NewIssues, &inputs(Path::new("/"), Some(SINCE)), &missing),
            Some(Decision::Work(w)) if w.starts_with("Could not check")
        ));
    }

    #[test]
    fn outdated_dependencies_from_each_lockfile() {
        let dir = Scratch::new();
        let none = |_: &Call| -> Option<Out> { panic!("no manager to ask") };
        assert!(matches!(
            decide(&Precheck::OutdatedDeps, &inputs(dir.path(), None), &none),
            Some(Decision::Work(w)) if w.contains("no lockfile")
        ));
        std::fs::write(dir.path().join("pnpm-lock.yaml"), "").expect("lockfile");
        std::fs::write(dir.path().join("Cargo.lock"), "").expect("lockfile");
        let up_to_date = |call: &Call| match call.program.as_str() {
            "pnpm" => Some(out(0, "{}", "")),
            "cargo" => Some(out(
                0,
                "",
                "    Updating crates.io index\n     Locking 0 packages to latest compatible versions\n",
            )),
            other => panic!("unexpected {other}"),
        };
        assert_eq!(
            decide(&Precheck::OutdatedDeps, &inputs(dir.path(), None), &up_to_date),
            Some(Decision::Skip("dependencies up to date (pnpm, Cargo)".into()))
        );
        let outdated = |call: &Call| match call.program.as_str() {
            "pnpm" => Some(out(
                1,
                r#"{"vite":{"current":"7.1.0","latest":"7.1.4"},"react":{"current":"19.1.0","latest":"19.2.0"}}"#,
                "",
            )),
            _ => Some(out(
                0,
                "",
                "    Updating crates.io index\n     Locking 1 package\n    Updating serde v1.0.218 -> v1.0.219\n",
            )),
        };
        assert_eq!(
            decide(&Precheck::OutdatedDeps, &inputs(dir.path(), None), &outdated),
            Some(Decision::Work(
                "pnpm 2 updates: vite, react; Cargo 1 update: serde".into()
            ))
        );
        // A registry that does not answer: it runs rather than skip work.
        let offline = |call: &Call| match call.program.as_str() {
            "pnpm" => Some(out(0, "{}", "")),
            _ => Some(out(101, "", "error: failed to fetch crates.io index")),
        };
        assert!(matches!(
            decide(&Precheck::OutdatedDeps, &inputs(dir.path(), None), &offline),
            Some(Decision::Work(w)) if w.contains("Cargo did not answer")
        ));
    }

    #[test]
    fn ci_failures_and_commits_since_the_last_run() {
        let failures = |_: &Call| {
            Some(out(
                0,
                r#"[{"createdAt":"2025-12-13T02:00:00Z","workflowName":"CI","headBranch":"main"},
                    {"createdAt":"2025-12-01T02:00:00Z","workflowName":"CI","headBranch":"old"}]"#,
                "",
            ))
        };
        assert_eq!(
            decide(&Precheck::CiFailures, &inputs(Path::new("/"), Some(SINCE)), &failures),
            Some(Decision::Work("1 failed CI run: CI on main".into()))
        );
        let quiet = |_: &Call| Some(out(0, "", ""));
        assert!(matches!(
            decide(&Precheck::NewCommits, &inputs(Path::new("/"), Some(SINCE)), &quiet),
            Some(Decision::Skip(r)) if r.starts_with("no new commit since")
        ));
        // Activity: the board moving is enough.
        let moved = Inputs {
            board_changes: 2,
            ..inputs(Path::new("/"), Some(SINCE))
        };
        assert!(matches!(
            decide(&Precheck::Activity, &moved, &quiet),
            Some(Decision::Work(w)) if w.starts_with("2 tasks changed on the board")
        ));
        let busy = |call: &Call| {
            Some(out(
                0,
                if call.args[0] == "log" {
                    "abc1234 Fix the cart\n"
                } else {
                    ""
                },
                "",
            ))
        };
        assert_eq!(
            decide(&Precheck::NewCommits, &inputs(Path::new("/"), Some(SINCE)), &busy),
            Some(Decision::Work("1 new commit: abc1234 Fix the cart".into()))
        );
    }

    #[test]
    fn a_command_of_the_users_decides_by_its_exit_code() {
        let dir = Scratch::new();
        let command = |c: &str| Precheck::Command { command: c.into() };
        let run = |c: &str| decide(&command(c), &inputs(dir.path(), Some(SINCE)), &exec);
        assert_eq!(
            run("echo 'two new rows'; exit 0"),
            Some(Decision::Work("two new rows".into()))
        );
        assert_eq!(
            run("echo 'queue empty'; exit 1"),
            Some(Decision::Skip("queue empty".into()))
        );
        assert_eq!(
            run("exit 1"),
            Some(Decision::Skip("your check found nothing to do".into()))
        );
        assert!(matches!(run("echo boom >&2; exit 3"), Some(Decision::Work(w)) if w.contains("boom")));
        // It is told when the last run was.
        assert_eq!(
            run("test \"$AVA_SINCE_MS\" = 1765530000000 && echo told"),
            Some(Decision::Work("told".into()))
        );
    }

    #[test]
    fn reads_package_managers() {
        assert_eq!(read_js_outdated(&out(0, "", "")), Some(vec![]));
        assert_eq!(read_js_outdated(&out(1, "not json", "")), None);
        assert_eq!(read_js_outdated(&out(2, "{}", "")), None);
        assert_eq!(
            read_js_outdated(&out(1, r#"[{"packageName":"vite"}]"#, "")),
            Some(vec!["vite".into()])
        );
        assert_eq!(
            read_arrow_lines(&out(0, "", "Updated anyio v4.6.0 -> v4.7.0\n")),
            Some(vec!["anyio".into()])
        );
        let json = serde_json::to_value(Precheck::Command { command: "true".into() }).expect("json");
        assert_eq!(json, serde_json::json!({"kind": "command", "command": "true"}));
        let back: Precheck = serde_json::from_value(serde_json::json!({"kind": "outdatedDeps"})).expect("a precheck");
        assert_eq!(back, Precheck::OutdatedDeps);
    }
}
