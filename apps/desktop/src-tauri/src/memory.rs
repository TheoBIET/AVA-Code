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

/// What Claude Code is told about the project's memory, with the folder it may read and write: `None` without a vault
/// or before the project's folder exists in it. `claude_json` is the account's `.claude.json`, where the vault is
/// marked as trusted so Claude Code does not ask about the folder at every launch.
pub(crate) fn agent_args(
    store: &Store,
    settings: &PathBuf,
    project_id: &str,
    claude_json: &Path,
) -> Option<Vec<String>> {
    let vault = crate::user_settings::value(settings, "memory.vault")?;
    let vault = PathBuf::from(vault.as_str()?);
    let (folder, name) = project_folder(store, &vault, project_id).ok()?;
    if !folder.is_dir() {
        return None;
    }
    trust_folder(claude_json, &vault);
    let folder = folder.display().to_string();
    let prompt = format!(
        "The project {name} has a memory in an Obsidian vault: {folder} (index.md, log.md, decisions/). Read index.md \
         before large work. When you take a decision worth remembering, write it in decisions/ and add a dated line to \
         log.md. The vault's rules are in {}/AGENTS.md.",
        vault.display()
    );
    Some(vec![
        "--add-dir".into(),
        folder,
        "--append-system-prompt".into(),
        prompt,
    ])
}

/// Marks a folder as trusted in Claude Code's `.claude.json`, as answering yes to its trust prompt there would: trust
/// covers the folders inside it, such as the project's folder in the vault. Leaves the file alone when it is missing,
/// unreadable or already says so; Claude Code writes the file too, so it is written only when something changes.
fn trust_folder(claude_json: &Path, folder: &Path) {
    let Ok(text) = fs::read_to_string(claude_json) else {
        return;
    };
    let Some(json) = trusted(&text, &folder.display().to_string()) else {
        return;
    };
    let temporary = claude_json.with_extension("json.ava");
    if fs::write(&temporary, json).is_ok() && fs::rename(&temporary, claude_json).is_err() {
        let _ = fs::remove_file(&temporary);
    }
}

/// `.claude.json` with the folder trusted, `None` when it already is or the text is not a JSON object.
fn trusted(text: &str, folder: &str) -> Option<String> {
    let mut json: serde_json::Value = serde_json::from_str(text).ok()?;
    let projects = json
        .as_object_mut()?
        .entry("projects")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    let project = projects
        .entry(folder)
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    if project.get("hasTrustDialogAccepted") == Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    project.insert("hasTrustDialogAccepted".into(), true.into());
    serde_json::to_string_pretty(&json).ok()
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
        notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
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

/// The vault as a git repository: its GitHub remote, and what is not synced yet.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSync {
    /// Whether the vault is a git repository yet.
    pub git: bool,
    pub remote: Option<String>,
    pub changes: usize,
    pub ahead: usize,
    pub behind: usize,
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        let said = String::from_utf8_lossy(&out.stderr);
        Err(said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("git failed")
            .trim()
            .to_owned())
    }
}

fn sync_status(vault: &Path) -> VaultSync {
    if !vault.join(".git").exists() {
        return VaultSync {
            git: false,
            remote: None,
            changes: 0,
            ahead: 0,
            behind: 0,
        };
    }
    let changes = git(vault, &["status", "--porcelain"])
        .map(|s| s.lines().count())
        .unwrap_or(0);
    let remote = git(vault, &["remote", "get-url", "origin"])
        .ok()
        .filter(|r| !r.is_empty());
    let counts = git(vault, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]).unwrap_or_default();
    let mut counts = counts.split_whitespace().map(|n| n.parse().unwrap_or(0));
    let behind = counts.next().unwrap_or(0);
    let ahead = counts.next().unwrap_or(0);
    VaultSync {
        git: true,
        remote,
        changes,
        ahead,
        behind,
    }
}

/// Saves every change as a commit.
fn commit_all(vault: &Path) -> Result<()> {
    git(vault, &["add", "-A"])?;
    if !git(vault, &["status", "--porcelain"])?.is_empty() {
        git(vault, &["commit", "-q", "-m", "📝 update the notes"])?;
    }
    Ok(())
}

#[tauri::command]
pub fn vault_sync_status(vault: String) -> VaultSync {
    sync_status(Path::new(&vault))
}

/// Commits the notes, takes the other Macs' changes, and pushes.
#[tauri::command]
pub async fn vault_sync(vault: String) -> Result<VaultSync> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = Path::new(&vault);
        commit_all(vault)?;
        git(vault, &["pull", "-q", "--rebase", "--autostash"])?;
        git(vault, &["push", "-q"])?;
        Ok(sync_status(vault))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Makes the vault a private GitHub repository of the signed-in account, through the GitHub CLI.
#[tauri::command]
pub async fn vault_publish(vault: String, name: String) -> Result<VaultSync> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = Path::new(&vault);
        let name = name.trim();
        if name.is_empty() || name.contains(char::is_whitespace) {
            return Err("A repository name has no spaces.".into());
        }
        if !vault.join(".git").exists() {
            git(vault, &["init", "-q", "-b", "main"])?;
        }
        let ignore = vault.join(".gitignore");
        if !ignore.exists() {
            // Obsidian's window layout changes all the time: not worth a commit.
            fs::write(&ignore, ".obsidian/workspace*.json\n.trash/\n.DS_Store\n").map_err(|e| e.to_string())?;
        }
        commit_all(vault)?;
        let gh = crate::github::gh_path().ok_or("The GitHub CLI (gh) is not installed.")?;
        let out = std::process::Command::new(gh)
            .args(["repo", "create", name, "--private", "--source"])
            .arg(vault)
            .args(["--remote", "origin", "--push"])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            let said = String::from_utf8_lossy(&out.stderr);
            return Err(said
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("gh failed")
                .trim()
                .to_owned());
        }
        Ok(sync_status(vault))
    })
    .await
    .map_err(|e| e.to_string())?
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

    #[test]
    fn trusts_the_vault_once() {
        let json = trusted(
            r#"{"theme":"dark","projects":{"/code":{"hasTrustDialogAccepted":true}}}"#,
            "/vault",
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["projects"]["/vault"]["hasTrustDialogAccepted"], true);
        assert_eq!(value["projects"]["/code"]["hasTrustDialogAccepted"], true);
        assert_eq!(value["theme"], "dark");
        assert!(trusted(&json, "/vault").is_none());
        assert!(trusted("[]", "/vault").is_none());
        assert!(trusted(r#"{"projects":{"/vault":{"allowedTools":[]}}}"#, "/vault").is_some());
    }
}
