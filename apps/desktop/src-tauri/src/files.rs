//! The file explorer: a project's folder, one directory at a time, with what git says about each file. Paths cross
//! the bridge relative to the project's folder and never leave it.

use crate::wsl::Command;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::agents;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Editors with a command-line launcher, in the order they are preferred.
const EDITORS: [(&str, &str); 5] = [
    ("cursor", "Cursor"),
    ("code", "VS Code"),
    ("zed", "Zed"),
    ("subl", "Sublime Text"),
    ("idea", "IntelliJ IDEA"),
];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    /// Relative to the project's folder, with `/`.
    pub path: String,
    pub dir: bool,
    pub symlink: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub branch: Option<String>,
    /// Path to a one-letter status: `M`odified, `A`dded, `D`eleted, `R`enamed, `U`ntracked, `C`onflict.
    pub files: BTreeMap<String, String>,
    /// Ignored paths; a folder ends with `/` and covers what is below it.
    pub ignored: Vec<String>,
}

#[tauri::command]
pub async fn list_dir(store: State<'_, Store>, project_id: String, path: String) -> Result<Vec<Entry>> {
    let root = root(&store, &project_id)?;
    crate::github::blocking(move || {
        let dir = inside(&root, &path)?;
        let entries = fs::read_dir(&dir).map_err(|e| format!("{path}: {e}"))?;
        let mut out: Vec<Entry> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if name == ".git" || name == ".DS_Store" {
                    return None;
                }
                let kind = e.file_type().ok()?;
                // A link to a folder opens like a folder.
                let dir = kind.is_dir() || (kind.is_symlink() && e.path().is_dir());
                Some(Entry {
                    path: if path.is_empty() {
                        name.clone()
                    } else {
                        format!("{path}/{name}")
                    },
                    name,
                    dir,
                    symlink: kind.is_symlink(),
                })
            })
            .collect();
        out.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| natural(&a.name, &b.name)));
        Ok(out)
    })
    .await
}

/// `None` when the folder is not a git repository.
#[tauri::command]
pub async fn git_status(store: State<'_, Store>, project_id: String) -> Result<Option<GitStatus>> {
    let root = root(&store, &project_id)?;
    // A multi-repo session's folder is no repository: each member says its files', below its folder.
    let members: Vec<(String, PathBuf)> = store.read(|d| {
        let Some(p) = d.projects.iter().find(|p| p.id == project_id) else {
            return Vec::new();
        };
        let Some(group) = p.session_groups.iter().find(|g| Path::new(&g.path) == root) else {
            return Vec::new();
        };
        crate::session_groups::members_of(p, &group.id)
            .into_iter()
            .filter_map(|m| {
                let rel = Path::new(&m.path).strip_prefix(&root).ok()?;
                Some((rel.to_string_lossy().replace('\\', "/"), PathBuf::from(&m.path)))
            })
            .collect()
    });
    if !members.is_empty() {
        return crate::github::blocking(move || Ok(Some(group_status(&members)))).await;
    }
    crate::github::blocking(move || {
        let output = Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(["status", "--porcelain=v1", "-z", "-b", "--ignored"])
            .output()
            .map_err(|e| format!("git did not run: {e}"))?;
        if !output.status.success() {
            return Ok(None);
        }
        Ok(Some(parse_status(&String::from_utf8_lossy(&output.stdout))))
    })
    .await
}

/// The members' statuses as one, their paths below the group's folder; no branch, since each member has its own.
fn group_status(members: &[(String, PathBuf)]) -> GitStatus {
    let mut all = GitStatus::default();
    for (rel, dir) in members {
        let Ok(output) = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["status", "--porcelain=v1", "-z", "-b", "--ignored"])
            .output()
        else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let one = parse_status(&String::from_utf8_lossy(&output.stdout));
        all.files.extend(
            one.files
                .into_iter()
                .map(|(path, state)| (format!("{rel}/{path}"), state)),
        );
        all.ignored
            .extend(one.ignored.into_iter().map(|path| format!("{rel}/{path}")));
    }
    all
}

/// Opens the file or folder in the first editor found, else with the app macOS picks for it.
#[tauri::command]
pub fn open_in_editor(store: State<'_, Store>, project_id: String, path: String) -> Result<()> {
    let root = root(&store, &project_id)?;
    let target = inside(&root, &path)?;
    open_path(&target)
}

/// Opens the file or folder in the first editor found, else with the app macOS picks for it.
pub(crate) fn open_path(target: &Path) -> Result<()> {
    match editor() {
        Some((program, _)) => spawn(Command::new(program).arg(target)),
        None => open_default(target),
    }
}

#[tauri::command]
pub fn open_with_default(store: State<'_, Store>, project_id: String, path: String) -> Result<()> {
    let root = root(&store, &project_id)?;
    let target = inside(&root, &path)?;
    open_default(&target)
}

/// Opens a file or folder with the app the system picks for it: `open` on a Mac, `xdg-open` on Linux.
pub(crate) fn open_default(target: &Path) -> Result<()> {
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else if cfg!(windows) {
        // Explorer opens a WSL share's file with the Windows app for it, and its folders in a window.
        "explorer.exe"
    } else {
        "xdg-open"
    };
    spawn(Command::new(program).arg(target))
}

#[tauri::command]
pub fn open_in_terminal(store: State<'_, Store>, project_id: String, path: String) -> Result<()> {
    let root = root(&store, &project_id)?;
    let target = inside(&root, &path)?;
    let dir = if target.is_dir() {
        target
    } else {
        target.parent().unwrap_or(&root).to_path_buf()
    };
    open_terminal(&dir)
}

/// A new terminal window in a folder: Terminal on a Mac.
#[cfg(target_os = "macos")]
pub(crate) fn open_terminal(dir: &Path) -> Result<()> {
    spawn(Command::new("/usr/bin/open").args(["-a", "Terminal"]).arg(dir))
}

/// A new terminal window on Windows: a WSL shell in Windows Terminal (a console window without it), in `target` when it
/// is a folder, else running it (an executable script) from its folder.
#[cfg(windows)]
pub(crate) fn open_terminal(target: &Path) -> Result<()> {
    let (dir, script) = if target.is_dir() {
        (target, None)
    } else {
        (target.parent().unwrap_or(target), Some(target))
    };
    let mut wsl: Vec<std::ffi::OsString> = vec!["wsl.exe".into(), "--cd".into(), crate::wsl::linux_path(dir)];
    if let Some(script) = script {
        wsl.push("--exec".into());
        wsl.push(crate::wsl::linux_path(script));
    }
    if spawn(Command::new("wt.exe").args(&wsl)).is_ok() {
        return Ok(());
    }
    spawn(Command::new("cmd.exe").args(["/c", "start", ""]).args(&wsl))
}

/// A new terminal window on Linux, in `target` when it is a folder, else running it (an executable script) from its
/// folder. `x-terminal-emulator` is the terminal Debian and Ubuntu chose; the others are tried when it is missing.
#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn open_terminal(target: &Path) -> Result<()> {
    let (dir, script) = if target.is_dir() {
        (target, None)
    } else {
        (target.parent().unwrap_or(Path::new("/")), Some(target))
    };
    for name in [
        "x-terminal-emulator",
        "gnome-terminal",
        "konsole",
        "xfce4-terminal",
        "xterm",
    ] {
        let Some(program) = agents::find_program(name) else {
            continue;
        };
        let mut command = Command::new(program);
        command.current_dir(dir);
        if let Some(script) = script {
            command
                .arg(if name == "gnome-terminal" { "--" } else { "-e" })
                .arg(script);
        }
        return spawn(&mut command);
    }
    Err("No terminal app found: install GNOME Terminal (or set x-terminal-emulator).".into())
}

/// The editor `open_in_editor` uses, by name, for the menu.
#[tauri::command]
pub fn preferred_editor() -> Option<String> {
    editor().map(|(_, name)| name.to_owned())
}

fn editor() -> Option<(PathBuf, &'static str)> {
    EDITORS
        .iter()
        .find_map(|(command, name)| agents::find_program(command).map(|p| (p, *name)))
}

pub(crate) fn spawn(command: &mut Command) -> Result<()> {
    command.spawn().map(drop).map_err(|e| format!("could not open: {e}"))
}

/// The folder the explorer works in: the session chosen on the left, or the project's folder.
pub(crate) fn root(store: &Store, project_id: &str) -> Result<PathBuf> {
    let (path, workspace) = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| (p.path.clone(), p.workspace.clone()))
        })
        .ok_or_else(crate::projects::not_found)?;
    let path = path.ok_or("Choose the project's folder first.")?;
    // A session removed since falls back to the project's folder.
    if let Some(workspace) = workspace.map(PathBuf::from).filter(|w| w.is_dir()) {
        return Ok(workspace);
    }
    let root = PathBuf::from(path);
    if root.is_dir() {
        Ok(root)
    } else {
        Err(format!("{} does not exist anymore.", root.display()))
    }
}

/// The relative path below the root; anything that would climb out of it is refused.
pub(crate) fn inside(root: &Path, relative: &str) -> Result<PathBuf> {
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(format!(
            "{relative} is outside the project's folder. Add its repository to the project to work on it here."
        ));
    }
    Ok(root.join(rel))
}

/// An absolute folder of the project: below the explorer's root, the project's folder, a repository's clone or a
/// session's worktree (a chat's terminal opens in its chat's folder). Any other folder is refused.
pub(crate) fn own_folder(store: &Store, project_id: &str, root: &Path, dir: &str) -> Result<PathBuf> {
    let folder = Path::new(dir);
    let mut own = vec![root.to_path_buf()];
    store.read(|d| {
        if let Some(p) = d.projects.iter().find(|p| p.id == project_id) {
            own.extend(p.path.iter().map(PathBuf::from));
            own.extend(p.services.iter().filter_map(|s| s.folder.as_deref().map(PathBuf::from)));
            own.extend(p.sessions.iter().map(|s| PathBuf::from(&s.path)));
            own.extend(p.session_groups.iter().map(|g| PathBuf::from(&g.path)));
        }
    });
    let plain = folder.components().all(|c| !matches!(c, Component::ParentDir));
    if plain && own.iter().any(|o| folder.starts_with(o)) {
        Ok(folder.to_path_buf())
    } else {
        Err(format!(
            "{dir} is outside the project's folder. Add its repository to the project to work on it here."
        ))
    }
}

/// `file2` before `file10`, case ignored.
fn natural(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |it: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut n = String::new();
                    while let Some(c) = it.peek().copied().filter(char::is_ascii_digit) {
                        n.push(c);
                        it.next();
                    }
                    n
                };
                let (n, m) = (take(&mut a), take(&mut b));
                let (n, m) = (n.trim_start_matches('0'), m.trim_start_matches('0'));
                let order = n.len().cmp(&m.len()).then_with(|| n.cmp(m));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                let order = x.to_lowercase().cmp(y.to_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
                a.next();
                b.next();
            }
        }
    }
}

/// `git status --porcelain=v1 -z -b --ignored`: `## branch...upstream`, then `XY path` entries; a rename is
/// followed by its old path.
fn parse_status(text: &str) -> GitStatus {
    let mut status = GitStatus::default();
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    while let Some(field) = fields.next() {
        if let Some(branch) = field.strip_prefix("## ") {
            let name = branch.split("...").next().unwrap_or(branch);
            let name = name.strip_prefix("No commits yet on ").unwrap_or(name);
            status.branch = (!name.starts_with("HEAD")).then(|| name.to_owned());
            continue;
        }
        if field.len() < 4 {
            continue;
        }
        let (code, path) = field.split_at(3);
        let (x, y) = (code.as_bytes()[0], code.as_bytes()[1]);
        if x == b'R' || x == b'C' {
            fields.next();
        }
        let letter = match (x, y) {
            (b'!', b'!') => {
                status.ignored.push(path.to_owned());
                continue;
            }
            (b'?', b'?') => "U",
            (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => "C",
            (b'R', _) => "R",
            (b'A', _) => "A",
            (b'D', _) | (_, b'D') => "D",
            _ => "M",
        };
        status
            .files
            .insert(path.trim_end_matches('/').to_owned(), letter.to_owned());
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_the_projects_own_folders() {
        let dir = std::env::temp_dir().join(format!("ava-files-test-{}", uuid::Uuid::new_v4()));
        let store = Store::open(dir.join("ava.json")).unwrap();
        let project = crate::projects::new_project(&store, "P".into(), Some("/dev/shop".into())).unwrap();
        let root = Path::new("/dev/shop");
        assert!(own_folder(&store, &project.id, root, "/dev/shop").is_ok());
        assert!(own_folder(&store, &project.id, root, "/dev/shop/web").is_ok());
        assert!(own_folder(&store, &project.id, root, "/dev/ui-lib").is_err());
        assert!(own_folder(&store, &project.id, root, "/dev/shop/../ui-lib").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_paths_that_leave_the_folder() {
        let root = Path::new("/p");
        assert_eq!(inside(root, "src/main.rs").unwrap(), PathBuf::from("/p/src/main.rs"));
        assert_eq!(inside(root, "").unwrap(), PathBuf::from("/p"));
        assert!(inside(root, "../etc").is_err());
        assert!(inside(root, "src/../../etc").is_err());
        assert!(inside(root, "/etc").is_err());
    }

    #[test]
    fn sorts_like_finder() {
        let mut names = vec!["file10", "File2", "b", "a1", "A0"];
        names.sort_by(|a, b| natural(a, b));
        assert_eq!(names, ["A0", "a1", "b", "File2", "file10"]);
    }

    #[test]
    fn reads_git_status() {
        let text = "## main...origin/main [ahead 1]\0 M src/app.ts\0?? notes/\0A  new.rs\0R  to.rs\0from.rs\0 D gone.md\0UU both.txt\0!! node_modules/\0!! .env\0";
        let s = parse_status(text);
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.files["src/app.ts"], "M");
        assert_eq!(s.files["notes"], "U");
        assert_eq!(s.files["new.rs"], "A");
        assert_eq!(s.files["to.rs"], "R");
        assert!(!s.files.contains_key("from.rs"));
        assert_eq!(s.files["gone.md"], "D");
        assert_eq!(s.files["both.txt"], "C");
        assert_eq!(s.ignored, ["node_modules/", ".env"]);
    }
}
