//! Watching the open folder (the project's, or its session's) for changes made outside the editor, by agents above
//! all: open files reload, the explorer and git status follow. Events are grouped for 150 ms, then sent to the page as
//! `ava://fs` with the folder and the changed paths relative to it.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// One watcher per folder, kept while AVA runs.
#[derive(Default)]
pub struct Watches(Mutex<HashMap<PathBuf, RecommendedWatcher>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changed {
    root: String,
    /// Relative to the root; files and folders.
    paths: Vec<String>,
    /// The repository's state moved (index, HEAD, refs): git status is stale.
    git: bool,
}

/// Starts watching the project's open folder, once; returns it.
#[tauri::command]
pub fn watch_folder(
    app: AppHandle,
    store: State<'_, Store>,
    watches: State<'_, Watches>,
    project_id: String,
) -> Result<String> {
    let root = crate::files::root(&store, &project_id)?;
    let shown = root.to_string_lossy().into_owned();
    let mut map = watches.0.lock().map_err(|_| "The watcher is unavailable.")?;
    if map.contains_key(&root) {
        return Ok(shown);
    }
    let (send, receive) = mpsc::channel::<notify::Result<notify::Event>>();
    let mut watcher = notify::recommended_watcher(send).map_err(|e| format!("Could not watch {shown}: {e}"))?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| format!("Could not watch {shown}: {e}"))?;
    map.insert(root.clone(), watcher);
    std::thread::spawn(move || forward(&app, &root, &receive));
    Ok(shown)
}

/// Groups the events of 150 ms and sends them on; ends with the watcher.
fn forward(app: &AppHandle, root: &Path, events: &mpsc::Receiver<notify::Result<notify::Event>>) {
    while let Ok(first) = events.recv() {
        let mut paths = BTreeSet::new();
        let mut git = false;
        let mut take = |event: notify::Result<notify::Event>| {
            let Ok(event) = event else { return };
            if matches!(event.kind, notify::EventKind::Access(_)) {
                return;
            }
            for path in event.paths {
                match relevant(root, &path) {
                    Some(Relevant::Git) => git = true,
                    Some(Relevant::File(relative)) => {
                        paths.insert(relative);
                    }
                    None => {}
                }
            }
        };
        take(first);
        while let Ok(more) = events.recv_timeout(Duration::from_millis(150)) {
            take(more);
        }
        if paths.is_empty() && !git {
            continue;
        }
        let root = root.to_string_lossy().into_owned();
        let _ = app.emit(
            "ava://fs",
            Changed {
                root,
                paths: paths.into_iter().collect(),
                git,
            },
        );
    }
}

enum Relevant {
    Git,
    File(String),
}

/// What a changed path means: a file of the project, the repository's state, or noise (git's objects, dependencies
/// and build output).
fn relevant(root: &Path, path: &Path) -> Option<Relevant> {
    let relative = path.strip_prefix(root).ok()?;
    let mut parts = relative.components().map(|c| c.as_os_str().to_string_lossy());
    let first = parts.next()?;
    if first == ".git" {
        let second = parts.next();
        return match second.as_deref() {
            Some("index" | "HEAD" | "refs" | "MERGE_HEAD") => Some(Relevant::Git),
            _ => None,
        };
    }
    let noisy = ["node_modules", "target", ".turbo", ".next", "dist"];
    if noisy.contains(&first.as_ref()) {
        return None;
    }
    Some(Relevant::File(relative.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_project_files_and_git_state_only() {
        let root = Path::new("/work/app");
        let file = |p: &str| match relevant(root, &root.join(p)) {
            Some(Relevant::File(f)) => Some(f),
            _ => None,
        };
        assert_eq!(file("src/main.ts").as_deref(), Some("src/main.ts"));
        assert!(file("node_modules/react/index.js").is_none());
        assert!(file(".git/objects/ab/cdef").is_none());
        assert!(matches!(relevant(root, &root.join(".git/index")), Some(Relevant::Git)));
        assert!(relevant(Path::new("/elsewhere"), &root.join("a")).is_none());
    }
}
