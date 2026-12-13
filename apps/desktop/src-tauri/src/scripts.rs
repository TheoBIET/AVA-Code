//! Run: the project's scripts and tasks (package.json scripts, Cargo, Makefile and justfile targets, Deno tasks,
//! `.vscode/tasks.json`), run in one click in a terminal.

use std::fs;
use std::path::Path;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    /// Where it comes from: `package.json`, `apps/web/package.json`, `Cargo`, `Makefile`, `justfile`, `deno.json`,
    /// `tasks.json`.
    pub source: String,
    pub name: String,
    /// The shell command that runs it.
    pub command: String,
    /// The folder it runs in, from the project's folder.
    pub dir: String,
    /// What it does: the script's own text.
    pub detail: String,
}

/// Folders never searched for package.json files.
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
];

#[tauri::command]
pub async fn project_scripts(store: State<'_, Store>, project_id: String) -> Result<Vec<Script>> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || Ok(scripts(&root))).await
}

fn read(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

pub(crate) fn scripts(root: &Path) -> Vec<Script> {
    let mut out = vec![];
    let runner = package_runner(root);
    let mut manifests = vec![];
    find_packages(root, root, 0, &mut manifests);
    manifests.sort();
    for dir in manifests {
        let Some(text) = read(&root.join(&dir).join("package.json")) else {
            continue;
        };
        let source = if dir.is_empty() {
            "package.json".to_owned()
        } else {
            format!("{dir}/package.json")
        };
        for (name, body) in package_scripts(&text) {
            out.push(Script {
                source: source.clone(),
                command: format!("{runner} run {name}"),
                name,
                dir: dir.clone(),
                detail: body,
            });
        }
    }
    if let Some(text) = read(&root.join("Cargo.toml")) {
        let mut commands = vec![
            ("build", "cargo build"),
            ("test", "cargo test"),
            ("clippy", "cargo clippy"),
        ];
        if text.contains("[package]") || root.join("src/main.rs").exists() {
            commands.insert(0, ("run", "cargo run"));
        }
        for (name, command) in commands {
            out.push(Script {
                source: "Cargo".into(),
                name: name.into(),
                command: command.into(),
                dir: String::new(),
                detail: command.into(),
            });
        }
    }
    for file in ["Makefile", "makefile"] {
        if let Some(text) = read(&root.join(file)) {
            for name in make_targets(&text) {
                out.push(Script {
                    source: "Makefile".into(),
                    command: format!("make {name}"),
                    detail: format!("make {name}"),
                    name,
                    dir: String::new(),
                });
            }
            break;
        }
    }
    for file in ["justfile", "Justfile", ".justfile"] {
        if let Some(text) = read(&root.join(file)) {
            for name in just_recipes(&text) {
                out.push(Script {
                    source: "justfile".into(),
                    command: format!("just {name}"),
                    detail: format!("just {name}"),
                    name,
                    dir: String::new(),
                });
            }
            break;
        }
    }
    for file in ["deno.json", "deno.jsonc"] {
        if let Some(text) = read(&root.join(file)) {
            for (name, body) in object_of(&text, "tasks") {
                out.push(Script {
                    source: file.into(),
                    command: format!("deno task {name}"),
                    name,
                    dir: String::new(),
                    detail: body,
                });
            }
        }
    }
    if let Some(text) = read(&root.join(".vscode/tasks.json")) {
        for (name, command) in vscode_tasks(&text) {
            out.push(Script {
                source: "tasks.json".into(),
                detail: command.clone(),
                name,
                command,
                dir: String::new(),
            });
        }
    }
    out
}

/// The folders (from the root) holding a package.json, three levels down at most.
fn find_packages(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if dir.join("package.json").is_file() {
        let relative = dir
            .strip_prefix(root)
            .unwrap_or(dir)
            .to_string_lossy()
            .replace('\\', "/");
        out.push(relative);
    }
    if depth >= 3 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || SKIP.contains(&name.as_str()) {
            continue;
        }
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            find_packages(root, &entry.path(), depth + 1, out);
        }
    }
}

/// pnpm, yarn, bun or npm, from the lock file at the root.
fn package_runner(root: &Path) -> &'static str {
    if root.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if root.join("yarn.lock").exists() {
        "yarn"
    } else if root.join("bun.lockb").exists() || root.join("bun.lock").exists() {
        "bun"
    } else {
        "npm"
    }
}

/// A JSON(C) object's string values, in the file's order: package.json's `scripts`, deno.json's `tasks`.
fn object_of(text: &str, key: &str) -> Vec<(String, String)> {
    let Ok(Value::Object(file)) = serde_json::from_str::<Value>(&crate::user_settings::strip_jsonc(text)) else {
        return vec![];
    };
    let Some(Value::Object(values)) = file.get(key) else {
        return vec![];
    };
    values
        .iter()
        .filter_map(|(name, value)| match value {
            Value::String(body) => Some((name.clone(), body.clone())),
            // deno.json: `{ "command": "…" }`.
            Value::Object(task) => task.get("command")?.as_str().map(|c| (name.clone(), c.to_owned())),
            _ => None,
        })
        .collect()
}

fn package_scripts(text: &str) -> Vec<(String, String)> {
    object_of(text, "scripts")
}

/// A Makefile's targets: `name:` at the start of a line, without the special ones (`.PHONY`) or patterns (`%.o`).
fn make_targets(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for line in text.lines() {
        let Some((head, rest)) = line.split_once(':') else {
            continue;
        };
        if rest.starts_with('=') || head.starts_with(['.', '\t', ' ', '#']) {
            continue;
        }
        for name in head.split_whitespace() {
            let ok = name.chars().all(|c| c.is_ascii_alphanumeric() || "-_/.".contains(c));
            if ok && !out.iter().any(|n| n == name) {
                out.push(name.to_owned());
            }
        }
    }
    out
}

/// A justfile's recipes: `name args:` at the start of a line, not settings (`set …`) or variables (`a := …`).
fn just_recipes(text: &str) -> Vec<String> {
    let mut out = vec![];
    for line in text.lines() {
        if line.starts_with([' ', '\t', '#', '[', '@']) && !line.starts_with('@') {
            continue;
        }
        let Some((head, rest)) = line.split_once(':') else {
            continue;
        };
        if rest.starts_with('=') || head.starts_with("set ") || head.starts_with("alias ") {
            continue;
        }
        let Some(name) = head.trim_start_matches('@').split_whitespace().next() else {
            continue;
        };
        if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            out.push(name.to_owned());
        }
    }
    out
}

/// `.vscode/tasks.json`'s tasks: their label and the shell command (with its arguments).
fn vscode_tasks(text: &str) -> Vec<(String, String)> {
    let Ok(file) = serde_json::from_str::<Value>(&crate::user_settings::strip_jsonc(text)) else {
        return vec![];
    };
    let Some(tasks) = file.get("tasks").and_then(Value::as_array) else {
        return vec![];
    };
    tasks
        .iter()
        .filter_map(|task| {
            let command = task.get("command")?.as_str()?;
            let args = task
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))
                .unwrap_or_default();
            let label = task.get("label").and_then(Value::as_str).unwrap_or(command);
            let line = if args.is_empty() {
                command.to_owned()
            } else {
                format!("{command} {args}")
            };
            Some((label.to_owned(), line))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_package_scripts_in_order() {
        let text = r#"{ "name": "a", "scripts": { "dev": "vite", "build": "tsc && vite build", "x": 1 } }"#;
        assert_eq!(
            package_scripts(text),
            vec![
                ("dev".into(), "vite".into()),
                ("build".into(), "tsc && vite build".into())
            ]
        );
        assert!(package_scripts("{").is_empty());
    }

    #[test]
    fn reads_make_targets() {
        let text = ".PHONY: build test\nCC := gcc\nbuild: main.o\n\tgcc -o app main.o\n%.o: %.c\ntest lint:\n";
        assert_eq!(make_targets(text), vec!["build", "test", "lint"]);
    }

    #[test]
    fn reads_just_recipes() {
        let text = "set shell := [\"zsh\", \"-c\"]\nversion := \"1\"\n# Builds\nbuild target='x':\n    cargo build\n@test:\n    cargo test\n";
        assert_eq!(just_recipes(text), vec!["build", "test"]);
    }

    #[test]
    fn reads_vscode_tasks() {
        let text = "{\n  // tasks\n  \"version\": \"2.0.0\",\n  \"tasks\": [\n    { \"label\": \"Serve\", \"type\": \"shell\", \"command\": \"pnpm\", \"args\": [\"dev\"] },\n    { \"type\": \"npm\", \"script\": \"x\" },\n  ],\n}";
        assert_eq!(vscode_tasks(text), vec![("Serve".into(), "pnpm dev".into())]);
    }
}
