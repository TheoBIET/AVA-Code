//! The vault's tools, `ava-memory` among AVA's MCP servers (ava_mcp.rs): list, search, read and write the notes of the
//! agents' shared Obsidian vault (memory.rs). Paths are the vault's own, `projects/<slug>/notes/x.md`; a note never
//! leaves it. An agent launched in a project lists and searches that project's folder unless it names another.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::board::Caller;
use crate::store::Store;

/// The vault's tools start with it: their calls go here.
pub const PREFIX: &str = "memory_";

/// The most notes a list returns, and hits a search does.
const LIST_LIMIT: usize = 200;
const SEARCH_LIMIT: usize = 40;

pub fn tools() -> Vec<Value> {
    let folder = json!({
        "type": "string",
        "description": "A folder of the vault, e.g. `shared` or `projects/<slug>`; `.` for the whole vault. Default: \
            your project's folder, or the whole vault outside a project.",
    });
    let path = json!({
        "type": "string",
        "description": "The note's path in the vault, e.g. `projects/<slug>/notes/database.md`.",
    });
    vec![
        json!({
            "name": "memory_list",
            "description": "The notes of a folder of the agents' shared vault, newest first: path, title and when it \
                changed (seconds since the epoch).",
            "inputSchema": { "type": "object", "properties": { "folder": folder } },
        }),
        json!({
            "name": "memory_search",
            "description": "Searches the vault's notes for a text (any case): each hit as `path:line: text`. Search \
                before large work, and before writing a note that may exist already.",
            "inputSchema": {
                "type": "object",
                "properties": { "query": { "type": "string" }, "folder": folder },
                "required": ["query"],
            },
        }),
        json!({
            "name": "memory_read",
            "description": "A note of the vault, in full (Markdown with its YAML properties).",
            "inputSchema": { "type": "object", "properties": { "path": path }, "required": ["path"] },
        }),
        json!({
            "name": "memory_write",
            "description": "Writes a note of the vault (Markdown), made with its folders when new, or adds to its end \
                with `append` (a log line). Follow the vault's AGENTS.md: where a note goes, its properties, English.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": path,
                    "text": { "type": "string", "description": "Markdown." },
                    "append": { "type": "boolean", "description": "Add to the note's end rather than replace it." },
                },
                "required": ["path", "text"],
            },
        }),
    ]
}

pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<String, String> {
    let vault = app
        .try_state::<crate::user_settings::SettingsPath>()
        .and_then(|s| crate::memory::vault(&s.0))
        .ok_or("The memory has no vault yet: the user sets one in AVA, in a project's Memory view.")?;
    let own = caller.project.as_deref().and_then(|id| {
        app.state::<Store>()
            .read(|d| d.projects.iter().find(|p| p.id == id).map(|p| p.name.clone()))
    });
    run(name, args, &vault, own.as_deref())
}

/// A tool's call on `vault`; `project` is the name of the caller's project, whose folder lists and searches default to.
fn run(name: &str, args: &Value, vault: &Path, project: Option<&str>) -> Result<String, String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str);
    let folder = || -> Result<PathBuf, String> {
        match text("folder").map(str::trim).filter(|f| !f.is_empty()) {
            Some(".") => Ok(vault.to_path_buf()),
            Some(folder) => inside(vault, folder),
            None => Ok(project.map_or_else(
                || vault.to_path_buf(),
                |name| vault.join("projects").join(crate::memory::slug(name)),
            )),
        }
    };
    match name {
        "memory_list" => {
            let mut notes = Vec::new();
            crate::memory::collect(vault, &folder()?, &mut notes);
            notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
            notes.truncate(LIST_LIMIT);
            serde_json::to_string_pretty(&notes).map_err(|e| e.to_string())
        }
        "memory_search" => {
            let query = text("query")
                .map(str::trim)
                .filter(|q| !q.is_empty())
                .ok_or("Give a query.")?;
            let needle = query.to_lowercase();
            let mut notes = Vec::new();
            crate::memory::collect(vault, &folder()?, &mut notes);
            notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
            let mut hits = Vec::new();
            'notes: for note in notes {
                let Ok(body) = fs::read_to_string(vault.join(&note.path)) else {
                    continue;
                };
                if note.path.to_lowercase().contains(&needle) {
                    hits.push(format!("{}:0: (its path)", note.path));
                }
                for (i, line) in body.lines().enumerate() {
                    if hits.len() >= SEARCH_LIMIT {
                        break 'notes;
                    }
                    if line.to_lowercase().contains(&needle) {
                        let line: String = line.trim().chars().take(200).collect();
                        hits.push(format!("{}:{}: {line}", note.path, i + 1));
                    }
                }
            }
            Ok(if hits.is_empty() {
                format!("Nothing in the vault says \"{query}\".")
            } else {
                hits.join("\n")
            })
        }
        "memory_read" => {
            let path = text("path").ok_or("Give the note's path.")?;
            let file = note(vault, path)?;
            fs::read_to_string(&file).map_err(|e| format!("could not read {path}: {e}"))
        }
        "memory_write" => {
            let path = text("path").ok_or("Give the note's path.")?;
            let body = text("text").ok_or("Give the note's text.")?;
            let file = note(vault, path)?;
            let append = args.get("append").and_then(Value::as_bool).unwrap_or(false);
            let whole = match fs::read_to_string(&file) {
                Ok(before) if append => {
                    let sep = if before.is_empty() || before.ends_with('\n') {
                        ""
                    } else {
                        "\n"
                    };
                    format!("{before}{sep}{body}\n")
                }
                _ => body.to_owned(),
            };
            crate::memory::write_text(&file, path, &whole)?;
            Ok(format!("Saved {path}."))
        }
        _ => Err(format!("{name} is not a tool of ava-memory.")),
    }
}

/// Whether a path of the vault goes through a hidden folder or file (`.git`, `.obsidian`): none is a note.
fn hidden(path: &Path) -> bool {
    path.components()
        .any(|c| matches!(c, Component::Normal(name) if name.to_string_lossy().starts_with('.')))
}

/// A folder of the vault, checked to stay inside it, out of its hidden folders.
fn inside(vault: &Path, folder: &str) -> Result<PathBuf, String> {
    let relative = Path::new(folder.trim_end_matches('/'));
    if relative.components().any(|c| !matches!(c, Component::Normal(_))) || hidden(relative) {
        return Err("This folder is outside the vault.".into());
    }
    Ok(vault.join(relative))
}

/// A note of the vault, checked to stay inside it, out of its hidden folders (Git's, Obsidian's settings).
fn note(vault: &Path, path: &str) -> Result<PathBuf, String> {
    if hidden(Path::new(path)) {
        return Err("This note is outside the memory.".into());
    }
    crate::memory::note_path(vault, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-memory-mcp-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("projects/halden/notes")).unwrap();
        fs::create_dir_all(dir.join("shared")).unwrap();
        fs::write(dir.join("projects/halden/notes/db.md"), "# DB\nWe use Postgres 17.\n").unwrap();
        fs::write(dir.join("shared/MEMORY.md"), "# Shared\nEnglish everywhere.\n").unwrap();
        dir
    }

    #[test]
    fn lists_and_searches_the_project_folder_by_default() {
        let dir = vault();
        let listed = run("memory_list", &json!({}), &dir, Some("Halden")).unwrap();
        assert!(listed.contains("projects/halden/notes/db.md"), "{listed}");
        assert!(!listed.contains("shared/MEMORY.md"));
        let all = run("memory_list", &json!({ "folder": "." }), &dir, Some("Halden")).unwrap();
        assert!(all.contains("shared/MEMORY.md"));
        let hits = run("memory_search", &json!({ "query": "postgres" }), &dir, Some("Halden")).unwrap();
        assert_eq!(hits, "projects/halden/notes/db.md:2: We use Postgres 17.");
        let none = run("memory_search", &json!({ "query": "english" }), &dir, Some("Halden")).unwrap();
        assert!(none.starts_with("Nothing"));
        let shared = run(
            "memory_search",
            &json!({ "query": "english", "folder": "shared" }),
            &dir,
            None,
        )
        .unwrap();
        assert_eq!(shared, "shared/MEMORY.md:2: English everywhere.");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_writes_and_appends_inside_the_vault_only() {
        let dir = vault();
        let path = "projects/halden/log/2026-12-16.md";
        run("memory_write", &json!({ "path": path, "text": "- one" }), &dir, None).unwrap();
        run(
            "memory_write",
            &json!({ "path": path, "text": "- two", "append": true }),
            &dir,
            None,
        )
        .unwrap();
        assert_eq!(
            run("memory_read", &json!({ "path": path }), &dir, None).unwrap(),
            "- one\n- two\n"
        );
        for bad in [
            "../x.md",
            "/etc/x.md",
            "notes/x.txt",
            ".git/x.md",
            ".obsidian/workspace.md",
        ] {
            assert!(
                run("memory_write", &json!({ "path": bad, "text": "x" }), &dir, None).is_err(),
                "{bad}"
            );
        }
        assert!(run("memory_list", &json!({ "folder": "../" }), &dir, None).is_err());
        assert!(run("memory_list", &json!({ "folder": ".git" }), &dir, None).is_err());
        assert!(run("memory_read", &json!({ "path": ".obsidian/x.md" }), &dir, None).is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
