//! The Code tab: reading and saving a file of the project's folder, listing its files for quick open, and searching
//! them, as VS Code does. Git decides what counts (tracked and untracked files, not ignored ones).

use std::fs;
use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Larger files are not opened.
const MAX_SIZE: u64 = 4 * 1024 * 1024;
/// Search stops after this many matching lines.
const MAX_HITS: usize = 2000;
/// Quick open lists at most this many files.
const MAX_FILES: usize = 50_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// `None` for a binary or too large file.
    pub text: Option<String>,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
}

#[tauri::command]
pub async fn read_file(store: State<'_, Store>, project_id: String, path: String) -> Result<FileContent> {
    let file = inside(&root(&store, &project_id)?, &path)?;
    crate::github::blocking(move || {
        let size = fs::metadata(&file)
            .map_err(|e| format!("Could not read {path}: {e}"))?
            .len();
        if size > MAX_SIZE {
            return Ok(FileContent {
                text: None,
                size,
                binary: false,
                too_large: true,
            });
        }
        let bytes = fs::read(&file).map_err(|e| format!("Could not read {path}: {e}"))?;
        let binary = bytes.iter().take(8000).any(|&b| b == 0);
        let text = if binary {
            None
        } else {
            Some(String::from_utf8_lossy(&bytes).into_owned())
        };
        Ok(FileContent {
            text,
            size,
            binary,
            too_large: false,
        })
    })
    .await
}

/// An image of the project's folder as a `data:` URL, for the Markdown preview.
#[tauri::command]
pub async fn read_image(store: State<'_, Store>, project_id: String, path: String) -> Result<String> {
    use base64::Engine;
    let file = inside(&root(&store, &project_id)?, &path)?;
    crate::github::blocking(move || {
        let size = fs::metadata(&file)
            .map_err(|e| format!("Could not read {path}: {e}"))?
            .len();
        if size > 2 * MAX_SIZE {
            return Err(format!("{path} is too large to show."));
        }
        let bytes = fs::read(&file).map_err(|e| format!("Could not read {path}: {e}"))?;
        let mime = crate::website::sniff(&bytes).ok_or_else(|| format!("{path} is not an image."))?;
        Ok(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))
    })
    .await
}

/// Saves the file; it must already exist (the explorer creates nothing).
#[tauri::command]
pub async fn write_file(store: State<'_, Store>, project_id: String, path: String, text: String) -> Result<()> {
    let file = inside(&root(&store, &project_id)?, &path)?;
    if !file.is_file() {
        return Err(format!("{path} does not exist anymore."));
    }
    fs::write(&file, text).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Every file git would show, tracked or new, relative to the folder; outside a repository, a walk that skips the
/// usual heavy folders.
#[tauri::command]
pub async fn list_files(store: State<'_, Store>, project_id: String) -> Result<Vec<String>> {
    let root = root(&store, &project_id)?;
    crate::github::blocking(move || {
        let output = git(&root)
            .args(["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
            .output();
        if let Some(output) = output.ok().filter(|o| o.status.success()) {
            let mut files: Vec<String> = String::from_utf8_lossy(&output.stdout)
                .split('\0')
                .filter(|p| !p.is_empty())
                .take(MAX_FILES)
                .map(str::to_owned)
                .collect();
            files.sort();
            files.dedup();
            return Ok(files);
        }
        let mut files = Vec::new();
        walk(&root, &root, &mut files);
        files.sort();
        Ok(files)
    })
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    query: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    whole_word: bool,
    #[serde(default)]
    regex: bool,
    /// Glob patterns the files must match, such as `src/**` or `*.ts`; empty for all.
    #[serde(default)]
    include: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    /// From 1.
    pub line: u32,
    /// From 1, in characters.
    pub column: u32,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// More lines matched than were returned.
    pub truncated: bool,
}

/// Searches the files' text with `git grep` (tracked and new files, ignored ones left out), like VS Code's search.
#[tauri::command]
pub async fn search_text(store: State<'_, Store>, project_id: String, options: SearchOptions) -> Result<SearchResult> {
    let root = root(&store, &project_id)?;
    if options.query.is_empty() {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    }
    crate::github::blocking(move || {
        let repository = git(&root)
            .args(["rev-parse", "--is-inside-work-tree"])
            .output()
            .is_ok_and(|o| o.status.success());
        let mut command = git(&root);
        command.args(["grep", "-n", "--column", "-I", "--no-color", "--full-name"]);
        command.arg(if repository { "--untracked" } else { "--no-index" });
        if !options.case_sensitive {
            command.arg("-i");
        }
        if options.whole_word {
            command.arg("-w");
        }
        command.arg(if options.regex { "-E" } else { "-F" });
        command.arg("-e").arg(&options.query).arg("--");
        for pattern in options.include.iter().filter(|p| !p.trim().is_empty()) {
            command.arg(pathspec(pattern.trim()));
        }
        let output = command.output().map_err(|e| format!("git did not run: {e}"))?;
        // 1 means no match.
        if !output.status.success() && output.status.code() != Some(1) {
            let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(if message.is_empty() {
                "The search failed.".to_owned()
            } else {
                message
            });
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let mut hits = Vec::new();
        let mut truncated = false;
        for line in text.lines() {
            if hits.len() == MAX_HITS {
                truncated = true;
                break;
            }
            if let Some(hit) = parse_hit(line) {
                hits.push(hit);
            }
        }
        Ok(SearchResult { hits, truncated })
    })
    .await
}

/// `path:line:column:text`.
fn parse_hit(line: &str) -> Option<SearchHit> {
    let mut parts = line.splitn(4, ':');
    let path = parts.next()?.to_owned();
    let line_number = parts.next()?.parse().ok()?;
    let column_bytes: usize = parts.next()?.parse().ok()?;
    let text = parts.next()?;
    // git counts bytes from 1; the editor counts characters.
    let column = text
        .char_indices()
        .take_while(|(i, _)| *i < column_bytes.saturating_sub(1))
        .count() as u32
        + 1;
    Some(SearchHit {
        path,
        line: line_number,
        column,
        text: text.chars().take(400).collect(),
    })
}

/// A glob as VS Code reads it: `*.ts` anywhere, `src/` below src.
fn pathspec(glob: &str) -> String {
    let glob = glob.trim_start_matches("./");
    if glob.ends_with('/') {
        format!(":(glob){glob}**")
    } else if glob.contains('/') {
        format!(":(glob){glob}")
    } else {
        format!(":(glob)**/{glob}")
    }
}

fn git(root: &Path) -> Command {
    let program = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let mut command = Command::new(program);
    command.arg("-C").arg(root);
    command
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if !matches!(
                name.as_str(),
                ".git" | "node_modules" | "target" | "dist" | "build" | ".next"
            ) {
                walk(root, &path, out);
            }
        } else if let Ok(relative) = path.strip_prefix(root) {
            out.push(relative.to_string_lossy().into_owned());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_git_grep_lines() {
        let hit = parse_hit("src/é.ts:12:9:const é = find(x);").unwrap();
        assert_eq!(hit.path, "src/é.ts");
        assert_eq!(hit.line, 12);
        // `find` starts at byte 9 but character 8: `é` takes two bytes.
        assert_eq!(hit.column, 8);
        assert_eq!(hit.text, "const é = find(x);");
        assert!(parse_hit("binary file matches").is_none());
    }

    #[test]
    fn reads_globs_like_vscode() {
        assert_eq!(pathspec("*.ts"), ":(glob)**/*.ts");
        assert_eq!(pathspec("src/"), ":(glob)src/**");
        assert_eq!(pathspec("./src/**/*.rs"), ":(glob)src/**/*.rs");
    }
}
