//! Problems in a file, from the linters the project already has, as an editor's language servers would show them:
//! oxlint or ESLint and the TypeScript compiler for JavaScript and TypeScript, Ruff for Python. Each runs from the
//! nearest folder that has it installed, on the file as saved.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// From 1.
    line: u32,
    /// From 1, in characters.
    column: u32,
    end_line: u32,
    end_column: u32,
    /// `error`, `warning` or `info`.
    severity: String,
    message: String,
    /// The linter, and the rule when there is one: `oxlint(no-unused-vars)`.
    source: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LintResult {
    /// The linters that ran.
    linters: Vec<String>,
    diagnostics: Vec<Diagnostic>,
}

/// The nearest `node_modules/.bin/<name>` from the file's folder up to the project's folder, and where it lives.
pub(crate) fn node_bin(root: &Path, file: &Path, name: &str) -> Option<(PathBuf, PathBuf)> {
    let mut dir = file.parent()?;
    loop {
        let bin = dir.join("node_modules/.bin").join(name);
        if bin.exists() {
            return Some((bin, dir.to_path_buf()));
        }
        if dir == root {
            return None;
        }
        dir = dir.parent()?;
    }
}

pub(crate) fn nearest(root: &Path, file: &Path, name: &str) -> Option<PathBuf> {
    let mut dir = file.parent()?;
    loop {
        if dir.join(name).exists() {
            return Some(dir.to_path_buf());
        }
        if dir == root {
            return None;
        }
        dir = dir.parent()?;
    }
}

pub(crate) fn found(name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    [
        home.join(".local/bin"),
        home.join(".cargo/bin"),
        "/opt/homebrew/bin".into(),
        "/usr/local/bin".into(),
    ]
    .into_iter()
    .map(|dir| dir.join(name))
    .find(|p| p.exists())
}

fn run(program: &Path, args: &[&str], cwd: &Path) -> Option<String> {
    let output = Command::new(program).args(args).current_dir(cwd).output().ok()?;
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn u32_of(value: &Value) -> u32 {
    value.as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(1).max(1)
}

/// oxlint's `--format=json`; columns are characters from 1, the span's length in bytes (close enough on one line).
fn parse_oxlint(text: &str) -> Vec<Diagnostic> {
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return vec![];
    };
    let Some(list) = json["diagnostics"].as_array() else {
        return vec![];
    };
    list.iter()
        .map(|d| {
            let span = &d["labels"][0]["span"];
            let line = u32_of(&span["line"]);
            let column = u32_of(&span["column"]);
            let length = u32::try_from(span["length"].as_u64().unwrap_or(1)).unwrap_or(1);
            let message = match d["help"].as_str() {
                Some(help) => format!("{}\n{help}", d["message"].as_str().unwrap_or_default()),
                None => d["message"].as_str().unwrap_or_default().to_string(),
            };
            Diagnostic {
                line,
                column,
                end_line: line,
                end_column: column + length.max(1),
                severity: match d["severity"].as_str() {
                    Some("error") => "error",
                    Some("warning") => "warning",
                    _ => "info",
                }
                .into(),
                message,
                source: format!("oxlint {}", d["code"].as_str().unwrap_or_default())
                    .trim()
                    .to_string(),
            }
        })
        .collect()
}

/// ESLint's `-f json`.
fn parse_eslint(text: &str) -> Vec<Diagnostic> {
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return vec![];
    };
    let Some(files) = json.as_array() else { return vec![] };
    files
        .iter()
        .flat_map(|f| f["messages"].as_array().cloned().unwrap_or_default())
        .map(|m| {
            let line = u32_of(&m["line"]);
            let column = u32_of(&m["column"]);
            Diagnostic {
                line,
                column,
                end_line: m["endLine"].as_u64().map_or(line, |_| u32_of(&m["endLine"])),
                end_column: m["endColumn"].as_u64().map_or(column + 1, |_| u32_of(&m["endColumn"])),
                severity: if m["severity"].as_u64() == Some(2) {
                    "error"
                } else {
                    "warning"
                }
                .into(),
                message: m["message"].as_str().unwrap_or_default().to_string(),
                source: format!("eslint {}", m["ruleId"].as_str().unwrap_or_default())
                    .trim()
                    .to_string(),
            }
        })
        .collect()
}

/// `tsc --pretty false`: `path(line,col): error TS2322: message`, kept for the one file.
fn parse_tsc(text: &str, file: &Path, cwd: &Path) -> Vec<Diagnostic> {
    let relative = file.strip_prefix(cwd).unwrap_or(file).to_string_lossy().to_string();
    let mut out: Vec<Diagnostic> = vec![];
    for line in text.lines() {
        // Following lines of a long message are indented.
        if line.starts_with(' ') {
            if let Some(last) = out.last_mut() {
                last.message.push('\n');
                last.message.push_str(line.trim());
            }
            continue;
        }
        let Some((path, rest)) = line.split_once('(') else {
            continue;
        };
        if path != relative && Path::new(path) != file {
            // Not this file: a later indented line must not join the last diagnostic.
            out.push(Diagnostic {
                line: 0,
                column: 0,
                end_line: 0,
                end_column: 0,
                severity: String::new(),
                message: String::new(),
                source: String::new(),
            });
            continue;
        }
        let Some((position, rest)) = rest.split_once("): ") else {
            continue;
        };
        let Some((line_no, column)) = position.split_once(',') else {
            continue;
        };
        let (severity, rest) = rest.split_once(' ').unwrap_or(("error", rest));
        let (code, message) = rest.split_once(": ").unwrap_or(("", rest));
        let line_no: u32 = line_no.parse().unwrap_or(1);
        let column: u32 = column.parse().unwrap_or(1);
        out.push(Diagnostic {
            line: line_no,
            column,
            end_line: line_no,
            end_column: column + 1,
            severity: if severity == "error" { "error" } else { "warning" }.into(),
            message: message.to_string(),
            source: format!("typescript {code}").trim().to_string(),
        });
    }
    out.retain(|d| d.line > 0);
    out
}

/// Ruff's `--output-format=json`.
fn parse_ruff(text: &str) -> Vec<Diagnostic> {
    let Ok(json) = serde_json::from_str::<Value>(text) else {
        return vec![];
    };
    let Some(list) = json.as_array() else { return vec![] };
    list.iter()
        .map(|d| Diagnostic {
            line: u32_of(&d["location"]["row"]),
            column: u32_of(&d["location"]["column"]),
            end_line: u32_of(&d["end_location"]["row"]),
            end_column: u32_of(&d["end_location"]["column"]),
            severity: "warning".into(),
            message: d["message"].as_str().unwrap_or_default().to_string(),
            source: format!("ruff {}", d["code"].as_str().unwrap_or_default())
                .trim()
                .to_string(),
        })
        .collect()
}

/// The problems in one file. `types` adds the TypeScript compiler, slower: it checks the whole project.
#[tauri::command]
pub async fn lint_file(store: State<'_, Store>, project_id: String, path: String, types: bool) -> Result<LintResult> {
    let root = root(&store, &project_id)?;
    let file = inside(&root, &path)?;
    crate::github::blocking(move || {
        let extension = file
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let absolute = file.to_string_lossy().to_string();
        let mut linters = vec![];
        let mut diagnostics = vec![];
        match extension.as_str() {
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" | "vue" | "svelte" => {
                if let Some((bin, cwd)) = node_bin(&root, &file, "oxlint") {
                    if let Some(out) = run(&bin, &["--format=json", &absolute], &cwd) {
                        linters.push("oxlint".to_string());
                        diagnostics.extend(parse_oxlint(&out));
                    }
                } else if let Some((bin, cwd)) = node_bin(&root, &file, "eslint")
                    && let Some(out) = run(&bin, &["-f", "json", &absolute], &cwd)
                {
                    linters.push("ESLint".to_string());
                    diagnostics.extend(parse_eslint(&out));
                }
                let typed = matches!(extension.as_str(), "ts" | "tsx" | "mts" | "cts");
                if types
                    && typed
                    && let (Some((bin, _)), Some(cwd)) =
                        (node_bin(&root, &file, "tsc"), nearest(&root, &file, "tsconfig.json"))
                    && let Some(out) = run(&bin, &["--noEmit", "--pretty", "false", "-p", "."], &cwd)
                {
                    linters.push("TypeScript".to_string());
                    diagnostics.extend(parse_tsc(&out, &file, &cwd));
                }
            }
            "py" | "pyi" => {
                if let Some(bin) = found("ruff")
                    && let Some(out) = run(&bin, &["check", "--output-format=json", &absolute], &root)
                {
                    linters.push("Ruff".to_string());
                    diagnostics.extend(parse_ruff(&out));
                }
            }
            _ => {}
        }
        Ok(LintResult { linters, diagnostics })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_oxlint() {
        let text = r#"{ "diagnostics": [{"message": "Unused","code": "eslint(no-unused-vars)","severity": "error","help": "Remove it","labels": [{"span": {"offset": 6,"length": 1,"line": 3,"column": 7}}]}]}"#;
        let d = &parse_oxlint(text)[0];
        assert_eq!((d.line, d.column, d.end_column), (3, 7, 8));
        assert_eq!(d.severity, "error");
        assert_eq!(d.source, "oxlint eslint(no-unused-vars)");
        assert_eq!(d.message, "Unused\nRemove it");
    }

    #[test]
    fn reads_tsc_for_one_file() {
        let cwd = Path::new("/p");
        let file = Path::new("/p/src/a.ts");
        let text = "src/b.ts(1,1): error TS1: other\n  more about b\nsrc/a.ts(4,9): error TS2322: Type 'x' is not 'y'.\n  The detail.\n";
        let list = parse_tsc(text, file, cwd);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].line, list[0].column), (4, 9));
        assert_eq!(list[0].source, "typescript TS2322");
        assert_eq!(list[0].message, "Type 'x' is not 'y'.\nThe detail.");
    }
}
