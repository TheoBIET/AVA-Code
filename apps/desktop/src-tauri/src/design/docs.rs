//! The open design documents: where a project's design file lives (the view's copy, or the worktree of the branch an
//! agent works on), reading and writing it, and its one linear history of batches, shared by everyone who edits it.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::change::{Change, apply_batch, touched};
use super::diff::diff;
use super::model::Doc;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The file a project's design goes in when none is named.
const DEFAULT_FILE: &str = "design/app.design.json";
/// How many batches a file's history keeps; the oldest go first.
const HISTORY_CAP: usize = 200;
/// The author of a batch made from a change to the file on disk.
const ON_DISK: &str = "on disk";

/// The open design files, by absolute path.
#[derive(Default)]
pub struct Designs(Mutex<HashMap<PathBuf, Open>>);

/// One open design file.
pub struct Open {
    /// The last document that read well (or was written).
    doc: Doc,
    /// `false` while `doc` is only a blank stand-in: the file was already broken when it was first read, so the first
    /// good read becomes the document as it is, not a batch.
    loaded: bool,
    /// Why the file on disk cannot be used, a sentence to show; nothing is written while it is set.
    broken: Option<String>,
    /// The SHA-256 of the bytes last read or written; a deleted file has zeros.
    hash: [u8; 32],
    history: Vec<Entry>,
    /// How many batches of the history are in effect; the ones after it are undone and can be redone.
    cursor: usize,
    /// Counts the changes to this file's state since it was first opened (batches, undos, redos, reads from disk); it
    /// only grows, a file deleted and made again included.
    revision: u64,
}

/// One batch in a file's history.
pub struct Entry {
    author: String,
    label: String,
    redo: Vec<Change>,
    undo: Vec<Change>,
    /// Milliseconds since the Unix epoch.
    at: u64,
}

/// What the view shows of an open design; also the payload of the `ava://design` event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignState {
    /// The file's absolute path.
    pub file: String,
    /// The file below the root, `design/app.design.json` say.
    pub relative: String,
    pub revision: u64,
    pub doc: Doc,
    pub broken: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
    /// Who made the batch that produced this state; `None` when no batch did (the file was opened).
    pub author: Option<String>,
    pub label: Option<String>,
    /// The nodes that batch added or changed.
    pub touched: Vec<String>,
}

/// One batch of the history, as the history panel lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub author: String,
    pub label: String,
    pub at: u64,
    /// Undone, so it can be redone.
    pub undone: bool,
}

/// A design file of the project, as the picker lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignFile {
    pub relative: String,
    /// Its top-level frames, every page counted; 0 when the file cannot be read.
    pub screens: usize,
}

/// What produced a state: a batch's author and label, and the nodes it touched.
struct Made {
    author: String,
    label: String,
    touched: Vec<String>,
}

/// Where an agent's design edits go: the worktree of the project's session on `branch`, else the project's main copy
/// (a session whose folder is gone falls back to it too).
pub fn root_for(store: &Store, project_id: &str, branch: Option<&str>) -> Result<PathBuf> {
    if let Some(branch) = branch {
        let session = store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.sessions.iter().find(|s| s.branch == branch))
                .map(|s| PathBuf::from(&s.path))
        });
        if let Some(path) = session.filter(|p| p.is_dir()) {
            return Ok(path);
        }
    }
    crate::repos::main_root(store, project_id)
}

/// The copy the Design view shows: the open session's worktree, else the focused repository, like the Code tab.
pub fn ui_root(store: &Store, project_id: &str) -> Result<PathBuf> {
    Ok(crate::repos::focus(store, project_id)?.root)
}

/// The design file `file` (relative to `root`) names, which must be `design/<name>.design.json`; `None` is
/// `design/app.design.json`.
pub fn file_path(root: &Path, file: Option<&str>) -> Result<PathBuf> {
    let Some(file) = file else {
        return Ok(root.join(DEFAULT_FILE));
    };
    let name = file
        .strip_prefix("design/")
        .and_then(|rest| rest.strip_suffix(".design.json"));
    match name {
        Some(name) if !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\']) => {
            Ok(root.join("design").join(format!("{name}.design.json")))
        }
        _ => Err(format!("\"{file}\" is not a design file (design/<name>.design.json).")),
    }
}

/// The design files below `root`, sorted, each with its screen count.
pub fn list(root: &Path) -> Vec<DesignFile> {
    let Ok(entries) = fs::read_dir(root.join("design")) else {
        return Vec::new();
    };
    let mut files: Vec<DesignFile> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let relative = format!("design/{name}");
            let path = file_path(root, Some(&relative)).ok()?;
            let screens = fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Doc>(&bytes).ok())
                .map_or(0, |doc| doc.pages.iter().map(|p| p.children.len()).sum());
            Some(DesignFile { relative, screens })
        })
        .collect();
    files.sort_by(|a, b| a.relative.cmp(&b.relative));
    files
}

impl Designs {
    /// Whether `path` is one of the open design files.
    pub fn is_open(&self, path: &Path) -> bool {
        self.lock().contains_key(path)
    }

    /// Opens a design file (or reads it again when it changed on disk). A missing file is `Err("No design yet")`.
    pub fn open(&self, path: &Path) -> Result<DesignState> {
        let mut map = self.lock();
        sync(&mut map, path)?;
        Ok(map[path].state(path, None))
    }

    /// Writes a blank design to `path`, which must not exist yet, and opens it with an empty history.
    pub fn create(&self, path: &Path) -> Result<DesignState> {
        let mut map = self.lock();
        if path.exists() {
            return Err(format!("{} already exists.", relative(path)));
        }
        write(path, &Doc::new())?;
        // A file deleted and made again keeps counting where it was, so the view never takes the new life's states
        // for late ones.
        let revision = map.remove(path).map_or(0, |old| old.revision + 1);
        sync(&mut map, path)?;
        let open = map.get_mut(path).ok_or("No design yet")?;
        open.revision = revision;
        Ok(open.state(path, None))
    }

    /// Applies a batch all-or-nothing, writes the file and adds the batch to the history (dropping what was undone).
    /// An empty batch changes nothing.
    pub fn apply(
        &self,
        app: Option<&AppHandle>,
        path: &Path,
        author: &str,
        label: &str,
        changes: Vec<Change>,
    ) -> Result<DesignState> {
        let mut map = self.lock();
        let open = ready(&mut map, app, path)?;
        if changes.is_empty() {
            return Ok(open.state(path, None));
        }
        let (next, undo) = apply_batch(&open.doc, &changes)?;
        open.hash = write(path, &next)?;
        open.doc = next;
        let made = Made {
            author: author.to_owned(),
            label: label.to_owned(),
            touched: touched(&changes),
        };
        open.push(Entry {
            author: author.to_owned(),
            label: label.to_owned(),
            redo: changes,
            undo,
            at: crate::projects::now(),
        });
        Ok(open.changed(app, path, made))
    }

    /// Undoes the last batch in effect, whoever made it.
    pub fn undo(&self, app: Option<&AppHandle>, path: &Path) -> Result<DesignState> {
        self.step(app, path, true)
    }

    /// Redoes the first undone batch.
    pub fn redo(&self, app: Option<&AppHandle>, path: &Path) -> Result<DesignState> {
        self.step(app, path, false)
    }

    /// Reads the file again when its bytes changed: a good file becomes a batch authored `on disk`, a bad one marks
    /// the design broken and keeps the last good document. The state is the one the change produced, if any.
    pub fn refresh(&self, app: Option<&AppHandle>, path: &Path) -> Result<DesignState> {
        let mut map = self.lock();
        match sync(&mut map, path)? {
            Some(state) => {
                emit(app, &state);
                Ok(state)
            }
            None => Ok(map[path].state(path, None)),
        }
    }

    /// The file's history, oldest first; empty when it is not open.
    pub fn history(&self, path: &Path) -> Vec<HistoryItem> {
        self.lock().get(path).map_or_else(Vec::new, |open| {
            open.history
                .iter()
                .enumerate()
                .map(|(i, e)| HistoryItem {
                    author: e.author.clone(),
                    label: e.label.clone(),
                    at: e.at,
                    undone: i >= open.cursor,
                })
                .collect()
        })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, Open>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Undo (`back`) or redo: applies the entry's stored batch, moves the cursor and writes the file. A batch that no
    /// longer applies (the file changed in between) is refused and nothing moves.
    fn step(&self, app: Option<&AppHandle>, path: &Path, back: bool) -> Result<DesignState> {
        let mut map = self.lock();
        let open = ready(&mut map, app, path)?;
        let index = if back {
            open.cursor.checked_sub(1).ok_or("Nothing to undo.")?
        } else if open.cursor < open.history.len() {
            open.cursor
        } else {
            return Err("Nothing to redo.".into());
        };
        let entry = &open.history[index];
        let (batch, verb) = if back {
            (&entry.undo, "Undo")
        } else {
            (&entry.redo, "Redo")
        };
        let (next, _) = apply_batch(&open.doc, batch)
            .map_err(|e| format!("Can't {} \"{}\": {e}", verb.to_lowercase(), entry.label))?;
        let made = Made {
            author: entry.author.clone(),
            label: format!("{verb} {}", entry.label),
            touched: touched(batch),
        };
        open.hash = write(path, &next)?;
        open.doc = next;
        open.cursor = if back { index } else { index + 1 };
        Ok(open.changed(app, path, made))
    }
}

impl Open {
    fn state(&self, path: &Path, made: Option<Made>) -> DesignState {
        let usable = self.broken.is_none();
        let (author, label, touched) = match made {
            Some(m) => (Some(m.author), Some(m.label), m.touched),
            None => (None, None, Vec::new()),
        };
        DesignState {
            file: path.to_string_lossy().into_owned(),
            relative: relative(path),
            revision: self.revision,
            doc: self.doc.clone(),
            broken: self.broken.clone(),
            can_undo: usable && self.cursor > 0,
            can_redo: usable && self.cursor < self.history.len(),
            author,
            label,
            touched,
        }
    }

    /// Counts a change to the state, tells the view and returns the new state.
    fn changed(&mut self, app: Option<&AppHandle>, path: &Path, made: Made) -> DesignState {
        self.revision += 1;
        let state = self.state(path, Some(made));
        emit(app, &state);
        state
    }

    /// Adds a batch after the ones in effect, dropping the undone ones and the oldest past the cap.
    fn push(&mut self, entry: Entry) {
        self.history.truncate(self.cursor);
        self.history.push(entry);
        let excess = self.history.len().saturating_sub(HISTORY_CAP);
        self.history.drain(..excess);
        self.cursor = self.history.len();
    }
}

/// Brings the open file in step with the disk (opening it if needed) and returns it, refusing a broken one. A change
/// read from disk is told to the view first.
fn ready<'a>(map: &'a mut HashMap<PathBuf, Open>, app: Option<&AppHandle>, path: &Path) -> Result<&'a mut Open> {
    if let Some(state) = sync(map, path)? {
        emit(app, &state);
    }
    let open = map.get_mut(path).ok_or("No design yet")?;
    match &open.broken {
        Some(broken) => Err(broken.clone()),
        None => Ok(open),
    }
}

/// Reads the file when it is not open or when its bytes changed since they were last read or written. Returns the
/// new state when an open file's state changed; a first read returns `None`.
fn sync(map: &mut HashMap<PathBuf, Open>, path: &Path) -> Result<Option<DesignState>> {
    let rel = relative(path);
    let bytes = match fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Could not read {rel}: {e}")),
    };
    let Some(open) = map.get_mut(path) else {
        let bytes = bytes.ok_or("No design yet")?;
        let (doc, loaded, broken) = match parse(&bytes, &rel) {
            Ok(doc) => (doc, true, None),
            Err(e) => (Doc::new(), false, Some(e)),
        };
        map.insert(
            path.to_path_buf(),
            Open {
                doc,
                loaded,
                broken,
                hash: hash(&bytes),
                history: Vec::new(),
                cursor: 0,
                revision: 0,
            },
        );
        return Ok(None);
    };
    // Deleted (a checkout of a branch without it, say): broken, and never written back behind the user's back.
    let Some(bytes) = bytes else {
        let deleted = format!("{rel} was deleted.");
        if open.broken.as_ref() == Some(&deleted) {
            return Ok(None);
        }
        open.broken = Some(deleted);
        open.hash = [0; 32];
        open.revision += 1;
        return Ok(Some(open.state(path, None)));
    };
    let hash = hash(&bytes);
    if hash == open.hash {
        return Ok(None);
    }
    open.hash = hash;
    let new = match parse(&bytes, &rel) {
        Ok(doc) => doc,
        Err(e) => {
            if open.broken.as_ref() == Some(&e) {
                return Ok(None);
            }
            open.broken = Some(e);
            open.revision += 1;
            return Ok(Some(open.state(path, None)));
        }
    };
    let was_broken = open.broken.take().is_some();
    if !open.loaded {
        open.doc = new;
        open.loaded = true;
        open.revision += 1;
        return Ok(Some(open.state(path, None)));
    }
    let redo = diff(&open.doc, &new);
    if redo.is_empty() {
        // Only the formatting changed, or the file was put back as it was.
        if !was_broken {
            return Ok(None);
        }
        open.revision += 1;
        return Ok(Some(open.state(path, None)));
    }
    let made = Made {
        author: ON_DISK.into(),
        label: "Edited the file".into(),
        touched: touched(&redo),
    };
    open.push(Entry {
        author: ON_DISK.into(),
        label: "Edited the file".into(),
        undo: diff(&new, &open.doc),
        redo,
        at: crate::projects::now(),
    });
    open.doc = new;
    open.revision += 1;
    Ok(Some(open.state(path, Some(made))))
}

/// A design file's bytes as a document that holds together, or why not, as a sentence naming the file.
fn parse(bytes: &[u8], relative: &str) -> Result<Doc> {
    serde_json::from_slice::<Doc>(bytes)
        .map_err(|e| e.to_string())
        .and_then(|doc| doc.validate().map(|()| doc))
        .map_err(|e| format!("{relative} can't be read: {e}"))
}

/// Writes the document pretty-printed with a trailing newline, through a temporary file renamed into place so that
/// whoever watches the file never reads half of it. Returns the hash of the bytes written.
fn write(path: &Path, doc: &Doc) -> Result<[u8; 32]> {
    let rel = relative(path);
    let failed = |e: std::io::Error| format!("Could not write {rel}: {e}");
    let mut text = serde_json::to_string_pretty(doc).map_err(|e| format!("Could not write {rel}: {e}"))?;
    text.push('\n');
    let dir = path.parent().ok_or_else(|| format!("Could not write {rel}."))?;
    fs::create_dir_all(dir).map_err(failed)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let temp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    fs::write(&temp, &text).map_err(failed)?;
    if let Err(e) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(failed(e));
    }
    Ok(hash(text.as_bytes()))
}

fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// The file below its root: design files always sit in the root's `design/` folder.
fn relative(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    format!("design/{name}")
}

/// Tells the view (`ava://design`); tests pass no app.
fn emit(app: Option<&AppHandle>, state: &DesignState) {
    if let Some(app) = app {
        let _ = app.emit("ava://design", state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::model::Node;
    use serde_json::{Value, json};

    /// A fresh folder of its own for one test.
    fn scratch(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ava-design-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn node(v: Value) -> Node {
        serde_json::from_value(v).unwrap()
    }

    fn add_screen(id: &str) -> Change {
        Change::Add {
            node: node(json!({ "id": id, "type": "frame", "x": 0, "y": 0, "width": 390, "height": 844 })),
            parent: None,
            page: None,
            index: None,
        }
    }

    /// A design file made through `create`, so its bytes are the ones the backend writes.
    fn created(name: &str) -> (Designs, PathBuf) {
        let root = scratch(name);
        let path = file_path(&root, None).unwrap();
        let designs = Designs::default();
        designs.create(&path).unwrap();
        (designs, path)
    }

    #[test]
    fn apply_writes_file_and_undo_restores() {
        let (designs, path) = created("apply");
        let before = std::fs::read(&path).unwrap();
        let state = designs
            .apply(None, &path, "you", "Add a screen", vec![add_screen("s1")])
            .unwrap();
        assert!(state.doc.nodes.contains_key("s1"));
        assert_eq!(state.touched, ["s1"]);
        assert_eq!(state.author.as_deref(), Some("you"));
        assert!(state.can_undo && !state.can_redo);
        assert_eq!(state.relative, "design/app.design.json");
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(
            written.ends_with("}\n") && written.contains("\n  \"pages\""),
            "{written}"
        );
        let on_disk: Doc = serde_json::from_str(&written).unwrap();
        assert!(on_disk.nodes.contains_key("s1"));

        let undone = designs.undo(None, &path).unwrap();
        assert!(!undone.doc.nodes.contains_key("s1"));
        assert_eq!(undone.label.as_deref(), Some("Undo Add a screen"));
        assert!(!undone.can_undo && undone.can_redo);
        assert!(undone.revision > state.revision);
        assert_eq!(std::fs::read(&path).unwrap(), before);

        let redone = designs.redo(None, &path).unwrap();
        assert!(redone.doc.nodes.contains_key("s1"));
        assert_eq!(redone.label.as_deref(), Some("Redo Add a screen"));

        // A new batch after an undo drops the redo tail.
        designs.undo(None, &path).unwrap();
        let state = designs
            .apply(None, &path, "you", "Another", vec![add_screen("s2")])
            .unwrap();
        assert!(!state.can_redo);
        let history = designs.history(&path);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].label, "Another");
        assert!(!history[0].undone);
    }

    #[test]
    fn history_is_capped() {
        let (designs, path) = created("cap");
        for i in 0..205 {
            designs
                .apply(
                    None,
                    &path,
                    "you",
                    &format!("Screen {i}"),
                    vec![add_screen(&format!("s{i}"))],
                )
                .unwrap();
        }
        let history = designs.history(&path);
        assert_eq!(history.len(), 200);
        assert_eq!(history[0].label, "Screen 5");
    }

    #[test]
    fn refresh_turns_disk_edit_into_undoable_batch() {
        let (designs, path) = created("disk");
        designs
            .apply(None, &path, "you", "Add a screen", vec![add_screen("s1")])
            .unwrap();
        let earlier = std::fs::read(&path).unwrap();

        let mut edited: Value = serde_json::from_slice(&earlier).unwrap();
        edited["nodes"]["s1"]["name"] = json!("Login");
        std::fs::write(&path, serde_json::to_vec(&edited).unwrap()).unwrap();

        let state = designs.refresh(None, &path).unwrap();
        assert_eq!(state.doc.nodes["s1"].name, "Login");
        assert_eq!(state.author.as_deref(), Some("on disk"));
        assert_eq!(state.touched, ["s1"]);
        let history = designs.history(&path);
        assert_eq!(history.len(), 2);
        assert_eq!(history[1].author, "on disk");

        // Nothing changed since: a second refresh leaves the history alone.
        let again = designs.refresh(None, &path).unwrap();
        assert_eq!(again.revision, state.revision);
        assert_eq!(designs.history(&path).len(), 2);

        let undone = designs.undo(None, &path).unwrap();
        assert_eq!(undone.doc.nodes["s1"].name, "");
        assert_eq!(std::fs::read(&path).unwrap(), earlier);
    }

    #[test]
    fn broken_file_blocks_writes() {
        let (designs, path) = created("broken");
        let good = designs
            .apply(None, &path, "you", "Add a screen", vec![add_screen("s1")])
            .unwrap();

        std::fs::write(&path, b"{\"version\":").unwrap();
        let state = designs.refresh(None, &path).unwrap();
        let broken = state.broken.clone().unwrap();
        assert!(broken.starts_with("design/app.design.json can't be read: "), "{broken}");
        assert_eq!(state.doc, good.doc);

        let e = designs
            .apply(None, &path, "you", "Another", vec![add_screen("s2")])
            .unwrap_err();
        assert!(e.contains("can't be read"), "{e}");
        assert!(designs.undo(None, &path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"version\":");

        // A file that parses but does not hold together is broken too.
        let mut bad: Value = serde_json::to_value(&good.doc).unwrap();
        bad["pages"][0]["children"] = json!(["nobody"]);
        std::fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
        assert!(designs.refresh(None, &path).unwrap().broken.is_some());

        let mut fixed = good.doc.clone();
        fixed.nodes.get_mut("s1").unwrap().name = "Fixed".into();
        std::fs::write(&path, serde_json::to_vec(&fixed).unwrap()).unwrap();
        let state = designs.refresh(None, &path).unwrap();
        assert_eq!(state.broken, None);
        assert_eq!(state.doc, fixed);
        designs
            .apply(None, &path, "you", "Another", vec![add_screen("s2")])
            .unwrap();
    }

    #[test]
    fn deleted_file_is_broken_and_not_written_back() {
        let (designs, path) = created("deleted");
        std::fs::remove_file(&path).unwrap();
        let state = designs.refresh(None, &path).unwrap();
        assert_eq!(state.broken.as_deref(), Some("design/app.design.json was deleted."));
        assert!(
            designs
                .apply(None, &path, "you", "Add", vec![add_screen("s1")])
                .is_err()
        );
        assert!(!path.exists());
    }

    #[test]
    fn open_missing_file_says_no_design_yet() {
        let root = scratch("missing");
        let path = file_path(&root, Some("design/home.design.json")).unwrap();
        assert_eq!(Designs::default().open(&path).unwrap_err(), "No design yet");
    }

    #[test]
    fn a_recreated_file_keeps_counting_revisions() {
        let (designs, path) = created("recreate");
        let state = designs
            .apply(None, &path, "you", "Add a screen", vec![add_screen("s1")])
            .unwrap();
        std::fs::remove_file(&path).unwrap();
        let deleted = designs.refresh(None, &path).unwrap();
        assert!(deleted.broken.is_some());
        let again = designs.create(&path).unwrap();
        assert!(again.revision > deleted.revision && deleted.revision > state.revision);
    }

    #[test]
    fn create_refuses_an_existing_file() {
        let (designs, path) = created("exists");
        let e = designs.create(&path).unwrap_err();
        assert!(e.contains("already exists"), "{e}");
    }

    #[test]
    fn batch_on_removed_node_is_refused() {
        let (designs, path) = created("removed");
        designs
            .apply(None, &path, "you", "Add a screen", vec![add_screen("n")])
            .unwrap();
        designs
            .apply(
                None,
                &path,
                "Claude",
                "Remove it",
                vec![Change::Remove { id: "n".into() }],
            )
            .unwrap();
        let before = std::fs::read(&path).unwrap();
        let e = designs
            .apply(
                None,
                &path,
                "you",
                "Rename",
                vec![Change::Set {
                    id: "n".into(),
                    attr: "name".into(),
                    value: json!("Login"),
                }],
            )
            .unwrap_err();
        assert!(e.contains("no longer exists"), "{e}");
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(designs.history(&path).len(), 2);
    }

    #[test]
    fn root_for_routes_by_branch() {
        let dir = scratch("routes");
        let main = dir.join("main");
        let worktree = dir.join("feat-x");
        std::fs::create_dir_all(&main).unwrap();
        std::fs::create_dir_all(&worktree).unwrap();
        let store = Store::open(dir.join("ava-test.json")).unwrap();
        let project: crate::store::Project = serde_json::from_value(json!({
            "id": "p1",
            "name": "Halden",
            "createdAt": 0,
            "path": main.to_string_lossy(),
            "sessions": [{
                "id": "s1",
                "name": "x",
                "path": worktree.to_string_lossy(),
                "branch": "feat/x",
                "base": "main",
                "createdAt": 0
            }]
        }))
        .unwrap();
        store
            .write(|d| {
                d.projects.push(project);
                Ok(())
            })
            .unwrap();
        assert_eq!(root_for(&store, "p1", Some("feat/x")).unwrap(), worktree);
        assert_eq!(root_for(&store, "p1", Some("feat/y")).unwrap(), main);
        assert_eq!(root_for(&store, "p1", None).unwrap(), main);
    }

    #[test]
    fn file_path_refuses_escapes() {
        let root = Path::new("/r");
        assert_eq!(file_path(root, None).unwrap(), root.join("design/app.design.json"));
        assert_eq!(
            file_path(root, Some("design/home.design.json")).unwrap(),
            root.join("design/home.design.json")
        );
        for bad in [
            "../x.design.json",
            "design/a.json",
            "design/../x.design.json",
            "design/a/b.design.json",
            "x.design.json",
            "design/.design.json",
            "/design/a.design.json",
        ] {
            assert!(file_path(root, Some(bad)).is_err(), "{bad}");
        }
    }
}
