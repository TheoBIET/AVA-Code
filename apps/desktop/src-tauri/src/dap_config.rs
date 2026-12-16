//! What the debugger starts and where it stops: the Run and Debug view's configurations (`.vscode/launch.json`, or
//! generated ones when there is none), VS Code's `${…}` variables in them, the build a configuration asks for first
//! (CodeLLDB's `cargo`, a `preLaunchTask` the Run view knows), and the breakpoints, kept per project in `ava.json`.
//! `dap.rs` runs the sessions.

use crate::wsl::Command;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::State;

use crate::agents::{find_program, program_path};
use crate::dap_adapters::Adapter;
use crate::scripts::Script;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

// ---- Breakpoints --------------------------------------------------------------------------------------------------

/// A breakpoint: a line of a file, from the project's folder, with what makes it stop.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Breakpoint {
    pub path: String,
    /// From 1.
    pub line: u32,
    /// Stops only when this expression is true.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<String>,
    /// Stops once hit this many times (`> 3`, `% 2`, as the adapter reads it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hit_condition: Option<String>,
    /// A logpoint: writes this (`{expression}` filled) and goes on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_message: Option<String>,
    #[serde(default = "enabled")]
    pub enabled: bool,
}

fn enabled() -> bool {
    true
}

/// A text field left empty is no condition.
fn filled(value: Option<String>) -> Option<String> {
    value.filter(|v| !v.trim().is_empty())
}

/// The file's breakpoints replaced by `list`: one per line, in line order, the other files' kept.
pub(crate) fn set_file(all: &mut Vec<Breakpoint>, path: &str, list: Vec<Breakpoint>) {
    all.retain(|b| b.path != path);
    let mut mine: Vec<Breakpoint> = vec![];
    for mut b in list {
        b.path = path.to_owned();
        b.condition = filled(b.condition);
        b.hit_condition = filled(b.hit_condition);
        b.log_message = filled(b.log_message);
        if b.line == 0 {
            continue;
        }
        match mine.iter_mut().find(|m| m.line == b.line) {
            Some(same) => *same = b,
            None => mine.push(b),
        }
    }
    mine.sort_by_key(|b| b.line);
    all.extend(mine);
}

/// The enabled breakpoints, by file, as `setBreakpoints` takes them.
pub(crate) fn by_file(all: &[Breakpoint]) -> Vec<(String, Vec<&Breakpoint>)> {
    let mut out: Vec<(String, Vec<&Breakpoint>)> = vec![];
    for b in all.iter().filter(|b| b.enabled) {
        match out.iter_mut().find(|(path, _)| *path == b.path) {
            Some((_, list)) => list.push(b),
            None => out.push((b.path.clone(), vec![b])),
        }
    }
    out
}

/// A breakpoint as DAP's `SourceBreakpoint`.
pub(crate) fn source_breakpoint(b: &Breakpoint) -> Value {
    let mut out = json!({ "line": b.line });
    if let Some(c) = &b.condition {
        out["condition"] = json!(c);
    }
    if let Some(h) = &b.hit_condition {
        out["hitCondition"] = json!(h);
    }
    if let Some(l) = &b.log_message {
        out["logMessage"] = json!(l);
    }
    out
}

#[tauri::command]
pub fn debug_breakpoints(store: State<'_, Store>, project_id: String) -> Vec<Breakpoint> {
    store.read(|d| d.breakpoints.get(&project_id).cloned().unwrap_or_default())
}

/// Saves a file's breakpoints; `dap.rs` sends them to the sessions running.
pub(crate) fn save_breakpoints(
    store: &Store,
    project_id: &str,
    path: &str,
    list: Vec<Breakpoint>,
) -> Result<Vec<Breakpoint>> {
    store.write(|d| {
        let all = d.breakpoints.entry(project_id.to_owned()).or_default();
        set_file(all, path, list);
        let out = all.clone();
        if all.is_empty() {
            d.breakpoints.remove(project_id);
        }
        Ok(out)
    })
}

/// The exception filters turned on, by adapter id.
pub type ExceptionFilters = std::collections::BTreeMap<String, Vec<String>>;

#[tauri::command]
pub fn debug_exception_filters(store: State<'_, Store>, project_id: String) -> ExceptionFilters {
    store.read(|d| d.exception_breakpoints.get(&project_id).cloned().unwrap_or_default())
}

/// The filters to turn on: those chosen, as far as the adapter has them, else its own defaults.
pub(crate) fn exception_filters(announced: &[Value], chosen: Option<&[String]>) -> Vec<String> {
    announced
        .iter()
        .filter_map(|f| {
            let id = f.get("filter").and_then(Value::as_str)?;
            let on = match chosen {
                Some(chosen) => chosen.iter().any(|c| c == id),
                None => f.get("default").and_then(Value::as_bool) == Some(true),
            };
            on.then(|| id.to_owned())
        })
        .collect()
}

// ---- Configurations -----------------------------------------------------------------------------------------------

/// A way to start debugging, as the Run and Debug view lists it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DebugConfig {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub request: String,
    /// The adapter AVA runs it with (`node`, `lldb`, `python`); None when AVA has none for its type.
    pub adapter: Option<&'static str>,
    /// `launch.json`, or `generated` by AVA.
    pub source: &'static str,
    /// The configuration as written, its variables not filled yet.
    pub config: Value,
}

#[derive(Debug, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Configurations {
    pub configs: Vec<DebugConfig>,
    /// What AVA skipped or cannot do, in a sentence each.
    pub notes: Vec<String>,
    /// Whether `.vscode/launch.json` is there.
    pub launch_json: bool,
}

fn config_of(value: &Value, index: usize, source: &'static str) -> Option<DebugConfig> {
    let object = value.as_object()?;
    let kind = object
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| format!("Configuration {}", index + 1));
    let request = object
        .get("request")
        .and_then(Value::as_str)
        .unwrap_or("launch")
        .to_owned();
    Some(DebugConfig {
        adapter: Adapter::of(&kind).map(Adapter::id),
        name,
        kind,
        request,
        source,
        config: value.clone(),
    })
}

/// Configurations started together, when AVA can start every one of them; the UI starts each.
fn compound_of(value: &Value, configs: &[DebugConfig], notes: &mut Vec<String>) -> Option<DebugConfig> {
    let name = value.get("name").and_then(Value::as_str)?.to_owned();
    // A name, or a name and its workspace folder.
    let members: Vec<&str> = value
        .get("configurations")?
        .as_array()?
        .iter()
        .filter_map(|m| m.as_str().or_else(|| m.get("name")?.as_str()))
        .collect();
    let adapter_of = |member: &str| configs.iter().find(|c| c.name == member)?.adapter;
    let unknown = members.iter().find(|m| adapter_of(m).is_none());
    let adapter = match unknown {
        Some(member) => {
            notes.push(format!("“{name}” starts “{member}”, which AVA cannot debug."));
            None
        }
        None => adapter_of(members.first()?),
    };
    if value.get("preLaunchTask").is_some() {
        notes.push(format!(
            "“{name}” has a preLaunchTask of its own: AVA runs only its configurations'."
        ));
    }
    Some(DebugConfig {
        name,
        kind: "compound".into(),
        request: "compound".into(),
        adapter,
        source: "launch.json",
        config: json!({
            "configurations": members,
            "stopAll": value.get("stopAll").and_then(Value::as_bool).unwrap_or(false),
        }),
    })
}

/// launch.json's configurations, and what AVA cannot do with them.
pub(crate) fn parse_launch_json(text: &str) -> (Vec<DebugConfig>, Vec<String>) {
    let mut notes = vec![];
    let file = match serde_json::from_str::<Value>(&crate::user_settings::strip_jsonc(text)) {
        Ok(file) => file,
        Err(e) => return (vec![], vec![format!(".vscode/launch.json does not parse: {e}.")]),
    };
    let configs: Vec<DebugConfig> = file
        .get("configurations")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .enumerate()
                .filter_map(|(i, v)| config_of(v, i, "launch.json"))
                .collect()
        })
        .unwrap_or_default();
    for config in configs.iter().filter(|c| c.adapter.is_none()) {
        notes.push(format!(
            "“{}” is a {} configuration: AVA debugs Node, Rust/C/C++ (CodeLLDB) and Python so far.",
            config.name,
            if config.kind.is_empty() {
                "typeless"
            } else {
                &config.kind
            }
        ));
    }
    let compounds: Vec<DebugConfig> = file
        .get("compounds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| compound_of(c, &configs, &mut notes))
        .collect();
    (configs.into_iter().chain(compounds).collect(), notes)
}

/// The configurations AVA offers without a launch.json: the open file (Node, Python), and Cargo's binaries and tests.
pub(crate) fn generated(file: Option<&str>, cargo: Option<&Value>) -> Vec<DebugConfig> {
    let mut out = vec![];
    let ext = file
        .and_then(|f| Path::new(f).extension())
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    if matches!(ext, "js" | "mjs" | "cjs" | "ts" | "mts" | "cts") {
        out.push(json!({
            "name": "Node: current file",
            "type": "pwa-node",
            "request": "launch",
            "program": "${file}",
            "cwd": "${workspaceFolder}",
        }));
    }
    if ext == "py" {
        out.push(json!({
            "name": "Python: current file",
            "type": "debugpy",
            "request": "launch",
            "program": "${file}",
            "cwd": "${workspaceFolder}",
        }));
    }
    if let Some(metadata) = cargo {
        out.extend(cargo_configs(metadata));
    }
    out.iter()
        .enumerate()
        .filter_map(|(i, v)| config_of(v, i, "generated"))
        .collect()
}

/// Attaching to a Node process picked from those running.
fn attach_to_node() -> Option<DebugConfig> {
    let config = json!({
        "name": "Attach to Node process",
        "type": "pwa-node",
        "request": "attach",
        "processId": "${command:pickNodeProcess}",
    });
    config_of(&config, 0, "generated")
}

/// A run configuration for each binary of the workspace's packages, a test one for each library (CodeLLDB's `cargo`).
pub(crate) fn cargo_configs(metadata: &Value) -> Vec<Value> {
    let mut runs = vec![];
    let mut tests = vec![];
    let packages = metadata
        .get("packages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for package in &packages {
        let Some(name) = package.get("name").and_then(Value::as_str) else {
            continue;
        };
        for target in package.get("targets").and_then(Value::as_array).into_iter().flatten() {
            let kinds: Vec<&str> = target
                .get("kind")
                .and_then(Value::as_array)
                .map(|k| k.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let Some(target_name) = target.get("name").and_then(Value::as_str) else {
                continue;
            };
            if kinds.contains(&"bin") {
                runs.push(json!({
                    "name": format!("Cargo: run {target_name}"),
                    "type": "lldb",
                    "request": "launch",
                    "cargo": { "args": ["build", format!("--bin={target_name}"), format!("--package={name}")] },
                    "args": [],
                    "cwd": "${workspaceFolder}",
                }));
            }
            if kinds.iter().any(|k| k.ends_with("lib"))
                && !tests
                    .iter()
                    .any(|t: &Value| t["name"] == json!(format!("Cargo: test {name}")))
            {
                tests.push(json!({
                    "name": format!("Cargo: test {name}"),
                    "type": "lldb",
                    "request": "launch",
                    "cargo": { "args": ["test", "--no-run", "--lib", format!("--package={name}")] },
                    "args": [],
                    "cwd": "${workspaceFolder}",
                }));
            }
        }
    }
    runs.into_iter().chain(tests).take(12).collect()
}

/// `cargo metadata` of the folder's workspace, its own packages only.
fn cargo_metadata(root: &Path) -> Option<Value> {
    if !root.join("Cargo.toml").is_file() {
        return None;
    }
    let cargo = find_program("cargo")?;
    let output = Command::new(cargo)
        .args(["metadata", "--no-deps", "--format-version", "1"])
        .current_dir(root)
        .env("PATH", program_path())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| serde_json::from_slice(&output.stdout).ok())?
}

/// The project's configurations: launch.json's, or AVA's own when it has none.
pub(crate) fn configurations(root: &Path, file: Option<&str>) -> Configurations {
    let launch = root.join(".vscode/launch.json");
    let mut out = Configurations::default();
    if let Ok(text) = std::fs::read_to_string(&launch) {
        out.launch_json = true;
        let (configs, notes) = parse_launch_json(&text);
        out.configs = configs;
        out.notes = notes;
    }
    if out.configs.is_empty() {
        out.configs = generated(file, cargo_metadata(root).as_ref());
    }
    // Last: F5 takes the first. Beside launch.json's too, unless it attaches to Node itself.
    let node_here = root.join("package.json").is_file() || out.configs.iter().any(|c| c.adapter == Some("node"));
    let attaches = |c: &DebugConfig| c.adapter == Some("node") && c.request == "attach";
    if node_here && !out.configs.iter().any(attaches) {
        out.configs.extend(attach_to_node());
    }
    out
}

#[tauri::command]
pub async fn dap_configurations(
    store: State<'_, Store>,
    project_id: String,
    file: Option<String>,
) -> Result<Configurations> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || Ok(configurations(&root, file.as_deref()))).await
}

// ---- Variables ----------------------------------------------------------------------------------------------------

/// What `${…}` reads: the folder, the open file, the environment.
pub(crate) struct Vars<'a> {
    pub root: &'a Path,
    /// Absolute.
    pub file: Option<&'a Path>,
    pub env: &'a dyn Fn(&str) -> Option<String>,
    pub home: Option<PathBuf>,
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn variable(name: &str, vars: &Vars) -> Result<String> {
    if let Some(key) = name.strip_prefix("env:") {
        return Ok((vars.env)(key).unwrap_or_default());
    }
    let root = vars.root;
    if name == "workspaceFolder" || name == "workspaceRoot" || name.starts_with("workspaceFolder:") || name == "cwd" {
        return Ok(root.to_string_lossy().into_owned());
    }
    match name {
        "workspaceFolderBasename" => return Ok(name_of(root)),
        "userHome" => {
            return Ok(vars
                .home
                .as_ref()
                .map(|h| h.to_string_lossy().into_owned())
                .unwrap_or_default());
        }
        "pathSeparator" | "/" => return Ok("/".into()),
        _ => {}
    }
    let file_vars = [
        "file",
        "fileWorkspaceFolder",
        "relativeFile",
        "relativeFileDirname",
        "fileBasename",
        "fileBasenameNoExtension",
        "fileDirname",
        "fileExtname",
    ];
    if file_vars.contains(&name) {
        let file = vars
            .file
            .ok_or("This configuration debugs the open file: open one in the editor first.")?;
        let relative = file.strip_prefix(root).unwrap_or(file);
        let text = |p: &Path| p.to_string_lossy().into_owned();
        return Ok(match name {
            "file" => text(file),
            "fileWorkspaceFolder" => text(root),
            "relativeFile" => text(relative),
            "relativeFileDirname" => relative.parent().map(text).unwrap_or_default(),
            "fileBasename" => name_of(file),
            "fileBasenameNoExtension" => file
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            "fileDirname" => file.parent().map(text).unwrap_or_default(),
            _ => file
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default(),
        });
    }
    Err(format!("AVA cannot fill ${{{name}}} in a launch configuration yet."))
}

/// A string with its `${…}` filled.
pub(crate) fn substitute_text(text: &str, vars: &Vars) -> Result<String> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Ok(out);
        };
        out.push_str(&variable(&after[..end], vars)?);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// Every string of a configuration, keys excepted, with its `${…}` filled.
pub(crate) fn substitute(value: &mut Value, vars: &Vars) -> Result<()> {
    match value {
        Value::String(text) => *text = substitute_text(text, vars)?,
        Value::Array(items) => {
            for item in items {
                substitute(item, vars)?;
            }
        }
        Value::Object(map) => {
            for item in map.values_mut() {
                substitute(item, vars)?;
            }
        }
        _ => {}
    }
    Ok(())
}

// ---- Before launching ---------------------------------------------------------------------------------------------

/// What each adapter needs that VS Code's extension would have added: the type js-debug knows, output in the Debug
/// console rather than a terminal, the folder, Python's interpreter.
pub(crate) fn prepare(adapter: Adapter, config: &mut Map<String, Value>, root: &Path, python: Option<PathBuf>) {
    config.entry("cwd").or_insert_with(|| json!(root.to_string_lossy()));
    match adapter {
        Adapter::Node => {
            if config.get("type").and_then(Value::as_str) == Some("node") {
                config.insert("type".into(), json!("pwa-node"));
            }
            config.entry("console").or_insert_with(|| json!("internalConsole"));
        }
        Adapter::Lldb => {
            config.entry("terminal").or_insert_with(|| json!("console"));
            config
                .entry("relativePathBase")
                .or_insert_with(|| json!(root.to_string_lossy()));
            // CodeLLDB offers “Rust: on panic” only for Rust programs.
            if root.join("Cargo.toml").is_file() {
                config.entry("sourceLanguages").or_insert_with(|| json!(["rust"]));
            }
            // As VS Code's extension sends them: the Debug console evaluates expressions, not LLDB commands.
            config
                .entry("_adapterSettings")
                .or_insert_with(|| json!({ "consoleMode": "evaluate", "evaluateForHovers": true }));
        }
        Adapter::Python => {
            config.entry("console").or_insert_with(|| json!("internalConsole"));
            if let Some(python) = python {
                config
                    .entry("python")
                    .or_insert_with(|| json!(python.to_string_lossy()));
            }
        }
    }
}

/// The project's own Python (a `.venv` or `venv`), else the Mac's.
pub(crate) fn python_for(root: &Path) -> Option<PathBuf> {
    [".venv/bin/python", "venv/bin/python"]
        .iter()
        .map(|p| root.join(p))
        .find(|p| p.is_file())
        .or_else(|| find_program("python3"))
}

/// The command line CodeLLDB's `cargo` asks for, made to print its artifacts as JSON (`test` without running them).
pub(crate) fn cargo_args(cargo: &Value) -> Result<Vec<String>> {
    let mut args: Vec<String> = cargo
        .get("args")
        .and_then(Value::as_array)
        .ok_or("The configuration's cargo has no args.")?
        .iter()
        .filter_map(|a| a.as_str().map(str::to_owned))
        .collect();
    if args.first().map(String::as_str) == Some("test") && !args.iter().any(|a| a == "--no-run") {
        args.insert(1, "--no-run".into());
    }
    if !args.iter().any(|a| a.starts_with("--message-format")) {
        // The compiler's errors still written for people, on stderr: the Debug console shows them.
        args.push("--message-format=json-render-diagnostics".into());
    }
    Ok(args)
}

/// The program a cargo build made, from its JSON messages: the one `filter` names (`{ "name", "kind" }`), else the only
/// one, else the first test binary of a test build.
pub(crate) fn cargo_program(messages: &str, filter: Option<&Value>, test: bool) -> Result<PathBuf> {
    let mut found: Vec<(String, Vec<String>, PathBuf)> = vec![];
    for line in messages.lines() {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if message.get("reason").and_then(Value::as_str) != Some("compiler-artifact") {
            continue;
        }
        let Some(executable) = message.get("executable").and_then(Value::as_str) else {
            continue;
        };
        let target = &message["target"];
        let name = target
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let kinds = target
            .get("kind")
            .and_then(Value::as_array)
            .map(|k| k.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
            .unwrap_or_default();
        found.push((name, kinds, PathBuf::from(executable)));
    }
    if let Some(filter) = filter {
        let name = filter.get("name").and_then(Value::as_str);
        let kind = filter.get("kind").and_then(Value::as_str);
        found.retain(|(n, k, _)| name.is_none_or(|w| w == n) && kind.is_none_or(|w| k.iter().any(|x| x == w)));
    }
    match found.len() {
        0 => Err("The cargo build made no program to debug.".into()),
        1 => Ok(found.remove(0).2),
        _ if test => Ok(found.remove(0).2),
        _ => Err(format!(
            "The cargo build made {} programs: add a \"filter\" to the configuration's cargo.",
            found.len()
        )),
    }
}

/// The Run view's script a `preLaunchTask` names: `npm: build` (package.json's `build`), or a tasks.json label.
pub(crate) fn task_script<'a>(label: &str, scripts: &'a [Script]) -> Option<&'a Script> {
    if let Some((tool, name)) = label.split_once(": ")
        && matches!(tool, "npm" | "pnpm" | "yarn" | "bun")
    {
        return scripts
            .iter()
            .find(|s| s.source == "package.json" && s.name == name)
            .or_else(|| {
                scripts
                    .iter()
                    .find(|s| s.source.ends_with("package.json") && s.name == name)
            });
    }
    scripts
        .iter()
        .find(|s| s.source == "tasks.json" && s.name == label)
        .or_else(|| scripts.iter().find(|s| s.name == label))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exception_filters_fall_back_to_the_adapter_s() {
        let announced = [
            json!({ "filter": "raised", "label": "Raised Exceptions", "default": false }),
            json!({ "filter": "uncaught", "label": "Uncaught Exceptions", "default": true }),
            json!({ "filter": "other", "label": "Other" }),
        ];
        assert_eq!(exception_filters(&announced, None), ["uncaught"]);
        let chosen = ["raised".to_owned(), "gone".to_owned()];
        assert_eq!(exception_filters(&announced, Some(&chosen)), ["raised"]);
        // All turned off is a choice too.
        assert!(exception_filters(&announced, Some(&[])).is_empty());
    }

    fn bp(path: &str, line: u32) -> Breakpoint {
        Breakpoint {
            path: path.into(),
            line,
            condition: None,
            hit_condition: None,
            log_message: None,
            enabled: true,
        }
    }

    #[test]
    fn breakpoints_replace_one_file() {
        let mut all = vec![bp("a.ts", 3), bp("b.ts", 1)];
        let mut cond = bp("ignored", 9);
        cond.condition = Some("x > 2".into());
        cond.log_message = Some("  ".into());
        set_file(&mut all, "a.ts", vec![cond, bp("", 4), bp("", 9), bp("", 0)]);
        let lines: Vec<(&str, u32)> = all.iter().map(|b| (b.path.as_str(), b.line)).collect();
        assert_eq!(lines, [("b.ts", 1), ("a.ts", 4), ("a.ts", 9)]);
        // The later one on a line wins; empty fields are none.
        assert_eq!(all[2].condition, None);
        assert_eq!(all[2].log_message, None);
        all[1].enabled = false;
        let files = by_file(&all);
        assert_eq!(files.len(), 2);
        assert_eq!(files[1].1.len(), 1);
        let mut logpoint = bp("a.ts", 2);
        logpoint.log_message = Some("x = {x}".into());
        logpoint.hit_condition = Some("> 2".into());
        assert_eq!(
            source_breakpoint(&logpoint),
            json!({ "line": 2, "hitCondition": "> 2", "logMessage": "x = {x}" })
        );
    }

    #[test]
    fn breakpoints_persist_in_ava_json() {
        let dir = std::env::temp_dir().join(format!("ava-bp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ava.json");
        let store = Store::open(path.clone()).unwrap();
        let mut b = bp("", 12);
        b.condition = Some("total > 0".into());
        save_breakpoints(&store, "p1", "src/pay.ts", vec![b]).unwrap();
        drop(store);
        let reopened = Store::open(path).unwrap();
        let saved = reopened.read(|d| d.breakpoints.get("p1").cloned()).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].path, "src/pay.ts");
        assert_eq!(saved[0].condition.as_deref(), Some("total > 0"));
        // Emptied: the project's entry goes.
        save_breakpoints(&reopened, "p1", "src/pay.ts", vec![]).unwrap();
        assert!(reopened.read(|d| d.breakpoints.is_empty()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_launch_json_with_comments() {
        let text = r#"{
            // Use IntelliSense to learn about possible attributes.
            "version": "0.2.0",
            "configurations": [
                { "type": "node", "request": "launch", "name": "Server", "program": "${workspaceFolder}/server.js", },
                /* a Rust one */
                { "type": "lldb", "request": "launch", "name": "Debug", "cargo": { "args": ["build"] } },
                { "type": "chrome", "request": "launch", "name": "Browser" },
            ],
            "compounds": [
                { "name": "All", "configurations": ["Server", "Browser"] },
                { "name": "Both", "configurations": ["Debug", { "name": "Server", "folder": "web" }], "stopAll": true },
            ],
        }"#;
        let (configs, notes) = parse_launch_json(text);
        let names: Vec<(&str, Option<&str>)> = configs.iter().map(|c| (c.name.as_str(), c.adapter)).collect();
        assert_eq!(
            names,
            [
                ("Server", Some("node")),
                ("Debug", Some("lldb")),
                ("Browser", None),
                ("All", None),
                ("Both", Some("lldb"))
            ]
        );
        assert_eq!(
            configs[4].config,
            json!({ "configurations": ["Debug", "Server"], "stopAll": true })
        );
        assert_eq!(notes.len(), 2, "{notes:?}");
        assert!(notes[0].contains("Browser"));
        assert_eq!(notes[1], "“All” starts “Browser”, which AVA cannot debug.");
        let (none, broken) = parse_launch_json("{ nope");
        assert!(none.is_empty());
        assert!(broken[0].contains("does not parse"));
    }

    #[test]
    fn fills_variables() {
        let root = Path::new("/w/shop");
        let file = Path::new("/w/shop/src/pay.ts");
        let env = |k: &str| (k == "PORT").then(|| "8080".to_owned());
        let vars = Vars {
            root,
            file: Some(file),
            env: &env,
            home: Some(PathBuf::from("/Users/j")),
        };
        let mut config = json!({
            "program": "${workspaceFolder}/dist/${fileBasenameNoExtension}.js",
            "args": ["${relativeFile}", "${fileDirname}", "--port=${env:PORT}", "${env:NOPE}x", "${fileExtname}"],
            "env": { "HOME_DIR": "${userHome}", "NAME": "${workspaceFolderBasename}" },
            "n": 3,
        });
        substitute(&mut config, &vars).unwrap();
        assert_eq!(config["program"], "/w/shop/dist/pay.js");
        assert_eq!(
            config["args"],
            json!(["src/pay.ts", "/w/shop/src", "--port=8080", "x", ".ts"])
        );
        assert_eq!(config["env"], json!({ "HOME_DIR": "/Users/j", "NAME": "shop" }));
        let no_file = Vars { file: None, ..vars };
        assert!(substitute_text("${file}", &no_file).unwrap_err().contains("open one"));
        assert!(
            substitute_text("${command:pickProcess}", &no_file)
                .unwrap_err()
                .contains("command:pickProcess")
        );
        assert_eq!(substitute_text("a ${unclosed", &no_file).unwrap(), "a ${unclosed");
    }

    #[test]
    fn generates_configurations() {
        let node = generated(Some("src/pay.ts"), None);
        assert_eq!(node.len(), 1);
        assert_eq!(node[0].adapter, Some("node"));
        assert_eq!(node[0].config["program"], "${file}");
        let python = generated(Some("app/main.py"), None);
        assert_eq!(python[0].adapter, Some("python"));
        assert!(generated(Some("README.md"), None).is_empty());
        let metadata = json!({ "packages": [
            { "name": "shop", "targets": [
                { "name": "shop", "kind": ["bin"] },
                { "name": "shop", "kind": ["lib"] },
                { "name": "seed", "kind": ["bin"] },
            ]},
            { "name": "util", "targets": [{ "name": "util", "kind": ["rlib"] }] },
        ]});
        let cargo: Vec<String> = generated(None, Some(&metadata)).into_iter().map(|c| c.name).collect();
        assert_eq!(
            cargo,
            [
                "Cargo: run shop",
                "Cargo: run seed",
                "Cargo: test shop",
                "Cargo: test util"
            ]
        );
        let run = &cargo_configs(&metadata)[0];
        assert_eq!(run["cargo"]["args"], json!(["build", "--bin=shop", "--package=shop"]));
    }

    #[test]
    fn prepares_for_each_adapter() {
        let root = Path::new("/w");
        let mut node = json!({ "type": "node", "program": "a.js" })
            .as_object()
            .cloned()
            .unwrap();
        prepare(Adapter::Node, &mut node, root, None);
        assert_eq!(node["type"], "pwa-node");
        assert_eq!(node["console"], "internalConsole");
        assert_eq!(node["cwd"], "/w");
        let mut lldb = json!({ "type": "lldb", "terminal": "integrated", "cwd": "/x" })
            .as_object()
            .cloned()
            .unwrap();
        prepare(Adapter::Lldb, &mut lldb, root, None);
        assert_eq!(lldb["terminal"], "integrated");
        assert_eq!(lldb["cwd"], "/x");
        assert_eq!(lldb["_adapterSettings"]["consoleMode"], "evaluate");
        let mut py = json!({ "type": "debugpy" }).as_object().cloned().unwrap();
        prepare(
            Adapter::Python,
            &mut py,
            root,
            Some(PathBuf::from("/w/.venv/bin/python")),
        );
        assert_eq!(py["python"], "/w/.venv/bin/python");
    }

    #[test]
    fn finds_the_cargo_program() {
        assert_eq!(
            cargo_args(&json!({ "args": ["test", "--lib"] })).unwrap(),
            ["test", "--no-run", "--lib", "--message-format=json-render-diagnostics"]
        );
        let messages = [
            r#"{"reason":"compiler-artifact","target":{"name":"serde","kind":["lib"]},"executable":null}"#,
            r#"{"reason":"compiler-artifact","target":{"name":"shop","kind":["bin"]},"executable":"/t/debug/shop"}"#,
            r#"{"reason":"compiler-artifact","target":{"name":"seed","kind":["bin"]},"executable":"/t/debug/seed"}"#,
            "not json",
            r#"{"reason":"build-finished","success":true}"#,
        ]
        .join("\n");
        assert!(
            cargo_program(&messages, None, false)
                .unwrap_err()
                .contains("2 programs")
        );
        let filter = json!({ "name": "seed", "kind": "bin" });
        assert_eq!(
            cargo_program(&messages, Some(&filter), false).unwrap(),
            PathBuf::from("/t/debug/seed")
        );
        assert_eq!(
            cargo_program(&messages, None, true).unwrap(),
            PathBuf::from("/t/debug/shop")
        );
        assert!(cargo_program("", None, false).is_err());
    }

    #[test]
    fn maps_pre_launch_tasks() {
        let script = |source: &str, name: &str| Script {
            source: source.into(),
            name: name.into(),
            command: format!("run {name}"),
            dir: String::new(),
            detail: String::new(),
        };
        let scripts = vec![
            script("apps/web/package.json", "build"),
            script("package.json", "build"),
            script("tasks.json", "compile"),
        ];
        assert_eq!(task_script("npm: build", &scripts).unwrap().source, "package.json");
        assert_eq!(task_script("compile", &scripts).unwrap().command, "run compile");
        assert!(task_script("tsc: watch - tsconfig.json", &scripts).is_none());
    }
}
