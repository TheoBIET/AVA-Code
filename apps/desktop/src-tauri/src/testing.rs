//! The Testing view: the project's tests for Vitest, Jest, pytest and cargo test, found with the runners' own list
//! modes (`vitest list`, `jest --listTests`, `pytest --collect-only`, `cargo metadata` and the crates' sources, since
//! `cargo test -- --list` builds everything first), cached per folder; then run, the output streamed to the view.
//! The runners' reports are read by the UI (`lib/testResults.ts`).

use crate::wsl::Command;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use tauri::ipc::Channel;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// A file, a suite (a `describe`, a test class, a Rust module) or a test.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TestNode {
    id: String,
    label: String,
    /// `file`, `suite` or `test`.
    kind: String,
    /// From the project's folder.
    file: String,
    /// From 1.
    line: Option<u32>,
    /// What the runner selects it by: titles joined by spaces (Vitest, Jest), the node id (pytest), the module path
    /// (cargo).
    name: String,
    /// Cargo: the package and target it is built in, `ava|lib`, `ava|test:sync`.
    group: Option<String>,
    children: Vec<TestNode>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TestRunner {
    /// `vitest:apps/web`, `cargo:`.
    id: String,
    /// `vitest`, `jest`, `pytest` or `cargo`.
    kind: String,
    /// Its folder, from the project's folder; empty for the folder itself.
    dir: String,
    items: Vec<TestNode>,
    /// Why its tests could not be listed: they were found in the sources instead, or not at all.
    error: Option<String>,
}

/// Folders never searched.
const SKIP: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".next",
    ".turbo",
    "vendor",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    "coverage",
];

/// Each folder's runners, found once and kept until the view asks again.
static CACHE: LazyLock<Mutex<HashMap<PathBuf, Vec<TestRunner>>>> = LazyLock::new(Mutex::default);

/// The runs going on, by folder and runner: their process group, to stop them.
static RUNNING: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Mutex::default);

#[tauri::command]
pub async fn test_discover(store: State<'_, Store>, project_id: String, refresh: bool) -> Result<Vec<TestRunner>> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || {
        if !refresh && let Some(found) = lock(&CACHE).get(&root) {
            return Ok(found.clone());
        }
        let found: Vec<TestRunner> = runners(&root)
            .into_iter()
            .map(|(kind, dir)| discover(&root, kind, &dir))
            .collect();
        lock(&CACHE).insert(root, found.clone());
        Ok(found)
    })
    .await
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// What to run: everything (no target), a file, or tests by name (`exact`, or what starts with it: a suite).
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TestTarget {
    pub(crate) file: Option<String>,
    pub(crate) name: Option<String>,
    #[serde(default)]
    pub(crate) exact: bool,
    pub(crate) group: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRunOutput {
    /// The exit code; none when stopped.
    code: Option<i32>,
    /// Everything the runner printed, stdout and stderr.
    output: String,
    /// The JSON report (Vitest, Jest).
    report: Option<String>,
    stopped: bool,
}

#[tauri::command]
pub async fn test_run(
    store: State<'_, Store>,
    project_id: String,
    runner_id: String,
    targets: Vec<TestTarget>,
    on_output: Channel<String>,
) -> Result<TestRunOutput> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || {
        let (kind, dir) = runner_of(&root, &runner_id).ok_or("This test runner is gone: refresh the tests.")?;
        let folder = root.join(&dir);
        let report = std::env::temp_dir().join(format!("ava-tests-{}.json", uuid::Uuid::new_v4()));
        let (program, args) = run_command(&root, kind, &dir, &targets, &report)?;
        let key = format!("{}\u{0}{runner_id}", root.display());
        let result = spawn_streamed(&program, &args, &folder, &key, &on_output);
        let report_text = fs::read_to_string(&report).ok();
        let _ = fs::remove_file(&report);
        let (code, output, stopped) = result?;
        Ok(TestRunOutput {
            code,
            output,
            report: report_text,
            stopped,
        })
    })
    .await
}

#[tauri::command]
pub async fn test_stop(store: State<'_, Store>, project_id: String, runner_id: String) -> Result<()> {
    let root = crate::files::root(&store, &project_id)?;
    let key = format!("{}\u{0}{runner_id}", root.display());
    if let Some(pid) = lock(&RUNNING).get(&key).copied() {
        stop_group(pid);
    }
    Ok(())
}

#[cfg(unix)]
fn stop_group(pid: u32) {
    let Ok(pid) = i32::try_from(pid) else { return };
    // The whole group: npx, node and its workers, or cargo and the test binaries.
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
}

#[cfg(windows)]
fn stop_group(pid: u32) {
    crate::wsl::kill_tree(pid);
}

/// The runner's kind and folder, from its id, as discovery found it (or found again).
pub(crate) fn runner_of(root: &Path, id: &str) -> Option<(&'static str, String)> {
    let known = lock(&CACHE).get(root).and_then(|list| {
        list.iter()
            .find(|r| r.id == id)
            .map(|r| (kind_of(&r.kind), r.dir.clone()))
    });
    known
        .and_then(|(kind, dir)| kind.map(|k| (k, dir)))
        .or_else(|| runners(root).into_iter().find(|(kind, dir)| runner_id(kind, dir) == id))
}

fn kind_of(kind: &str) -> Option<&'static str> {
    ["vitest", "jest", "pytest", "cargo"].into_iter().find(|k| *k == kind)
}

fn runner_id(kind: &str, dir: &str) -> String {
    format!("{kind}:{dir}")
}

/// Runs a command in its own process group, sending what it prints as it comes; waits for it.
fn spawn_streamed(
    program: &Path,
    args: &[String],
    cwd: &Path,
    key: &str,
    on_output: &Channel<String>,
) -> Result<(Option<i32>, String, bool)> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .env("PATH", crate::agents::program_path())
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("CARGO_TERM_COLOR", "never")
        .env("CI", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Couldn't start {}: {e}", program.display()))?;
    lock(&RUNNING).insert(key.to_owned(), child.id());
    let output = Arc::new(Mutex::new(String::new()));
    let readers: Vec<_> = [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
    ]
    .into_iter()
    .flatten()
    .map(|mut pipe| {
        let output = Arc::clone(&output);
        let channel = on_output.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut buffer) {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buffer[..n]).into_owned();
                lock(&output).push_str(&text);
                let _ = channel.send(text);
            }
        })
    })
    .collect();
    let status = child.wait().map_err(|e| e.to_string());
    for reader in readers {
        let _ = reader.join();
    }
    lock(&RUNNING).remove(key);
    let status = status?;
    let text = lock(&output).clone();
    #[cfg(unix)]
    let stopped = {
        use std::os::unix::process::ExitStatusExt;
        status.signal().is_some()
    };
    #[cfg(not(unix))]
    let stopped = false;
    Ok((status.code(), text, stopped))
}

/// The program and arguments that run `targets` (all of them when empty) with a runner.
fn run_command(
    root: &Path,
    kind: &str,
    dir: &str,
    targets: &[TestTarget],
    report: &Path,
) -> Result<(PathBuf, Vec<String>)> {
    let folder = root.join(dir);
    let relative = |file: &str| -> String {
        let path = root.join(file);
        path.strip_prefix(&folder)
            .map_or_else(|_| file.to_owned(), |p| p.to_string_lossy().into_owned())
    };
    let files: Vec<String> = targets
        .iter()
        .filter(|t| t.name.is_none())
        .filter_map(|t| t.file.as_deref().map(relative))
        .collect();
    let named: Vec<&TestTarget> = targets.iter().filter(|t| t.name.is_some()).collect();
    match kind {
        "vitest" | "jest" => {
            let bin = node_bin(root, &folder, kind).ok_or(format!(
                "{} is not installed here: run your package manager's install first.",
                if kind == "vitest" { "Vitest" } else { "Jest" }
            ))?;
            let mut args: Vec<String> = if kind == "vitest" {
                vec![
                    "run".into(),
                    "--reporter=default".into(),
                    "--reporter=json".into(),
                    format!("--outputFile.json={}", report.display()),
                ]
            } else {
                vec![
                    "--json".into(),
                    "--testLocationInResults".into(),
                    format!("--outputFile={}", report.display()),
                ]
            };
            // A test's file narrows the run; its name picks it inside.
            let mut wanted: Vec<String> = files;
            for target in &named {
                if let Some(file) = &target.file {
                    let file = relative(file);
                    if !wanted.contains(&file) {
                        wanted.push(file);
                    }
                }
            }
            args.extend(wanted);
            if !named.is_empty() {
                let pattern = named
                    .iter()
                    .filter_map(|t| t.name.as_deref().map(|n| name_pattern(n, t.exact)))
                    .collect::<Vec<_>>()
                    .join("|");
                args.push("-t".into());
                args.push(pattern);
            }
            Ok((bin, args))
        }
        "pytest" => {
            let python = python_of(root, &folder);
            let mut args = vec!["-m".into(), "pytest".into(), "-rA".into(), "--color=no".into()];
            args.extend(files);
            args.extend(named.iter().filter_map(|t| t.name.clone()));
            Ok((python, args))
        }
        "cargo" => {
            let cargo = crate::agents::find_program("cargo").ok_or("cargo is not installed.")?;
            let mut args = vec!["test".into(), "--color".into(), "never".into()];
            let groups: Vec<&str> = targets.iter().filter_map(|t| t.group.as_deref()).collect();
            let one_group = groups
                .first()
                .filter(|g| groups.iter().all(|o| o == *g) && groups.len() == targets.len());
            match one_group.and_then(|g| g.split_once('|')) {
                Some((package, target)) => {
                    args.extend(["-p".into(), package.to_owned()]);
                    match target.split_once(':') {
                        Some((kind, name)) => args.extend([format!("--{kind}"), name.to_owned()]),
                        None => args.push(format!("--{target}")),
                    }
                }
                None => args.push("--workspace".into()),
            }
            args.push("--no-fail-fast".into());
            let filters: Vec<String> = targets
                .iter()
                .filter_map(|t| t.name.clone())
                .filter(|n| !n.is_empty())
                .collect();
            if !filters.is_empty() {
                args.push("--".into());
                args.extend(filters);
                if targets.iter().all(|t| t.exact) {
                    args.push("--exact".into());
                }
            }
            Ok((cargo, args))
        }
        _ => Err(format!("No runner {kind}.")),
    }
}

/// A test's full name as a `-t` pattern: exactly it, or it and what is inside (a suite).
pub(crate) fn name_pattern(name: &str, exact: bool) -> String {
    let mut escaped = String::with_capacity(name.len());
    for c in name.chars() {
        if "\\^$.|?*+()[]{}".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    if exact {
        format!("^{escaped}$")
    } else {
        format!("^{escaped}( |$)")
    }
}

/// The nearest `node_modules/.bin/<name>` from `dir` up to the project's folder.
pub(crate) fn node_bin(root: &Path, dir: &Path, name: &str) -> Option<PathBuf> {
    let mut at = dir;
    loop {
        let bin = at.join("node_modules/.bin").join(name);
        if bin.exists() {
            return Some(bin);
        }
        if at == root {
            return None;
        }
        at = at.parent()?;
    }
}

/// The project's virtual environment's Python, else the system's.
pub(crate) fn python_of(root: &Path, dir: &Path) -> PathBuf {
    [dir, root]
        .iter()
        .flat_map(|d| [d.join(".venv/bin/python"), d.join("venv/bin/python")])
        .find(|p| p.exists())
        .or_else(|| crate::agents::find_program("python3"))
        .unwrap_or_else(|| PathBuf::from("python3"))
}

/// The runners of a folder: a package.json with Vitest or Jest, a Cargo.toml (the outermost), a pytest set-up.
fn runners(root: &Path) -> Vec<(&'static str, String)> {
    let mut out = vec![];
    walk_runners(root, root, 0, false, false, &mut out);
    out.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(b.0)));
    out
}

fn walk_runners(
    root: &Path,
    dir: &Path,
    depth: usize,
    in_cargo: bool,
    in_pytest: bool,
    out: &mut Vec<(&'static str, String)>,
) {
    let rel = dir
        .strip_prefix(root)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    if let Ok(text) = fs::read_to_string(dir.join("package.json"))
        && let Ok(json) = serde_json::from_str::<Value>(&text)
    {
        let has = |name: &str| {
            ["dependencies", "devDependencies"]
                .iter()
                .any(|k| json[k].get(name).is_some())
        };
        let scripts = json["scripts"]
            .as_object()
            .map(|s| s.values().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        if has("vitest") || scripts.contains("vitest") {
            out.push(("vitest", rel.clone()));
        } else if has("jest") || scripts.split_whitespace().any(|w| w == "jest") {
            out.push(("jest", rel.clone()));
        }
    }
    let cargo_here = !in_cargo && dir.join("Cargo.toml").is_file();
    if cargo_here {
        out.push(("cargo", rel.clone()));
    }
    let pytest_here = !in_pytest && is_pytest(dir);
    if pytest_here {
        out.push(("pytest", rel));
    }
    if depth >= 3 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            !name.starts_with('.') && !SKIP.contains(&name.as_ref())
        })
        .map(|e| e.path())
        .collect();
    dirs.sort();
    for child in dirs {
        walk_runners(
            root,
            &child,
            depth + 1,
            in_cargo || cargo_here,
            in_pytest || pytest_here,
            out,
        );
    }
}

/// pytest's own files, or a pyproject or setup.cfg that configures it, or `tests/test_*.py`.
fn is_pytest(dir: &Path) -> bool {
    if dir.join("pytest.ini").is_file() || dir.join("conftest.py").is_file() {
        return true;
    }
    let mentions = |file: &str, what: &str| fs::read_to_string(dir.join(file)).is_ok_and(|t| t.contains(what));
    if mentions("pyproject.toml", "pytest") || mentions("setup.cfg", "tool:pytest") || mentions("tox.ini", "[pytest]") {
        return true;
    }
    fs::read_dir(dir.join("tests")).is_ok_and(|entries| {
        entries.flatten().any(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with("test_") && name.ends_with(".py")
        })
    })
}

/// A runner's tests: listed by the runner, placed in their files by reading them.
fn discover(root: &Path, kind: &'static str, dir: &str) -> TestRunner {
    let id = runner_id(kind, dir);
    let folder = root.join(dir);
    let (items, error) = match kind {
        "vitest" | "jest" => js_tests(root, &folder, kind, &id),
        "pytest" => pytest_tests(root, &folder, &id),
        _ => cargo_tests(root, &folder, &id),
    };
    TestRunner {
        id,
        kind: kind.into(),
        dir: dir.into(),
        items,
        error,
    }
}

fn relative_to(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned()
}

const LIST_TIMEOUT: Duration = Duration::from_secs(90);

/// A list command's standard output, or why it failed.
fn list_output(program: &Path, args: &[&str], cwd: &Path) -> std::result::Result<String, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .env("PATH", crate::agents::program_path())
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("CI", "1");
    let output = crate::agents::run(&mut command, LIST_TIMEOUT)
        .ok_or_else(|| format!("{} did not answer", program.display()))?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() || !text.trim().is_empty() {
        Ok(text)
    } else {
        Err(format!("{} failed", program.display()))
    }
}

/// The first JSON value in a command's output (runners may print a line before it).
fn json_in(text: &str) -> Option<Value> {
    let start = text.find(['[', '{'])?;
    serde_json::from_str(&text[start..]).ok().or_else(|| {
        let end = text.rfind([']', '}'])?;
        serde_json::from_str(&text[start..=end]).ok()
    })
}

const JS_TEST_EXTENSIONS: &[&str] = &["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];

fn js_tests(root: &Path, folder: &Path, kind: &str, id: &str) -> (Vec<TestNode>, Option<String>) {
    let listed = node_bin(root, folder, kind)
        .ok_or_else(|| format!("{kind} is not installed in node_modules"))
        .and_then(|bin| {
            let args: &[&str] = if kind == "vitest" {
                &["list", "--filesOnly", "--json"]
            } else {
                &["--listTests", "--json"]
            };
            let text = list_output(&bin, args, folder)?;
            let json = json_in(&text).ok_or("its list did not parse")?;
            Ok(json
                .as_array()
                .map(|list| {
                    list.iter()
                        .filter_map(|v| v.as_str().or_else(|| v["file"].as_str()))
                        .map(|f| {
                            let path = Path::new(f);
                            if path.is_absolute() {
                                path.to_path_buf()
                            } else {
                                folder.join(path)
                            }
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default())
        });
    let (mut files, error) = match listed {
        Ok(files) => (files, None),
        Err(e) => {
            let mut files = vec![];
            glob_js_tests(folder, 0, &mut files);
            (files, Some(format!("Found in the sources: {e}.")))
        }
    };
    files.sort();
    files.dedup();
    let items = files
        .iter()
        .map(|path| {
            let file = relative_to(root, path);
            let text = fs::read_to_string(path).unwrap_or_default();
            TestNode {
                id: format!("{id}::{file}"),
                label: path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                kind: "file".into(),
                line: None,
                name: String::new(),
                group: None,
                children: js_declarations(&text, id, &file),
                file,
            }
        })
        .collect();
    (items, error)
}

/// `*.test.ts`, `*.spec.js`, files under `__tests__`.
fn glob_js_tests(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if !name.starts_with('.') && !SKIP.contains(&name.as_str()) {
                glob_js_tests(&path, depth + 1, out);
            }
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !JS_TEST_EXTENSIONS.contains(&ext) {
            continue;
        }
        let in_tests = path.components().any(|c| c.as_os_str() == "__tests__");
        if in_tests || name.contains(".test.") || name.contains(".spec.") {
            out.push(path);
        }
    }
}

/// `describe`, `it` and `test` calls with a literal title, nested by indentation (formatted code).
fn js_declarations(text: &str, runner: &str, file: &str) -> Vec<TestNode> {
    // (indent, titles so far, node) for the open describes.
    let mut roots: Vec<TestNode> = vec![];
    let mut stack: Vec<(usize, Vec<String>, TestNode)> = vec![];
    let close = |stack: &mut Vec<(usize, Vec<String>, TestNode)>, roots: &mut Vec<TestNode>| {
        if let Some((_, _, node)) = stack.pop() {
            match stack.last_mut() {
                Some((_, _, parent)) => parent.children.push(node),
                None => roots.push(node),
            }
        }
    };
    for (index, line) in text.lines().enumerate() {
        let Some((indent, call, title)) = js_call(line) else {
            continue;
        };
        while stack.last().is_some_and(|(i, _, _)| *i >= indent) {
            close(&mut stack, &mut roots);
        }
        let mut titles = stack.last().map(|(_, t, _)| t.clone()).unwrap_or_default();
        titles.push(title.clone());
        let suite = call == "describe" || call == "suite";
        let node = TestNode {
            id: format!("{runner}::{file}::{}", titles.join(" › ")),
            label: title,
            kind: if suite { "suite" } else { "test" }.into(),
            file: file.into(),
            line: u32::try_from(index + 1).ok(),
            name: titles.join(" "),
            group: None,
            children: vec![],
        };
        if suite {
            stack.push((indent, titles, node));
        } else {
            match stack.last_mut() {
                Some((_, _, parent)) => parent.children.push(node),
                None => roots.push(node),
            }
        }
    }
    while !stack.is_empty() {
        close(&mut stack, &mut roots);
    }
    roots
}

/// A line that calls `describe`, `it`, `test` or `suite` (with `.only`, `.skip`, `.each(…)`…) on a literal title.
fn js_call(line: &str) -> Option<(usize, &'static str, String)> {
    let trimmed = line.trim_start();
    let indent = line.len() - trimmed.len();
    let call = ["describe", "suite", "test", "it"]
        .into_iter()
        .find(|c| trimmed.starts_with(c) && matches!(trimmed.as_bytes().get(c.len()), Some(b'(' | b'.')))?;
    let mut rest = &trimmed[call.len()..];
    // Modifiers: `.only`, `.skip`, `.concurrent`, `.each([…])` (whose table may span lines: its title is skipped).
    while let Some(after) = rest.strip_prefix('.') {
        let end = after.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(after.len());
        let word = &after[..end];
        rest = &after[end..];
        if word == "each" {
            let close = matching_paren(rest)?;
            rest = &rest[close + 1..];
        }
    }
    let rest = rest.strip_prefix('(')?.trim_start();
    let quote = rest.chars().next().filter(|c| matches!(c, '\'' | '"' | '`'))?;
    let body = &rest[1..];
    let mut title = String::new();
    let mut escaped = false;
    for c in body.chars() {
        if escaped {
            title.push(c);
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if c == quote {
            return Some((indent, call, title));
        } else {
            title.push(c);
        }
    }
    None
}

/// The index of the parenthesis closing the one `text` starts with, on this line.
fn matching_paren(text: &str) -> Option<usize> {
    if !text.starts_with('(') {
        return None;
    }
    let mut depth = 0;
    for (i, c) in text.char_indices() {
        match c {
            '(' | '[' | '{' => depth += 1,
            ')' | ']' | '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

fn pytest_tests(root: &Path, folder: &Path, id: &str) -> (Vec<TestNode>, Option<String>) {
    let python = python_of(root, folder);
    let listed = list_output(&python, &["-m", "pytest", "--collect-only", "-q", "--color=no"], folder)
        .map(|text| pytest_ids(&text))
        .and_then(|ids| {
            if ids.is_empty() {
                Err("pytest collected nothing".to_owned())
            } else {
                Ok(ids)
            }
        });
    let (ids, error) = match listed {
        Ok(ids) => (ids, None),
        Err(e) => (
            pytest_ids_from_sources(folder),
            Some(format!("Found in the sources: {e}.")),
        ),
    };
    (pytest_tree(root, folder, id, &ids), error)
}

/// `--collect-only -q`'s node ids: `tests/test_api.py::TestOrders::test_total[2]`.
fn pytest_ids(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|l| l.contains("::") && !l.contains(' '))
        .map(str::to_owned)
        .collect()
}

/// Without pytest: `test_*.py` and `*_test.py` files, their `def test_*` and `class Test*`.
fn pytest_ids_from_sources(folder: &Path) -> Vec<String> {
    let mut files = vec![];
    glob_python_tests(folder, 0, &mut files);
    files.sort();
    let mut ids = vec![];
    for path in files {
        let rel = relative_to(folder, &path);
        let text = fs::read_to_string(&path).unwrap_or_default();
        let mut class: Option<(usize, String)> = None;
        for line in text.lines() {
            let trimmed = line.trim_start();
            let indent = line.len() - trimmed.len();
            if class.as_ref().is_some_and(|(i, _)| indent <= *i) && !trimmed.is_empty() {
                class = None;
            }
            if let Some(name) = python_name(trimmed, "class ")
                && name.starts_with("Test")
            {
                class = Some((indent, name));
            } else if let Some(name) = python_name(trimmed, "def ").or_else(|| python_name(trimmed, "async def "))
                && name.starts_with("test")
            {
                match &class {
                    Some((_, c)) => ids.push(format!("{rel}::{c}::{name}")),
                    None if indent == 0 => ids.push(format!("{rel}::{name}")),
                    None => {}
                }
            }
        }
    }
    ids
}

fn python_name(line: &str, keyword: &str) -> Option<String> {
    let rest = line.strip_prefix(keyword)?;
    let end = rest.find(|c: char| !(c.is_alphanumeric() || c == '_'))?;
    (end > 0).then(|| rest[..end].to_owned())
}

fn glob_python_tests(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if !name.starts_with('.') && !SKIP.contains(&name.as_str()) {
                glob_python_tests(&path, depth + 1, out);
            }
        } else if name.ends_with(".py") && (name.starts_with("test_") || name.ends_with("_test.py")) {
            out.push(path);
        }
    }
}

/// The node ids as a tree: file › class › test, each test on its `def` line.
fn pytest_tree(root: &Path, folder: &Path, runner: &str, ids: &[String]) -> Vec<TestNode> {
    let mut files: Vec<TestNode> = vec![];
    let mut sources: HashMap<String, String> = HashMap::new();
    for nodeid in ids {
        let mut parts = nodeid.split("::");
        let Some(path) = parts.next() else { continue };
        let rest: Vec<&str> = parts.collect();
        let Some((test, classes)) = rest.split_last() else {
            continue;
        };
        let file = relative_to(root, &folder.join(path));
        let source = sources
            .entry(file.clone())
            .or_insert_with(|| fs::read_to_string(folder.join(path)).unwrap_or_default());
        let line_of = |name: &str, keyword: &str| {
            source.lines().position(|l| {
                let t = l.trim_start();
                python_name(t, keyword).as_deref() == Some(name)
                    || (keyword == "def " && python_name(t, "async def ").as_deref() == Some(name))
            })
        };
        let index = match files.iter().position(|f| f.file == file) {
            Some(i) => i,
            None => {
                files.push(TestNode {
                    id: format!("{runner}::{path}"),
                    label: Path::new(path)
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    kind: "file".into(),
                    file: file.clone(),
                    line: None,
                    name: path.to_owned(),
                    group: None,
                    children: vec![],
                });
                files.len() - 1
            }
        };
        let mut parent = &mut files[index];
        let mut prefix = path.to_owned();
        for class in classes {
            prefix = format!("{prefix}::{class}");
            let at = match parent.children.iter().position(|c| c.name == prefix) {
                Some(i) => i,
                None => {
                    parent.children.push(TestNode {
                        id: format!("{runner}::{prefix}"),
                        label: (*class).to_owned(),
                        kind: "suite".into(),
                        file: file.clone(),
                        line: line_of(class, "class ").and_then(|i| u32::try_from(i + 1).ok()),
                        name: prefix.clone(),
                        group: None,
                        children: vec![],
                    });
                    parent.children.len() - 1
                }
            };
            parent = &mut parent.children[at];
        }
        let function = test.split('[').next().unwrap_or(test);
        parent.children.push(TestNode {
            id: format!("{runner}::{nodeid}"),
            label: (*test).to_owned(),
            kind: "test".into(),
            file: file.clone(),
            line: line_of(function, "def ").and_then(|i| u32::try_from(i + 1).ok()),
            name: nodeid.clone(),
            group: None,
            children: vec![],
        });
    }
    files
}

/// A Rust test found in the sources: its module path in the crate, its file and line.
#[derive(Debug, PartialEq)]
struct RustTest {
    path: String,
    file: PathBuf,
    line: u32,
    /// The inline modules it sits in inside its file (`tests`).
    modules: Vec<String>,
}

fn cargo_tests(root: &Path, folder: &Path, id: &str) -> (Vec<TestNode>, Option<String>) {
    let Some(cargo) = crate::agents::find_program("cargo") else {
        return (vec![], Some("cargo is not installed.".into()));
    };
    let metadata = list_output(
        &cargo,
        &["metadata", "--no-deps", "--format-version", "1", "--offline"],
        folder,
    )
    .or_else(|_| list_output(&cargo, &["metadata", "--no-deps", "--format-version", "1"], folder));
    let json = match metadata.map(|text| json_in(&text)) {
        Ok(Some(json)) => json,
        Ok(None) => return (vec![], Some("cargo metadata did not parse.".into())),
        Err(e) => return (vec![], Some(e)),
    };
    let mut files: Vec<TestNode> = vec![];
    for package in json["packages"].as_array().into_iter().flatten() {
        let package_name = package["name"].as_str().unwrap_or_default();
        for target in package["targets"].as_array().into_iter().flatten() {
            let kinds: Vec<&str> = target["kind"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let group_kind = if kinds
                .iter()
                .any(|k| matches!(*k, "lib" | "rlib" | "proc-macro" | "cdylib" | "staticlib"))
            {
                "lib".to_owned()
            } else if kinds.contains(&"bin") {
                format!("bin:{}", target["name"].as_str().unwrap_or_default())
            } else if kinds.contains(&"test") {
                format!("test:{}", target["name"].as_str().unwrap_or_default())
            } else {
                continue;
            };
            let Some(src) = target["src_path"].as_str().map(PathBuf::from) else {
                continue;
            };
            let group = format!("{package_name}|{group_kind}");
            let mut found = vec![];
            scan_rust(&src, "", &mut found, 0);
            for test in found {
                add_rust_test(&mut files, root, id, &group, test);
            }
        }
    }
    files.sort_by(|a, b| a.file.cmp(&b.file));
    (files, None)
}

/// A Rust test in its file's node, inside its inline modules' nodes.
fn add_rust_test(files: &mut Vec<TestNode>, root: &Path, runner: &str, group: &str, test: RustTest) {
    let file = relative_to(root, &test.file);
    let index = match files
        .iter()
        .position(|f| f.file == file && f.group.as_deref() == Some(group))
    {
        Some(i) => i,
        None => {
            // The file's own module path: the test's, less its inline modules and its name.
            let segments: Vec<&str> = test.path.split("::").collect();
            let own = segments[..segments.len().saturating_sub(test.modules.len() + 1)].join("::");
            files.push(TestNode {
                id: format!("{runner}::{group}::{file}"),
                label: Path::new(&file)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                kind: "file".into(),
                file: file.clone(),
                line: None,
                name: own,
                group: Some(group.to_owned()),
                children: vec![],
            });
            files.len() - 1
        }
    };
    let segments: Vec<&str> = test.path.split("::").collect();
    let depth = segments.len().saturating_sub(test.modules.len() + 1);
    let mut parent = &mut files[index];
    for (i, module) in test.modules.iter().enumerate() {
        let name = segments[..=depth + i].join("::");
        let at = match parent.children.iter().position(|c| c.name == name && c.kind == "suite") {
            Some(at) => at,
            None => {
                parent.children.push(TestNode {
                    id: format!("{runner}::{group}::{name}"),
                    label: module.clone(),
                    kind: "suite".into(),
                    file: file.clone(),
                    line: None,
                    name,
                    group: Some(group.to_owned()),
                    children: vec![],
                });
                parent.children.len() - 1
            }
        };
        parent = &mut parent.children[at];
    }
    parent.children.push(TestNode {
        id: format!("{runner}::{group}::{}", test.path),
        label: segments.last().copied().unwrap_or_default().to_owned(),
        kind: "test".into(),
        file,
        line: Some(test.line),
        name: test.path,
        group: Some(group.to_owned()),
        children: vec![],
    });
}

/// The `#[test]` functions of a crate from its root file, following `mod x;` into files and `mod x { … }` inline (by
/// indentation, as rustfmt lays it out).
fn scan_rust(file: &Path, prefix: &str, out: &mut Vec<RustTest>, depth: usize) {
    if depth > 24 {
        return;
    }
    let Ok(text) = fs::read_to_string(file) else { return };
    let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    let parent = file.parent().unwrap_or(Path::new(""));
    // Where `mod x;` files live: beside lib.rs, main.rs and mod.rs, else in a folder named after the file.
    let base = if matches!(stem, "lib" | "main" | "mod") || depth == 0 {
        parent.to_path_buf()
    } else {
        parent.join(stem)
    };
    let mut inline: Vec<(usize, String)> = vec![];
    let mut test_next = false;
    for (index, line) in text.lines().enumerate() {
        let trimmed = line.trim_start();
        let indent = line.len() - trimmed.len();
        if trimmed.starts_with('}') {
            while inline.last().is_some_and(|(i, _)| *i >= indent) {
                inline.pop();
            }
            continue;
        }
        if trimmed.starts_with("#[") {
            let attribute = trimmed.trim_start_matches("#[");
            if attribute.starts_with("test")
                || attribute.starts_with("tokio::test")
                || attribute.starts_with("rstest")
                || attribute.starts_with("async_std::test")
                || attribute.starts_with("sqlx::test")
            {
                test_next = true;
            }
            continue;
        }
        if trimmed.starts_with("//") || trimmed.is_empty() {
            continue;
        }
        let item = strip_visibility(trimmed);
        if let Some(rest) = item.strip_prefix("mod ") {
            let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
            test_next = false;
            if name.is_empty() {
                continue;
            }
            let after = rest[name.len()..].trim_start();
            if after.starts_with(';') {
                let dir = inline.iter().fold(base.clone(), |d, (_, m)| d.join(m));
                let child = [dir.join(format!("{name}.rs")), dir.join(&name).join("mod.rs")]
                    .into_iter()
                    .find(|p| p.is_file());
                if let Some(child) = child {
                    let path = join_path(prefix, &inline, &name);
                    scan_rust(&child, &path, out, depth + 1);
                }
            } else if after.starts_with('{') && !after.ends_with('}') {
                inline.push((indent, name));
            }
            continue;
        }
        if test_next {
            let item = item.trim_start_matches("async ").trim_start_matches("unsafe ");
            if let Some(rest) = item.strip_prefix("fn ") {
                let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                if !name.is_empty() {
                    out.push(RustTest {
                        path: join_path(prefix, &inline, &name),
                        file: file.to_path_buf(),
                        line: u32::try_from(index + 1).unwrap_or(1),
                        modules: inline.iter().map(|(_, m)| m.clone()).collect(),
                    });
                }
            }
            test_next = false;
        }
    }
}

fn strip_visibility(item: &str) -> &str {
    let item = item.strip_prefix("pub").map_or(item, |rest| {
        let rest = rest.trim_start();
        match rest.strip_prefix('(') {
            Some(inner) => inner.find(')').map_or(rest, |end| inner[end + 1..].trim_start()),
            None => rest,
        }
    });
    item.trim_start()
}

fn join_path(prefix: &str, inline: &[(usize, String)], name: &str) -> String {
    let mut parts: Vec<&str> = vec![];
    if !prefix.is_empty() {
        parts.push(prefix);
    }
    parts.extend(inline.iter().map(|(_, m)| m.as_str()));
    parts.push(name);
    parts.join("::")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-testing-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_describe_it_and_test_nested_by_indentation() {
        let text = r#"import { describe, expect, it } from 'vitest';

describe('cart', () => {
  it('adds an item', () => {
    expect(1).toBe(1);
  });

  describe.skip("totals", () => {
    test('with tax', () => {});
    it.each([1, 2])('rounds %s', (n) => {});
  });
});

test(`stands alone`, () => {});
"#;
        let nodes = js_declarations(text, "vitest:", "src/cart.test.ts");
        assert_eq!(nodes.len(), 2);
        let cart = &nodes[0];
        assert_eq!(
            (cart.kind.as_str(), cart.label.as_str(), cart.line),
            ("suite", "cart", Some(3))
        );
        assert_eq!(cart.children[0].name, "cart adds an item");
        assert_eq!(cart.children[0].line, Some(4));
        let totals = &cart.children[1];
        assert_eq!(totals.name, "cart totals");
        assert_eq!(
            totals.children.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            ["cart totals with tax", "cart totals rounds %s"]
        );
        assert_eq!(
            totals.children[0].id,
            "vitest:::src/cart.test.ts::cart › totals › with tax"
        );
        assert_eq!(nodes[1].name, "stands alone");
    }

    #[test]
    fn reads_pytest_ids_into_files_classes_and_tests() {
        let dir = temp();
        fs::create_dir_all(dir.join("tests")).unwrap();
        fs::write(
            dir.join("tests/test_orders.py"),
            "import pytest\n\nclass TestOrders:\n    def test_total(self):\n        pass\n\n\n@pytest.mark.parametrize('n', [1, 2])\ndef test_round(n):\n    pass\n",
        )
        .unwrap();
        let output = "tests/test_orders.py::TestOrders::test_total\ntests/test_orders.py::test_round[1]\ntests/test_orders.py::test_round[2]\n\n3 tests collected in 0.01s\n";
        let ids = pytest_ids(output);
        assert_eq!(ids.len(), 3);
        let tree = pytest_tree(&dir, &dir, "pytest:", &ids);
        assert_eq!(tree.len(), 1);
        let file = &tree[0];
        assert_eq!(file.file, "tests/test_orders.py");
        assert_eq!(file.children[0].label, "TestOrders");
        assert_eq!(file.children[0].line, Some(3));
        assert_eq!(
            file.children[0].children[0].name,
            "tests/test_orders.py::TestOrders::test_total"
        );
        assert_eq!(file.children[0].children[0].line, Some(4));
        assert_eq!(file.children[1].label, "test_round[1]");
        assert_eq!(file.children[1].line, Some(9));
        // Without pytest, the sources give the same ids (less the parameters).
        assert_eq!(
            pytest_ids_from_sources(&dir),
            [
                "tests/test_orders.py::TestOrders::test_total",
                "tests/test_orders.py::test_round"
            ]
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn follows_rust_modules_to_their_tests() {
        let dir = temp();
        fs::create_dir_all(dir.join("src/store")).unwrap();
        fs::write(
            dir.join("src/lib.rs"),
            "mod store;\npub(crate) mod util;\n\n#[test]\nfn at_the_root() {}\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/store.rs"),
            "mod disk;\n\npub fn load() {\n    let s = \"{\";\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n    #[test]\n    fn loads() {}\n\n    #[tokio::test]\n    #[ignore]\n    async fn loads_later() {}\n}\n",
        )
        .unwrap();
        fs::write(dir.join("src/store/disk.rs"), "#[test]\nfn writes() {}\n").unwrap();
        fs::write(dir.join("src/util.rs"), "pub fn helper() {}\n").unwrap();
        let mut found = vec![];
        scan_rust(&dir.join("src/lib.rs"), "", &mut found, 0);
        let paths: Vec<&str> = found.iter().map(|t| t.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "store::disk::writes",
                "store::tests::loads",
                "store::tests::loads_later",
                "at_the_root"
            ]
        );
        assert_eq!(found[1].line, 12);
        assert_eq!(found[1].modules, ["tests"]);

        let mut files = vec![];
        for test in found {
            add_rust_test(&mut files, &dir, "cargo:", "demo|lib", test);
        }
        let store = files.iter().find(|f| f.file == "src/store.rs").unwrap();
        assert_eq!(store.name, "store");
        assert_eq!(store.children[0].label, "tests");
        assert_eq!(store.children[0].name, "store::tests");
        assert_eq!(store.children[0].children.len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_the_runners_of_a_monorepo() {
        let dir = temp();
        fs::write(dir.join("Cargo.toml"), "[workspace]\n").unwrap();
        fs::create_dir_all(dir.join("apps/web")).unwrap();
        fs::write(
            dir.join("apps/web/package.json"),
            r#"{ "devDependencies": { "vitest": "^3" } }"#,
        )
        .unwrap();
        fs::create_dir_all(dir.join("apps/api/src")).unwrap();
        fs::write(dir.join("apps/api/Cargo.toml"), "[package]\n").unwrap();
        fs::create_dir_all(dir.join("ml/tests")).unwrap();
        fs::write(dir.join("ml/tests/test_model.py"), "def test_a(): pass\n").unwrap();
        fs::create_dir_all(dir.join("old")).unwrap();
        fs::write(
            dir.join("old/package.json"),
            r#"{ "scripts": { "test": "jest --ci" } }"#,
        )
        .unwrap();
        assert_eq!(
            runners(&dir),
            [
                ("cargo", String::new()),
                ("vitest", "apps/web".into()),
                ("pytest", "ml".into()),
                ("jest", "old".into())
            ]
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn builds_each_runner_s_command() {
        let root = Path::new("/p");
        let report = Path::new("/tmp/r.json");
        let target = |file: Option<&str>, name: Option<&str>, exact: bool, group: Option<&str>| TestTarget {
            file: file.map(str::to_owned),
            name: name.map(str::to_owned),
            exact,
            group: group.map(str::to_owned),
        };
        let (_, args) = run_command(
            root,
            "pytest",
            "ml",
            &[
                target(Some("ml/tests/test_a.py"), None, false, None),
                target(None, Some("tests/test_b.py::test_x"), true, None),
            ],
            report,
        )
        .unwrap();
        assert_eq!(
            args,
            [
                "-m",
                "pytest",
                "-rA",
                "--color=no",
                "tests/test_a.py",
                "tests/test_b.py::test_x"
            ]
        );
        if crate::agents::find_program("cargo").is_some() {
            let (_, args) = run_command(
                root,
                "cargo",
                "",
                &[target(
                    Some("src/store.rs"),
                    Some("store::tests::loads"),
                    true,
                    Some("ava|lib"),
                )],
                report,
            )
            .unwrap();
            assert_eq!(
                args,
                [
                    "test",
                    "--color",
                    "never",
                    "-p",
                    "ava",
                    "--lib",
                    "--no-fail-fast",
                    "--",
                    "store::tests::loads",
                    "--exact"
                ]
            );
            let (_, args) = run_command(
                root,
                "cargo",
                "",
                &[target(None, Some("sync::joins"), false, Some("ava|test:sync"))],
                report,
            )
            .unwrap();
            assert_eq!(
                args,
                [
                    "test",
                    "--color",
                    "never",
                    "-p",
                    "ava",
                    "--test",
                    "sync",
                    "--no-fail-fast",
                    "--",
                    "sync::joins"
                ]
            );
        }
        assert_eq!(name_pattern("cart totals (tax)", true), "^cart totals \\(tax\\)$");
        assert_eq!(name_pattern("cart", false), "^cart( |$)");
    }
}
