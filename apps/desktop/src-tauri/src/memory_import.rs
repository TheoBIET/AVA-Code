//! The one-off move of Claude Code's auto-memory into the vault (decided 2026-12-12: the vault is the agents' only
//! memory, and AVA turns the built-in one off in its sessions).
//!
//! Claude Code keeps a memory per working folder, `<config dir>/projects/<encoded folder>/memory/` (an index,
//! `MEMORY.md`, and one Markdown file per memory, with a frontmatter). AVA finds the ones of a project's folders (its
//! own, its sessions' worktrees, `~/ava/sessions/<folder>/*`) in every Claude Code account, and offers to copy them
//! into the project's vault folder: `notes/`, frontmatter kept (with where it came from), a line each in the
//! project's index. The originals stay; renamed `<file>.moved` only when the user asks to remove them from Claude
//! Code, the lines naming them taken out of its index. Memories about the user (`type: user`, `feedback`) are
//! personal preferences: they are listed, but not picked by default, as that is what the built-in memory keeps.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::store::Store;
use crate::user_settings::SettingsPath;

type Result<T> = std::result::Result<T, String>;

/// The marker a moved original gets.
const MOVED: &str = ".moved";
/// The project index's section for imported notes.
const SECTION: &str = "## From Claude Code's memory";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeMemory {
    /// Absolute.
    pub path: String,
    /// `board-rules.md`.
    pub name: String,
    pub description: Option<String>,
    /// Claude Code's `type`: `user`, `feedback`, `project`, `reference`.
    pub kind: Option<String>,
    /// About the user: stays in Claude Code unless picked.
    pub personal: bool,
    /// The working folder it was kept for.
    pub folder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMemories {
    pub project_id: String,
    pub project_name: String,
    /// Where the notes go, from the vault's root: `projects/<slug>/notes`.
    pub target: String,
    pub files: Vec<ClaudeMemory>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// The notes written, from the vault's root.
    pub notes: Vec<String>,
    /// Already in the vault, word for word.
    pub skipped: usize,
    /// Originals renamed `.moved`.
    pub removed: usize,
}

/// A frontmatter's top-level or nested value, `key: value`.
fn front(text: &str, key: &str) -> Option<String> {
    let (front, _) = split_front(text)?;
    front.lines().find_map(|line| {
        let value = line.trim_start().strip_prefix(key)?.strip_prefix(':')?.trim();
        (!value.is_empty()).then(|| value.trim_matches(['"', '\'']).to_owned())
    })
}

/// The frontmatter (without its `---` lines) and the body, when the text opens with one.
fn split_front(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix("---\n")?;
    let end = rest.find("\n---")?;
    let after = &rest[end + 4..];
    Some((&rest[..end], after.strip_prefix('\n').unwrap_or(after)))
}

fn body(text: &str) -> &str {
    split_front(text).map_or(text, |(_, body)| body).trim()
}

/// Whether a memory is about the user: what the built-in memory keeps.
fn personal(kind: Option<&str>) -> bool {
    matches!(kind, Some("user" | "feedback"))
}

/// The note as the vault keeps it: its frontmatter kept, with its scope when it has none, where it came from and
/// when it moved; one made up when it has none.
pub(crate) fn vault_note(text: &str, name: &str, slug: &str, from: &str, date: &str) -> String {
    let origin = format!("source: Claude Code auto-memory ({from})\nimported: {date}\n");
    match split_front(text) {
        Some((front, body)) => {
            let scope = if front.lines().any(|l| l.starts_with("scope:")) {
                String::new()
            } else {
                format!("scope: project:{slug}\n")
            };
            format!("---\n{front}\n{scope}{origin}---\n{body}")
        }
        None => {
            let title = text
                .lines()
                .find_map(|l| l.strip_prefix("# "))
                .map_or_else(|| name.trim_end_matches(".md").replace('-', " "), str::to_owned);
            format!(
                "---\ntitle: {title}\ntype: reference\nscope: project:{slug}\nagent: claude-code\n{origin}---\n\n{}",
                text.trim_start()
            )
        }
    }
}

/// Where each incoming note goes in `notes/`: its own name, else `<name>-2.md`… when taken; `write` false when a
/// note there already says the same (an import done twice).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Planned {
    pub name: String,
    pub write: bool,
}

pub(crate) fn import_plan(incoming: &[(String, String)], existing: &HashMap<String, String>) -> Vec<Planned> {
    let mut taken: HashSet<String> = existing.keys().cloned().collect();
    incoming
        .iter()
        .map(|(name, text)| {
            let stem = name.trim_end_matches(".md");
            for n in 1.. {
                let candidate = if n == 1 {
                    format!("{stem}.md")
                } else {
                    format!("{stem}-{n}.md")
                };
                if existing.get(&candidate).is_some_and(|there| body(there) == body(text)) {
                    return Planned {
                        name: candidate,
                        write: false,
                    };
                }
                if taken.insert(candidate.clone()) {
                    return Planned {
                        name: candidate,
                        write: true,
                    };
                }
            }
            unreachable!("a free name is always found")
        })
        .collect()
}

/// The project's index with a line for each imported note, in its own section, the lines it has already left out.
pub(crate) fn with_index_lines(index: &str, lines: &[String]) -> String {
    let fresh: Vec<&String> = lines.iter().filter(|l| !index.contains(l.as_str())).collect();
    if fresh.is_empty() {
        return index.to_owned();
    }
    let added = fresh.iter().map(|l| format!("{l}\n")).collect::<String>();
    match index.find(SECTION) {
        Some(at) => {
            let start = at + SECTION.len();
            let rest = &index[start..];
            // The section ends at the next heading.
            let end = rest.find("\n## ").map_or(index.len(), |i| start + i + 1);
            let section = index[start..end].trim_end();
            let gap = if end < index.len() { "\n" } else { "" };
            format!("{}{section}\n{added}{gap}{}", &index[..start], &index[end..])
        }
        None => format!("{}\n\n{SECTION}\n\n{added}", index.trim_end()),
    }
}

/// Claude Code's index without the lines that link to the moved files.
pub(crate) fn without_moved(index: &str, moved: &[String]) -> String {
    index
        .lines()
        .filter(|line| !moved.iter().any(|name| line.contains(&format!("({name})"))))
        .map(|l| format!("{l}\n"))
        .collect()
}

/// The working folders of a project: its own, its sessions', and the worktrees in `~/ava/sessions/<folder>/`.
fn folders_of(project: &crate::store::Project) -> Vec<String> {
    let mut folders: Vec<String> = project.path.iter().cloned().collect();
    folders.extend(project.sessions.iter().map(|s| s.path.clone()));
    folders.extend(project.session_groups.iter().map(|g| g.path.clone()));
    if let Some(path) = &project.path
        && let Ok(entries) = fs::read_dir(crate::sessions::sessions_root(Path::new(path)))
    {
        folders.extend(
            entries
                .flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.path().to_string_lossy().into_owned()),
        );
    }
    let mut seen = HashSet::new();
    folders.retain(|f| seen.insert(f.clone()));
    folders
}

/// The memories Claude Code keeps for these folders, in any of its config folders, by name.
fn memories_in(config_dirs: &[PathBuf], folders: &[String]) -> Vec<ClaudeMemory> {
    let mut found = Vec::new();
    for folder in folders {
        let encoded = crate::limits::encode_path(folder);
        for config in config_dirs {
            let dir = config.join("projects").join(&encoded).join("memory");
            let Ok(entries) = fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if !name.ends_with(".md") || name == "MEMORY.md" || !path.is_file() {
                    continue;
                }
                let text = fs::read_to_string(&path).unwrap_or_default();
                let kind = front(&text, "type");
                found.push(ClaudeMemory {
                    path: path.to_string_lossy().into_owned(),
                    name,
                    description: front(&text, "description"),
                    personal: personal(kind.as_deref()),
                    kind,
                    folder: folder.clone(),
                });
            }
        }
    }
    found.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.path.cmp(&b.path)));
    found
}

/// Every project with memories in Claude Code, and where they would go.
#[tauri::command]
pub async fn claude_memories(store: State<'_, Store>) -> Result<Vec<ProjectMemories>> {
    let projects = store.read(|d| d.projects.clone());
    let config_dirs = crate::agents::claude_config_dirs(&store);
    crate::github::blocking(move || {
        Ok(projects
            .iter()
            .filter_map(|project| {
                let files = memories_in(&config_dirs, &folders_of(project));
                (!files.is_empty()).then(|| ProjectMemories {
                    project_id: project.id.clone(),
                    project_name: project.name.clone(),
                    target: format!("projects/{}/notes", crate::memory::slug(&project.name)),
                    files,
                })
            })
            .collect())
    })
    .await
}

/// Copies the picked memories (`paths`, among the project's) into its vault folder and indexes them; `remove`
/// renames the originals `.moved` and takes them out of Claude Code's index.
#[tauri::command]
pub async fn import_claude_memories(
    store: State<'_, Store>,
    settings: State<'_, SettingsPath>,
    project_id: String,
    paths: Vec<String>,
    remove: bool,
) -> Result<ImportResult> {
    let project = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).cloned())
        .ok_or_else(crate::projects::not_found)?;
    let vault = crate::memory::vault(&settings.0).ok_or("Set the memory's vault in Settings first.")?;
    let config_dirs = crate::agents::claude_config_dirs(&store);
    crate::github::blocking(move || {
        crate::memory::lay_out(&vault)?;
        let folder = crate::memory::ensure_project(&vault, &project.name)?;
        let slug = crate::memory::slug(&project.name);
        // Only files AVA listed for this project: never a path the page made up.
        let listed = memories_in(&config_dirs, &folders_of(&project));
        let picked: Vec<&ClaudeMemory> = listed.iter().filter(|m| paths.contains(&m.path)).collect();
        if picked.is_empty() {
            return Err("Pick at least one memory.".into());
        }
        let notes_dir = folder.join("notes");
        fs::create_dir_all(&notes_dir).map_err(|e| e.to_string())?;
        let existing: HashMap<String, String> = fs::read_dir(&notes_dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                Some((name, fs::read_to_string(e.path()).ok()?))
            })
            .collect();
        let date = chrono::Local::now().format("%Y-%m-%d").to_string();
        let incoming: Vec<(String, String)> = picked
            .iter()
            .map(|m| {
                let text = fs::read_to_string(&m.path).map_err(|e| format!("could not read {}: {e}", m.name))?;
                let from = m.folder.rsplit('/').next().unwrap_or(&m.folder).to_owned();
                Ok((m.name.clone(), vault_note(&text, &m.name, &slug, &from, &date)))
            })
            .collect::<Result<_>>()?;
        let plan = import_plan(&incoming, &existing);
        let mut notes = Vec::new();
        let mut lines = Vec::new();
        let mut skipped = 0;
        for ((memory, (_, text)), planned) in picked.iter().zip(&incoming).zip(&plan) {
            if planned.write {
                fs::write(notes_dir.join(&planned.name), text).map_err(|e| e.to_string())?;
                notes.push(format!("projects/{slug}/notes/{}", planned.name));
            } else {
                skipped += 1;
            }
            let summary = memory
                .description
                .clone()
                .unwrap_or_else(|| planned.name.trim_end_matches(".md").replace('-', " "));
            lines.push(format!(
                "- [[notes/{}]] — {summary}",
                planned.name.trim_end_matches(".md")
            ));
        }
        let index = folder.join("MEMORY.md");
        let text = fs::read_to_string(&index).unwrap_or_default();
        fs::write(&index, with_index_lines(&text, &lines)).map_err(|e| e.to_string())?;
        if !notes.is_empty() {
            let log = folder.join("log").join(format!("{date}.md"));
            let mut text = fs::read_to_string(&log).unwrap_or_default();
            if !text.is_empty() && !text.ends_with('\n') {
                text.push('\n');
            }
            text.push_str(&format!(
                "- {} [ava] Moved {} note(s) from Claude Code's auto-memory into notes/\n",
                chrono::Local::now().format("%H:%M"),
                notes.len()
            ));
            fs::write(&log, text).map_err(|e| e.to_string())?;
        }
        let removed = if remove { remove_originals(&picked) } else { 0 };
        Ok(ImportResult {
            notes,
            skipped,
            removed,
        })
    })
    .await
}

/// Renames the originals `.moved` and takes them out of their index: Claude Code reads them no more.
fn remove_originals(moved: &[&ClaudeMemory]) -> usize {
    let mut by_dir: HashMap<PathBuf, Vec<String>> = HashMap::new();
    let mut count = 0;
    for memory in moved {
        let path = PathBuf::from(&memory.path);
        let target = PathBuf::from(format!("{}{MOVED}", memory.path));
        if fs::rename(&path, &target).is_ok() {
            count += 1;
            if let Some(dir) = path.parent() {
                by_dir.entry(dir.to_path_buf()).or_default().push(memory.name.clone());
            }
        }
    }
    for (dir, names) in by_dir {
        let index = dir.join("MEMORY.md");
        if let Ok(text) = fs::read_to_string(&index) {
            let _ = fs::write(&index, without_moved(&text, &names));
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    const MEMORY: &str = "---\nname: board-rules\ndescription: Tasks move to done only once on main\nmetadata:\n  type: project\n---\n\nOnly the user moves a task to done.\n";

    #[test]
    fn keeps_the_frontmatter_and_says_where_it_came_from() {
        let note = vault_note(MEMORY, "board-rules.md", "halden-pay", "halden-pay", "2026-12-12");
        assert!(note.starts_with("---\nname: board-rules\ndescription: Tasks move"));
        assert!(note.contains("  type: project\nscope: project:halden-pay\nsource: Claude Code auto-memory (halden-pay)\nimported: 2026-12-12\n---\n"));
        assert!(note.ends_with("\nOnly the user moves a task to done.\n"));
        assert_eq!(front(MEMORY, "type").as_deref(), Some("project"));
        assert_eq!(
            front(MEMORY, "description").as_deref(),
            Some("Tasks move to done only once on main")
        );
        let bare = vault_note(
            "# Deploys\n\nRailway, on push.\n",
            "deploys.md",
            "pay",
            "pay",
            "2026-12-12",
        );
        assert!(bare.starts_with("---\ntitle: Deploys\ntype: reference\nscope: project:pay\nagent: claude-code\n"));
        assert!(bare.ends_with("---\n\n# Deploys\n\nRailway, on push.\n"));
        assert!(personal(Some("user")) && personal(Some("feedback")) && !personal(Some("project")));
    }

    #[test]
    fn plans_names_without_overwriting_and_skips_what_is_there() {
        let note = |text: &str| format!("---\nimported: 2026-12-01\n---\n{text}\n");
        let existing = HashMap::from([
            ("deploys.md".to_owned(), note("Railway, on push.")),
            ("stripe.md".to_owned(), note("Older text.")),
        ]);
        let incoming = vec![
            (
                "deploys.md".to_owned(),
                "---\nimported: 2026-12-12\n---\nRailway, on push.\n".to_owned(),
            ),
            ("stripe.md".to_owned(), note("Webhooks need the raw body.")),
            ("stripe.md".to_owned(), note("A second folder's stripe note.")),
            ("new.md".to_owned(), note("New.")),
        ];
        let plan = import_plan(&incoming, &existing);
        let got: Vec<(&str, bool)> = plan.iter().map(|p| (p.name.as_str(), p.write)).collect();
        assert_eq!(
            got,
            [
                ("deploys.md", false),
                ("stripe-2.md", true),
                ("stripe-3.md", true),
                ("new.md", true)
            ]
        );
    }

    #[test]
    fn indexes_imported_notes_once() {
        let index = "# Pay — project index\n\n## Goal and status\n\n## Lessons\n- a lesson\n";
        let lines = vec!["- [[notes/stripe]] — Webhooks need the raw body".to_owned()];
        let once = with_index_lines(index, &lines);
        assert!(once.ends_with("## Lessons\n- a lesson\n\n## From Claude Code's memory\n\n- [[notes/stripe]] — Webhooks need the raw body\n"));
        assert_eq!(with_index_lines(&once, &lines), once);
        let more = with_index_lines(&once, &["- [[notes/deploys]] — Railway".to_owned()]);
        assert!(more.ends_with("- [[notes/stripe]] — Webhooks need the raw body\n- [[notes/deploys]] — Railway\n"));
        // A section followed by another keeps its place.
        let middle = format!("{once}\n## Later\n- x\n");
        let added = with_index_lines(&middle, &["- [[notes/new]] — New".to_owned()]);
        assert!(added.contains("raw body\n- [[notes/new]] — New\n\n## Later\n- x\n"));
    }

    #[test]
    fn takes_moved_files_out_of_claude_codes_index() {
        let index = "# Memory\n\n- [Board rules](board-rules.md) — done on main\n- [Deploys](deploys.md) — Railway\n";
        assert_eq!(
            without_moved(index, &["board-rules.md".to_owned()]),
            "# Memory\n\n- [Deploys](deploys.md) — Railway\n"
        );
    }

    #[test]
    fn finds_a_projects_memories_in_its_folders_and_sessions() {
        let root = std::env::temp_dir().join(format!("ava-memory-import-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let config = root.join("claude");
        let folder = "/Users/jules/dev/halden-pay";
        let session = "/Users/jules/ava/sessions/halden-pay/refunds";
        for (dir, files) in [
            (
                folder,
                vec![("MEMORY.md", "- [a](a.md)"), ("a.md", MEMORY), ("old.md.moved", "x")],
            ),
            (session, vec![("me.md", "---\ntype: user\n---\nFrench, please.")]),
            ("/Users/jules/dev/other", vec![("b.md", "other project")]),
        ] {
            let at = config
                .join("projects")
                .join(crate::limits::encode_path(dir))
                .join("memory");
            fs::create_dir_all(&at).unwrap();
            for (name, text) in files {
                fs::write(at.join(name), text).unwrap();
            }
        }
        let found = memories_in(&[config], &[folder.to_owned(), session.to_owned()]);
        let names: Vec<(&str, bool, &str)> = found
            .iter()
            .map(|m| (m.name.as_str(), m.personal, m.folder.as_str()))
            .collect();
        assert_eq!(names, [("a.md", false, folder), ("me.md", true, session)]);
        let _ = fs::remove_dir_all(&root);
    }
}
