//! A project's memory: a folder of one Obsidian vault shared by every project (`Projects/<name>/`), plain Markdown
//! that the person reads in Obsidian and agents read and write as files. AVA lays the vault and each project's folder
//! out, with the rules agents follow (AGENTS.md), and reads and writes the notes.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const VAULT_RULES: &str = "# How agents use this vault

This is a shared memory for people and agents. Each project has a folder in `Projects/`.

1. Read `Projects/<project>/index.md` first; search further only when needed.
2. Write only inside the folder of the project you work on.
3. Add what happened to `log.md`, at the end, as `## [YYYY-MM-DD] kind | title` (kind: decision, change, finding,
   question). Never rewrite past entries.
4. Record real decisions in `decisions/YYYY-MM-DD-<slug>.md` (context, decision, consequences) and link them from
   `index.md`.
5. Update a note rather than create a new one. Keep notes short. Link with `[[wikilinks]]`.
6. Do not copy code or facts the repository already holds: link to them. Never put secrets here. Never delete.
";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// From the project's folder, e.g. `decisions/2026-12-09-db.md`.
    pub path: String,
    pub title: String,
    /// Seconds since the epoch.
    pub modified: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMemory {
    /// The project's folder, absolute.
    pub folder: String,
    pub notes: Vec<Note>,
}

/// Asks for the vault's folder (an Obsidian vault, or an empty folder to make one); `None` when cancelled.
#[tauri::command]
pub async fn pick_vault() -> Result<Option<String>> {
    let start = crate::agents::home().join("Documents");
    crate::github::blocking(move || Ok(crate::folders::choose_folder(&start))).await
}

/// The project's folder name in the vault: its name, without what file systems refuse.
fn folder_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim().trim_matches('.').to_owned();
    if clean.is_empty() { "Project".to_owned() } else { clean }
}

fn project_folder(store: &Store, vault: &Path, project_id: &str) -> Result<(PathBuf, String)> {
    let name = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).map(|p| p.name.clone()))
        .ok_or("This project is gone.")?;
    Ok((vault.join("Projects").join(folder_name(&name)), name))
}

/// Lays out the vault (rules, index) and the project's folder (index, log, decisions) when missing, then lists the
/// project's notes, newest first.
#[tauri::command]
pub async fn project_memory(store: State<'_, Store>, project_id: String, vault: String) -> Result<ProjectMemory> {
    let vault = PathBuf::from(&vault);
    if !vault.is_absolute() {
        return Err("Pick the vault's folder.".into());
    }
    let (folder, name) = project_folder(&store, &vault, &project_id)?;
    crate::github::blocking(move || {
        let write_new = |path: &Path, text: &str| -> Result<()> {
            if !path.exists() {
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::write(path, text).map_err(|e| e.to_string())?;
            }
            Ok(())
        };
        write_new(&vault.join("AGENTS.md"), VAULT_RULES)?;
        write_new(&vault.join("CLAUDE.md"), "@AGENTS.md\n")?;
        write_new(&vault.join("index.md"), "# Index\n\nOne line per project.\n")?;
        let dir = folder_name(&name);
        if !folder.exists() {
            let index = vault.join("index.md");
            let mut text = fs::read_to_string(&index).unwrap_or_default();
            text.push_str(&format!("\n- [[Projects/{dir}/index|{name}]]\n"));
            fs::write(&index, text).map_err(|e| e.to_string())?;
        }
        write_new(
            &folder.join("index.md"),
            &format!(
                "---\ntype: project\nproject: {name}\n---\n\n# {name}\n\nWhat the project is, the current focus and the \
                 key facts. Decisions are in `decisions/`, what happened in [[log]].\n"
            ),
        )?;
        write_new(&folder.join("log.md"), &format!("# {name}: log\n"))?;
        fs::create_dir_all(folder.join("decisions")).map_err(|e| e.to_string())?;
        let mut notes = Vec::new();
        collect(&folder, &folder, &mut notes);
        notes.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(ProjectMemory { folder: folder.to_string_lossy().into_owned(), notes })
    })
    .await
}

fn collect(root: &Path, dir: &Path, notes: &mut Vec<Note>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect(root, &path, notes);
        } else if name.ends_with(".md") {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().into_owned();
            notes.push(Note {
                title: name.trim_end_matches(".md").to_owned(),
                path: relative,
                modified,
            });
        }
    }
}

/// A note of the project's folder, checked to stay inside it.
fn note_path(folder: &Path, path: &str) -> Result<PathBuf> {
    let relative = Path::new(path);
    if relative.components().any(|c| !matches!(c, Component::Normal(_))) || !path.ends_with(".md") {
        return Err("This note is outside the project's memory.".into());
    }
    Ok(folder.join(relative))
}

#[tauri::command]
pub async fn read_note(store: State<'_, Store>, project_id: String, vault: String, path: String) -> Result<String> {
    let (folder, _) = project_folder(&store, Path::new(&vault), &project_id)?;
    let file = note_path(&folder, &path)?;
    fs::read_to_string(&file).map_err(|e| format!("could not read {path}: {e}"))
}

#[tauri::command]
pub async fn write_note(
    store: State<'_, Store>,
    project_id: String,
    vault: String,
    path: String,
    text: String,
) -> Result<()> {
    let (folder, _) = project_folder(&store, Path::new(&vault), &project_id)?;
    let file = note_path(&folder, &path)?;
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&file, text).map_err(|e| format!("could not save {path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_notes_inside_the_project() {
        let folder = Path::new("/vault/Projects/Shop");
        assert!(note_path(folder, "decisions/2026-db.md").is_ok());
        assert!(note_path(folder, "../Other/index.md").is_err());
        assert!(note_path(folder, "/etc/passwd.md").is_err());
        assert!(note_path(folder, "script.sh").is_err());
        assert_eq!(folder_name("Shop: web/app"), "Shop- web-app");
        assert_eq!(folder_name("  "), "Project");
    }
}
