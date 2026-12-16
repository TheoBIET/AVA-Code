//! Problems in a file, from the linters the project already has, as an editor's language servers would show them:
//! oxlint or ESLint and the TypeScript compiler for JavaScript and TypeScript, Ruff for Python. Each runs from the
//! nearest folder that has it installed, on the file as saved.

use crate::wsl::Command;
use std::path::{Path, PathBuf};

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
    pub(crate) line: u32,
    /// From 1, in characters.
    pub(crate) column: u32,
    end_line: u32,
    end_column: u32,
    /// `error`, `warning` or `info`.
    pub(crate) severity: String,
    pub(crate) message: String,
    /// The linter, and the rule when there is one: `oxlint(no-unused-vars)`.
    pub(crate) source: String,
}

/// A problem and the file it is in, as the linter writes its path: absolute, or from the folder it ran in.
pub(crate) type Found = (String, Diagnostic);

fn alone(found: Vec<Found>) -> Vec<Diagnostic> {
    found.into_iter().map(|(_, diagnostic)| diagnostic).collect()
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

fn text_of(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_string()
}

/// oxlint's `--format=json`; columns are characters from 1, the span's length in bytes (close enough on one line).
pub(crate) fn parse_oxlint(text: &str) -> Option<Vec<Found>> {
    let json = serde_json::from_str::<Value>(text).ok()?;
    let found = json["diagnostics"]
        .as_array()?
        .iter()
        .map(|d| {
            let span = &d["labels"][0]["span"];
            let line = u32_of(&span["line"]);
            let column = u32_of(&span["column"]);
            let length = u32::try_from(span["length"].as_u64().unwrap_or(1)).unwrap_or(1);
            let message = match d["help"].as_str() {
                Some(help) => format!("{}\n{help}", d["message"].as_str().unwrap_or_default()),
                None => d["message"].as_str().unwrap_or_default().to_string(),
            };
            let diagnostic = Diagnostic {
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
            };
            (text_of(&d["filename"]), diagnostic)
        })
        .collect();
    Some(found)
}

/// ESLint's `-f json`; not its word that a file it was given is ignored.
pub(crate) fn parse_eslint(text: &str) -> Option<Vec<Found>> {
    let json = serde_json::from_str::<Value>(text).ok()?;
    let found = json
        .as_array()?
        .iter()
        .flat_map(|f| {
            let path = text_of(&f["filePath"]);
            let messages = f["messages"].as_array().cloned().unwrap_or_default();
            messages.into_iter().map(move |m| (path.clone(), m))
        })
        .filter(|(_, m)| !(m["ruleId"].is_null() && text_of(&m["message"]).starts_with("File ignored")))
        .map(|(path, m)| {
            let line = u32_of(&m["line"]);
            let column = u32_of(&m["column"]);
            let diagnostic = Diagnostic {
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
                message: text_of(&m["message"]),
                source: format!("eslint {}", m["ruleId"].as_str().unwrap_or_default())
                    .trim()
                    .to_string(),
            };
            (path, diagnostic)
        })
        .collect();
    Some(found)
}

/// `tsc --pretty false`: `path(line,col): error TS2322: message`.
pub(crate) fn parse_tsc(text: &str) -> Vec<Found> {
    let mut out: Vec<Found> = vec![];
    for line in text.lines() {
        // Following lines of a long message are indented.
        if line.starts_with(' ') {
            if let Some((_, last)) = out.last_mut() {
                last.message.push('\n');
                last.message.push_str(line.trim());
            }
            continue;
        }
        // The path may have parentheses of its own (a Next.js route group): the position is the last pair before `: `.
        let Some((head, rest)) = line.split_once("): ") else {
            continue;
        };
        let Some((path, position)) = head.rsplit_once('(') else {
            continue;
        };
        let Some((line_no, column)) = position.split_once(',') else {
            continue;
        };
        let (severity, rest) = rest.split_once(' ').unwrap_or(("error", rest));
        let (code, message) = rest.split_once(": ").unwrap_or(("", rest));
        let line_no: u32 = line_no.parse().unwrap_or(1);
        let column: u32 = column.parse().unwrap_or(1);
        let diagnostic = Diagnostic {
            line: line_no,
            column,
            end_line: line_no,
            end_column: column + 1,
            severity: if severity == "error" { "error" } else { "warning" }.into(),
            message: message.to_string(),
            source: format!("typescript {code}").trim().to_string(),
        };
        out.push((path.to_string(), diagnostic));
    }
    out
}

/// tsc's problems in one file: it checks the whole project.
fn tsc_in(text: &str, file: &Path, cwd: &Path) -> Vec<Diagnostic> {
    let relative = file.strip_prefix(cwd).unwrap_or(file);
    let mut found = parse_tsc(text);
    found.retain(|(path, _)| Path::new(path) == relative || Path::new(path) == file);
    alone(found)
}

/// Ruff's `--output-format=json`.
pub(crate) fn parse_ruff(text: &str) -> Option<Vec<Found>> {
    let json = serde_json::from_str::<Value>(text).ok()?;
    let found = json
        .as_array()?
        .iter()
        .map(|d| {
            let diagnostic = Diagnostic {
                line: u32_of(&d["location"]["row"]),
                column: u32_of(&d["location"]["column"]),
                end_line: u32_of(&d["end_location"]["row"]),
                end_column: u32_of(&d["end_location"]["column"]),
                severity: "warning".into(),
                message: text_of(&d["message"]),
                source: format!("ruff {}", d["code"].as_str().unwrap_or_default())
                    .trim()
                    .to_string(),
            };
            (text_of(&d["filename"]), diagnostic)
        })
        .collect();
    Some(found)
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
                        diagnostics.extend(alone(parse_oxlint(&out).unwrap_or_default()));
                    }
                } else if let Some((bin, cwd)) = node_bin(&root, &file, "eslint")
                    && let Some(out) = run(&bin, &["-f", "json", &absolute], &cwd)
                {
                    linters.push("ESLint".to_string());
                    diagnostics.extend(alone(parse_eslint(&out).unwrap_or_default()));
                }
                let typed = matches!(extension.as_str(), "ts" | "tsx" | "mts" | "cts");
                if types
                    && typed
                    && let (Some((bin, _)), Some(cwd)) =
                        (node_bin(&root, &file, "tsc"), nearest(&root, &file, "tsconfig.json"))
                    && let Some(out) = run(&bin, &["--noEmit", "--pretty", "false", "-p", "."], &cwd)
                {
                    linters.push("TypeScript".to_string());
                    diagnostics.extend(tsc_in(&out, &file, &cwd));
                }
            }
            "py" | "pyi" => {
                if let Some(bin) = found("ruff")
                    && let Some(out) = run(&bin, &["check", "--output-format=json", &absolute], &root)
                {
                    linters.push("Ruff".to_string());
                    diagnostics.extend(alone(parse_ruff(&out).unwrap_or_default()));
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
        let (_, d) = &parse_oxlint(text).unwrap()[0];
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
        let list = tsc_in(text, file, cwd);
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].line, list[0].column), (4, 9));
        assert_eq!(list[0].source, "typescript TS2322");
        assert_eq!(list[0].message, "Type 'x' is not 'y'.\nThe detail.");
    }

    #[test]
    fn reads_tsc_paths_with_parentheses() {
        let list = parse_tsc("app/(shop)/page.tsx(3,4): error TS2304: Cannot find name 'f(1): x'.\n");
        assert_eq!(list[0].0, "app/(shop)/page.tsx");
        assert_eq!((list[0].1.line, list[0].1.column), (3, 4));
        assert_eq!(list[0].1.message, "Cannot find name 'f(1): x'.");
    }

    #[test]
    fn eslint_leaves_out_ignored_files() {
        let text = r#"[{"filePath":"/p/a.js","messages":[{"ruleId":null,"severity":1,"message":"File ignored because of a matching ignore pattern."},{"ruleId":"no-undef","severity":2,"message":"'x' is not defined.","line":2,"column":3}]}]"#;
        let list = parse_eslint(text).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].0.as_str(), list[0].1.severity.as_str()), ("/p/a.js", "error"));
    }
}
