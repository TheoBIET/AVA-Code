//! A configuration's `preLaunchTask`: a script of the Run view (`scripts.rs`) run before the program. One that ends
//! is waited for; one that runs on (`isBackground` in tasks.json: a watcher, a server) only until it says it is ready,
//! by its problem matcher's `endsPattern`, and it stops with the session it was started for.

use crate::wsl::Command;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::Value;

use crate::agents::program_path;
use crate::dap_config::task_script;
use crate::scripts::Script;

/// Where a task's lines go: the Debug console (text, category).
pub(crate) type Say = std::sync::Arc<dyn Fn(&str, &str) + Send + Sync>;

type Result<T> = std::result::Result<T, String>;

/// A task and, when it runs on, what it writes once ready (None: nothing says it).
#[derive(Debug)]
pub(crate) struct Task<'a> {
    pub script: &'a Script,
    pub background: Option<Option<Regex>>,
}

/// What VS Code's own watchers print at the end of a build: their matchers are named, not written in tasks.json.
fn known_end(matcher: &str) -> Option<&'static str> {
    match matcher {
        "$tsc-watch" => Some(r"(?:Compilation complete\.|Found \d+ errors?\.) Watching for file changes\."),
        "$esbuild-watch" => Some(r"\[watch\] build finished"),
        "$ts-webpack-watch" | "$ts-checker-webpack-watch" => Some(r"(?i)compiled .*(?:successfully|in \d+|with \d+)"),
        _ => None,
    }
}

/// The pattern of the first matcher that says when the task is ready.
fn ends_pattern(matcher: &Value) -> Option<Regex> {
    if let Value::Array(all) = matcher {
        return all.iter().find_map(ends_pattern);
    }
    let pattern = match matcher {
        Value::String(name) => known_end(name)?,
        _ => {
            let ends = &matcher["background"]["endsPattern"];
            match ends.as_str().or_else(|| ends["regexp"].as_str()) {
                Some(pattern) => pattern,
                None => known_end(matcher["base"].as_str()?)?,
            }
        }
    };
    Regex::new(pattern).ok()
}

/// The task a `preLaunchTask` names, as tasks.json describes it and the Run view runs it.
pub(crate) fn find<'a>(label: &str, tasks_json: Option<&str>, scripts: &'a [Script]) -> Option<Task<'a>> {
    let file: Value = tasks_json
        .and_then(|text| serde_json::from_str(&crate::user_settings::strip_jsonc(text)).ok())
        .unwrap_or_default();
    let npm =
        |task: &Value| (task["type"] == "npm").then(|| format!("npm: {}", task["script"].as_str().unwrap_or_default()));
    let entry = file["tasks"].as_array().into_iter().flatten().find(|task| {
        task["label"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| npm(task))
            .as_deref()
            == Some(label)
            || task["command"].as_str() == Some(label)
    });
    // An npm task under a name of its own is a script of package.json.
    let script = entry
        .and_then(npm)
        .and_then(|name| task_script(&name, scripts))
        .or_else(|| task_script(label, scripts))?;
    let background = entry
        .filter(|task| task["isBackground"] == true)
        .map(|task| ends_pattern(&task["problemMatcher"]));
    Some(Task { script, background })
}

/// How long a task whose matcher says nothing is quiet before the program starts.
const QUIET: Duration = Duration::from_millis(1500);

/// Starts a task that runs on, its output to `say`; back once it is ready, with the process to stop later.
pub(crate) fn start_background(task: &Task, label: &str, root: &Path, say: Say) -> Result<Child> {
    let ready = task.background.as_ref().and_then(Option::as_ref);
    if ready.is_none() {
        say(
            &format!("“{label}” does not say when it is ready: AVA starts the program once it is quiet.\n"),
            "console",
        );
    }
    let mut command = shell(&task.script.command, &root.join(&task.script.dir), root);
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let mut child = command.spawn().map_err(|e| format!("Could not run “{label}”: {e}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    let pipes = [
        child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
        child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>),
    ];
    for mut pipe in pipes.into_iter().flatten() {
        let (tx, say) = (tx.clone(), say.clone());
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buffer[..n]).into_owned();
                say(&text, "console");
                // Nobody waits any more once it is ready.
                let _ = tx.send(text);
            }
        });
    }
    drop(tx);
    let deadline = Instant::now() + Duration::from_secs(120);
    let mut seen = String::new();
    loop {
        let wait = if ready.is_some() {
            Duration::from_millis(250)
        } else {
            QUIET
        };
        match rx.recv_timeout(wait) {
            Ok(text) => {
                seen.push_str(&plain(&text));
                if ready.is_some_and(|r| r.is_match(&seen)) {
                    return Ok(child);
                }
            }
            Err(RecvTimeoutError::Timeout) if ready.is_none() => return Ok(child),
            Err(RecvTimeoutError::Timeout) => {}
            // It closed its output: it ended, well or not.
            Err(RecvTimeoutError::Disconnected) => {
                let status = child.wait().map_err(|e| e.to_string())?;
                return match status.success() {
                    true => Ok(child),
                    false => Err(format!("The preLaunchTask “{label}” failed ({status}).")),
                };
            }
        }
        if Instant::now() > deadline {
            crate::dap::kill_tree(&mut child);
            return Err(format!("The preLaunchTask “{label}” was not ready after two minutes."));
        }
    }
}

/// A task's command in a shell, `${workspaceFolder}` filled by it.
pub(crate) fn shell(line: &str, dir: &Path, root: &Path) -> Command {
    let mut command = Command::new("sh");
    command
        .arg("-c")
        .arg(line)
        .current_dir(dir)
        .env("PATH", program_path())
        .env("workspaceFolder", root)
        .stdin(Stdio::null());
    command
}

/// Text without its terminal colours, for the patterns.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        if chars.next() == Some('[') {
            for c in chars.by_ref() {
                if c.is_ascii_alphabetic() {
                    break;
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn script(source: &str, name: &str, command: &str) -> Script {
        Script {
            source: source.into(),
            name: name.into(),
            command: command.into(),
            dir: String::new(),
            detail: String::new(),
        }
    }

    const TASKS: &str = r#"{ "tasks": [
        // A watcher, as the TypeScript template writes it.
        { "type": "npm", "script": "watch", "isBackground": true, "problemMatcher": "$tsc-watch" },
        { "type": "npm", "script": "build", "label": "compile" },
        { "label": "serve", "command": "serve.sh", "isBackground": true,
          "problemMatcher": [{ "pattern": { "regexp": "." }, "background": { "beginsPattern": "a", "endsPattern": { "regexp": "listening on \\d+" } } }] },
        { "label": "odd", "command": "odd.sh", "isBackground": true, "problemMatcher": [] },
    ] }"#;

    #[test]
    fn reads_background_tasks() {
        let scripts = [
            script("package.json", "watch", "pnpm watch"),
            script("package.json", "build", "pnpm build"),
            script("tasks.json", "serve", "serve.sh"),
            script("tasks.json", "odd", "odd.sh"),
        ];
        let find = |label: &str| find(label, Some(TASKS), &scripts).unwrap();
        let watch = find("npm: watch");
        assert_eq!(watch.script.command, "pnpm watch");
        let ends = watch.background.unwrap().unwrap();
        assert!(ends.is_match("[10:02:11 PM] Found 0 errors. Watching for file changes."));
        assert!(!ends.is_match("Starting compilation in watch mode..."));
        let compile = find("compile");
        assert_eq!(compile.script.command, "pnpm build");
        assert!(compile.background.is_none());
        assert!(find("serve").background.unwrap().unwrap().is_match("listening on 8080"));
        assert!(find("odd").background.unwrap().is_none());
        // Not in tasks.json: package.json's script all the same.
        assert!(super::find("npm: build", None, &scripts).unwrap().background.is_none());
        assert!(super::find("gulp: watch", Some(TASKS), &scripts).is_none());
    }

    #[test]
    fn waits_until_a_task_is_ready() {
        let said = Arc::new(Mutex::new(String::new()));
        let say: Say = {
            let said = said.clone();
            Arc::new(move |text, _| said.lock().unwrap().push_str(text))
        };
        let dir = std::env::temp_dir();
        let run = |command: &str, ends: Option<&str>| {
            let script = script("tasks.json", "t", command);
            let task = Task {
                script: &script,
                background: Some(ends.map(|e| Regex::new(e).unwrap())),
            };
            start_background(&task, "t", &dir, say.clone())
        };
        // Colours between the words, as tsc writes them.
        let mut child = run(
            "sleep 0.3; printf 'Found \\033[33m0\\033[0m errors'; sleep 30",
            Some("Found 0 errors"),
        )
        .unwrap();
        assert!(child.try_wait().unwrap().is_none(), "it runs on");
        crate::dap::kill_tree(&mut child);
        assert!(said.lock().unwrap().contains("Found"));
        let failed = run("echo no; exit 3", Some("ready")).unwrap_err();
        assert!(failed.contains("failed"), "{failed}");
        let mut quiet = run("echo up; sleep 30", None).unwrap();
        assert!(quiet.try_wait().unwrap().is_none());
        crate::dap::kill_tree(&mut quiet);
    }
}
