//! Formatting a file with the formatter the project already uses, as an editor's "Format Document": oxfmt, Biome or
//! Prettier for the web's languages, rustfmt, Ruff and gofmt. The text goes in on stdin and comes back on stdout, so
//! unsaved changes are formatted too.

use crate::wsl::Command;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use serde::Serialize;
use tauri::State;

use crate::files::{inside, root};
use crate::lint::{found, nearest, node_bin};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Formatted {
    text: String,
    /// The formatter that ran.
    formatter: String,
}

/// A formatter for a file: its name, program, arguments and the folder it runs from.
struct Formatter {
    name: &'static str,
    program: PathBuf,
    args: Vec<String>,
    cwd: PathBuf,
}

const WEB: &[&str] = &[
    "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "json", "jsonc", "css", "scss", "less", "html", "vue",
    "svelte", "md", "mdx", "yaml", "yml", "graphql",
];

fn formatter(root: &Path, file: &Path) -> Option<Formatter> {
    let ext = file.extension()?.to_string_lossy().to_lowercase();
    let name = file.to_string_lossy().into_owned();
    if WEB.contains(&ext.as_str()) {
        let candidates: [(&'static str, Vec<String>); 3] = [
            ("oxfmt", vec![format!("--stdin-filepath={name}")]),
            ("biome", vec!["format".into(), format!("--stdin-file-path={name}")]),
            ("prettier", vec!["--stdin-filepath".into(), name.clone()]),
        ];
        return candidates.into_iter().find_map(|(tool, args)| {
            node_bin(root, file, tool).map(|(program, cwd)| Formatter {
                name: tool,
                program,
                args,
                cwd,
            })
        });
    }
    let cwd = file.parent().unwrap_or(root).to_path_buf();
    match ext.as_str() {
        "rs" => {
            let edition = nearest(root, file, "Cargo.toml")
                .and_then(|dir| std::fs::read_to_string(dir.join("Cargo.toml")).ok())
                .and_then(|toml| edition(&toml))
                .unwrap_or_else(|| "2021".to_owned());
            let program = found("rustfmt")?;
            Some(Formatter {
                name: "rustfmt",
                program,
                args: vec!["--edition".into(), edition],
                cwd,
            })
        }
        "py" | "pyi" => {
            let program = nearest(root, file, ".venv/bin/ruff")
                .map(|d| d.join(".venv/bin/ruff"))
                .or_else(|| found("ruff"))?;
            Some(Formatter {
                name: "ruff",
                program,
                args: vec!["format".into(), "--stdin-filename".into(), name, "-".into()],
                cwd,
            })
        }
        "go" => Some(Formatter {
            name: "gofmt",
            program: found("gofmt")?,
            args: vec![],
            cwd,
        }),
        _ => None,
    }
}

/// `edition = "2024"` in a Cargo.toml (a workspace member's `edition.workspace = true` falls back).
fn edition(toml: &str) -> Option<String> {
    toml.lines().find_map(|line| {
        let value = line
            .trim()
            .strip_prefix("edition")?
            .trim_start()
            .strip_prefix('=')?
            .trim();
        let value = value.trim_matches('"');
        value
            .chars()
            .all(|c| c.is_ascii_digit())
            .then(|| value.to_owned())
            .filter(|v| !v.is_empty())
    })
}

/// Runs the formatter on the text.
fn run(formatter: &Formatter, text: &str) -> Result<String> {
    let mut child = Command::new(&formatter.program)
        .args(&formatter.args)
        .current_dir(&formatter.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run {}: {e}", formatter.name))?;
    let mut stdin = child.stdin.take().ok_or("No input")?;
    let input = text.to_owned();
    let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
    let output = child
        .wait_with_output()
        .map_err(|e| format!("{} failed: {e}", formatter.name))?;
    let _ = writer.join();
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        let first = message
            .lines()
            .filter(|l| !l.trim().is_empty())
            .take(3)
            .collect::<Vec<_>>()
            .join(" ");
        return Err(format!("{} could not format the file: {first}", formatter.name));
    }
    String::from_utf8(output.stdout).map_err(|_| format!("{} gave back text that is not UTF-8.", formatter.name))
}

#[tauri::command]
pub async fn format_file(store: State<'_, Store>, project_id: String, path: String, text: String) -> Result<Formatted> {
    let root = root(&store, &project_id)?;
    let file = inside(&root, &path)?;
    crate::github::blocking(move || {
        let formatter = formatter(&root, &file)
            .ok_or_else(|| format!("No formatter for {path}: add oxfmt, Biome or Prettier, rustfmt, Ruff or gofmt."))?;
        let text = run(&formatter, &text)?;
        Ok(Formatted {
            text,
            formatter: formatter.name.to_owned(),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_edition() {
        assert_eq!(
            edition("[package]\nname = \"a\"\nedition = \"2024\"\n").as_deref(),
            Some("2024")
        );
        assert_eq!(edition("[package]\nedition.workspace = true\n"), None);
    }

    #[test]
    #[ignore = "needs this repository's node_modules"]
    fn formats_with_the_projects_oxfmt() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .canonicalize()
            .unwrap();
        let file = root.join("apps/desktop/src/lib/format.ts");
        let formatter = formatter(&root, &file).unwrap();
        assert_eq!(formatter.name, "oxfmt");
        assert_eq!(run(&formatter, "const a = {b:1}\n").unwrap(), "const a = { b: 1 };\n");
    }
}
