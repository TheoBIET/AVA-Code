//! The open canvases: where a design's canvas file lives (`.ava/design/canvas.json` in the session's folder), reading
//! and writing it, and its one linear history of batches, shared by everyone who edits it. Each history entry keeps the
//! canvas before and after the batch: the file is small and the history linear, so the "before" is the exact inverse.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::canvas::{CANVAS_FILE, Canvas};
use super::edit::{Change, apply_batch, touched};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The event that tells the UI a canvas changed; its payload is a `CanvasState`.
pub const EVENT: &str = "ava://design-canvas";
/// How many batches a canvas's history keeps; the oldest go first.
const HISTORY_CAP: usize = 200;
/// The author of a batch made from a change to the file on disk.
const ON_DISK: &str = "on disk";

/// The open canvases, by root folder.
#[derive(Default)]
pub struct Canvases(Mutex<HashMap<PathBuf, Open>>);

struct Open {
    /// The last canvas that read well (or was written).
    canvas: Canvas,
    /// `false` while `canvas` is only a blank stand-in: the file was already broken when first read, so the first good
    /// read becomes the canvas as it is, not a batch.
    loaded: bool,
    /// Whether the file exists (or existed and was deleted).
    exists: bool,
    /// Why the file on disk cannot be used, a sentence to show; nothing is written while it is set.
    broken: Option<String>,
    /// The SHA-256 of the bytes last read or written; a missing file has zeros.
    hash: [u8; 32],
    history: Vec<Entry>,
    /// How many batches of the history are in effect; the ones after it are undone and can be redone.
    cursor: usize,
    /// Counts the changes to this canvas's state since it was first opened; it only grows.
    revision: u64,
}

struct Entry {
    author: String,
    label: String,
    before: Canvas,
    after: Canvas,
    /// A change to the project's code instead (`source.rs`): the canvas is the same before and after.
    code: Option<CodeEdit>,
    /// Milliseconds since the Unix epoch.
    at: u64,
}

/// A source file's content before and after a change made by hand on the canvas.
pub struct CodeEdit {
    /// Below the root.
    pub file: String,
    pub before: String,
    pub after: String,
}

impl CodeEdit {
    /// Makes the file what it was before (`back`) or after, unless someone else changed it since.
    fn write(&self, root: &Path, back: bool) -> Result<()> {
        let (from, to) = if back {
            (&self.after, &self.before)
        } else {
            (&self.before, &self.after)
        };
        let path = root.join(&self.file);
        if fs::read_to_string(&path).ok().as_ref() != Some(from) {
            return Err(format!("{} changed since: undo it where it was changed.", self.file));
        }
        fs::write(&path, to).map_err(|e| format!("Could not write {}: {e}", self.file))
    }
}

/// What the UI shows of an open canvas; also the payload of `ava://design-canvas`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasState {
    pub root: String,
    /// The canvas file's absolute path.
    pub file: String,
    pub exists: bool,
    pub revision: u64,
    pub canvas: Canvas,
    pub broken: Option<String>,
    pub can_undo: bool,
    pub can_redo: bool,
    /// Who made the batch that produced this state; `None` when none did (the canvas was opened).
    pub author: Option<String>,
    pub label: Option<String>,
    pub touched: Vec<String>,
}

/// One batch of the history, as the history list shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub author: String,
    pub label: String,
    pub at: u64,
    /// Undone, so it can be redone.
    pub undone: bool,
}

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
                .and_then(|p| {
                    // A multi-repo session: its member in focus, where Design's canvas is.
                    let group = p.session_groups.iter().find(|g| g.branch == branch);
                    match group {
                        Some(g) => crate::session_groups::focus_member(p, g),
                        None => p.sessions.iter().find(|s| s.branch == branch),
                    }
                })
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

impl Canvases {
    /// Opens the canvas of `root` (or reads it again when it changed on disk). A missing file is a blank canvas that
    /// the first batch writes.
    pub fn open(&self, root: &Path) -> Result<CanvasState> {
        // The first open keeps `.ava/design/` out of git (outside the lock: it runs git), even for a file written by
        // hand. The project's pages, in `.ava/pages/`, are versioned.
        if !self.lock().contains_key(root) {
            crate::isolation::exclude_entry(root, ".ava/design/");
        }
        let mut map = self.lock();
        sync(&mut map, root)?;
        Ok(map[root].state(root, None))
    }

    /// Applies a batch all-or-nothing, writes the file and adds the batch to the history (dropping what was undone).
    /// An empty batch changes nothing. On a canvas whose file was deleted, the batch starts over: it goes on a blank
    /// canvas (shown even when the batch is refused) and its write is a new file.
    pub fn apply(
        &self,
        app: Option<&AppHandle>,
        root: &Path,
        author: &str,
        label: &str,
        changes: Vec<Change>,
    ) -> Result<CanvasState> {
        let mut map = self.lock();
        if let Some(state) = sync(&mut map, root)? {
            emit(app, &state);
        }
        if let Some(open) = map.get_mut(root)
            && open.broken.as_deref() == Some(deleted().as_str())
        {
            open.start_over();
            emit(app, &open.state(root, None));
        }
        let open = ready(&mut map, app, root)?;
        if changes.is_empty() {
            return Ok(open.state(root, None));
        }
        let next = apply_batch(&open.canvas, &changes)?;
        open.save(root, &next)?;
        let touched = touched(&changes);
        let before = std::mem::replace(&mut open.canvas, next.clone());
        open.push(Entry {
            author: author.to_owned(),
            label: label.to_owned(),
            before,
            after: next,
            code: None,
            at: crate::projects::now(),
        });
        let made = Made {
            author: author.to_owned(),
            label: label.to_owned(),
            touched,
        };
        Ok(open.changed(app, root, made))
    }

    /// Writes a change to the project's code and adds it to the history, between the canvas's own.
    pub fn code(
        &self,
        app: Option<&AppHandle>,
        root: &Path,
        author: &str,
        label: &str,
        edit: CodeEdit,
    ) -> Result<CanvasState> {
        let mut map = self.lock();
        let open = ready(&mut map, app, root)?;
        if edit.before == edit.after {
            return Ok(open.state(root, None));
        }
        edit.write(root, false)?;
        open.push(Entry {
            author: author.to_owned(),
            label: label.to_owned(),
            before: open.canvas.clone(),
            after: open.canvas.clone(),
            code: Some(edit),
            at: crate::projects::now(),
        });
        let made = Made {
            author: author.to_owned(),
            label: label.to_owned(),
            touched: Vec::new(),
        };
        Ok(open.changed(app, root, made))
    }

    /// Undoes the last batch in effect, whoever made it; the undo is `author`'s.
    pub fn undo(&self, app: Option<&AppHandle>, root: &Path, author: &str) -> Result<CanvasState> {
        self.step(app, root, author, true)
    }

    /// Redoes the first undone batch; the redo is `author`'s.
    pub fn redo(&self, app: Option<&AppHandle>, root: &Path, author: &str) -> Result<CanvasState> {
        self.step(app, root, author, false)
    }

    /// Reads the file again when its bytes changed: a good file becomes a batch authored `on disk`, a bad one marks
    /// the canvas broken and keeps the last good one. The state is the one the change produced, if any.
    pub fn refresh(&self, app: Option<&AppHandle>, root: &Path) -> Result<CanvasState> {
        let mut map = self.lock();
        match sync(&mut map, root)? {
            Some(state) => {
                emit(app, &state);
                Ok(state)
            }
            None => Ok(map[root].state(root, None)),
        }
    }

    /// The history, oldest first; empty when the canvas is not open.
    pub fn history(&self, root: &Path) -> Vec<HistoryItem> {
        self.lock().get(root).map_or_else(Vec::new, |open| {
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

    /// Forgets every canvas at or below `folder` (its session or project is going away): a folder later made at the
    /// same path opens fresh, and their histories are freed.
    pub fn forget(&self, folder: &Path) {
        self.lock().retain(|root, _| !root.starts_with(folder));
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, Open>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn step(&self, app: Option<&AppHandle>, root: &Path, author: &str, back: bool) -> Result<CanvasState> {
        let mut map = self.lock();
        let open = ready(&mut map, app, root)?;
        let index = if back {
            open.cursor.checked_sub(1).ok_or("Nothing to undo.")?
        } else if open.cursor < open.history.len() {
            open.cursor
        } else {
            return Err("Nothing to redo.".into());
        };
        let entry = &open.history[index];
        let (next, verb) = if back {
            (entry.before.clone(), "Undo")
        } else {
            (entry.after.clone(), "Redo")
        };
        // The step is its asker's; the batch's own author stays in the label when it is someone else.
        let label = if entry.author == author {
            format!("{verb} {}", entry.label)
        } else {
            format!("{verb} {} ({})", entry.label, entry.author)
        };
        let made = Made {
            author: author.to_owned(),
            label,
            touched: changed_ids(&open.canvas, &next),
        };
        match &entry.code {
            Some(code) => code.write(root, back)?,
            None => {
                open.save(root, &next)?;
                open.canvas = next;
            }
        }
        open.cursor = if back { index } else { index + 1 };
        Ok(open.changed(app, root, made))
    }
}

impl Open {
    fn blank() -> Open {
        Open {
            canvas: Canvas::new(),
            loaded: false,
            exists: false,
            broken: None,
            hash: [0; 32],
            history: Vec::new(),
            cursor: 0,
            revision: 0,
        }
    }

    /// Becomes a blank canvas never written, with no history; its revision still grows, so the UI takes the new state.
    fn start_over(&mut self) {
        let revision = self.revision + 1;
        *self = Open::blank();
        self.revision = revision;
    }

    fn state(&self, root: &Path, made: Option<Made>) -> CanvasState {
        let usable = self.broken.is_none();
        let (author, label, touched) = match made {
            Some(m) => (Some(m.author), Some(m.label), m.touched),
            None => (None, None, Vec::new()),
        };
        CanvasState {
            root: root.to_string_lossy().into_owned(),
            file: root.join(CANVAS_FILE).to_string_lossy().into_owned(),
            exists: self.exists,
            revision: self.revision,
            canvas: self.canvas.clone(),
            broken: self.broken.clone(),
            can_undo: usable && self.cursor > 0,
            can_redo: usable && self.cursor < self.history.len(),
            author,
            label,
            touched,
        }
    }

    /// Writes `canvas` as the file; the first write also keeps `.ava/design/` out of git.
    fn save(&mut self, root: &Path, canvas: &Canvas) -> Result<()> {
        self.hash = write(root, canvas)?;
        self.loaded = true;
        if !self.exists {
            self.exists = true;
            crate::isolation::exclude_entry(root, ".ava/design/");
        }
        Ok(())
    }

    /// Counts a change to the state, tells the UI and returns the new state.
    fn changed(&mut self, app: Option<&AppHandle>, root: &Path, made: Made) -> CanvasState {
        self.revision += 1;
        let state = self.state(root, Some(made));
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

/// Brings the open canvas in step with the disk (opening it if needed) and returns it, refusing a broken one. A
/// change read from disk is told to the UI first.
fn ready<'a>(map: &'a mut HashMap<PathBuf, Open>, app: Option<&AppHandle>, root: &Path) -> Result<&'a mut Open> {
    if let Some(state) = sync(map, root)? {
        emit(app, &state);
    }
    let open = map.get_mut(root).ok_or("No design yet")?;
    match &open.broken {
        Some(broken) => Err(broken.clone()),
        None => Ok(open),
    }
}

/// Reads the file when the canvas is not open or when its bytes changed since they were last read or written. Returns
/// the new state when an open canvas's state changed; a first read returns `None`.
fn sync(map: &mut HashMap<PathBuf, Open>, root: &Path) -> Result<Option<CanvasState>> {
    let path = root.join(CANVAS_FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Could not read {CANVAS_FILE}: {e}")),
    };
    let Some(open) = map.get_mut(root) else {
        let mut open = Open::blank();
        if let Some(bytes) = &bytes {
            open.exists = true;
            open.hash = hash(bytes);
            match parse(bytes) {
                Ok(canvas) => {
                    open.canvas = canvas;
                    open.loaded = true;
                }
                Err(e) => open.broken = Some(e),
            }
        }
        map.insert(root.to_path_buf(), open);
        return Ok(None);
    };
    let Some(bytes) = bytes else {
        // Never written yet and still missing: nothing to say.
        if !open.exists {
            return Ok(None);
        }
        // Deleted (a checkout of a branch without it, say): broken, and never written back behind the user's back.
        let deleted = deleted();
        if open.broken.as_ref() == Some(&deleted) {
            return Ok(None);
        }
        open.broken = Some(deleted);
        open.hash = [0; 32];
        open.revision += 1;
        return Ok(Some(open.state(root, None)));
    };
    let hash = hash(&bytes);
    if hash == open.hash && open.exists {
        return Ok(None);
    }
    open.hash = hash;
    open.exists = true;
    let new = match parse(&bytes) {
        Ok(canvas) => canvas,
        Err(e) => {
            if open.broken.as_ref() == Some(&e) {
                return Ok(None);
            }
            open.broken = Some(e);
            open.revision += 1;
            return Ok(Some(open.state(root, None)));
        }
    };
    let was_broken = open.broken.take().is_some();
    if !open.loaded {
        open.canvas = new;
        open.loaded = true;
        open.revision += 1;
        return Ok(Some(open.state(root, None)));
    }
    if new == open.canvas {
        // Only the formatting changed, or the file was put back as it was.
        if !was_broken {
            return Ok(None);
        }
        open.revision += 1;
        return Ok(Some(open.state(root, None)));
    }
    let touched = changed_ids(&open.canvas, &new);
    let before = std::mem::replace(&mut open.canvas, new.clone());
    open.push(Entry {
        author: ON_DISK.into(),
        label: "Edited the file".into(),
        before,
        after: new,
        code: None,
        at: crate::projects::now(),
    });
    open.revision += 1;
    let made = Made {
        author: ON_DISK.into(),
        label: "Edited the file".into(),
        touched,
    };
    Ok(Some(open.state(root, Some(made))))
}

/// Why a canvas whose file went away is not written: the next batch starts a new one.
fn deleted() -> String {
    format!("{CANVAS_FILE} was deleted; the next change starts a new canvas.")
}

/// The ids of what differs between two canvases (added or changed items, and comments, proofs, sections), sorted.
fn changed_ids(before: &Canvas, after: &Canvas) -> Vec<String> {
    fn items(canvas: &Canvas) -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        let mut put = |id: &str, value: serde_json::Result<String>| {
            map.insert(id.to_owned(), value.unwrap_or_default());
        };
        for page in &canvas.pages {
            put(&page.id, Ok(page.name.clone()));
            for s in &page.sections {
                put(&s.id, serde_json::to_string(s));
            }
            for f in &page.frames {
                put(&f.id, serde_json::to_string(f));
            }
            for i in &page.images {
                put(&i.id, serde_json::to_string(i));
            }
        }
        for c in &canvas.comments {
            put(&c.id, serde_json::to_string(c));
        }
        for p in &canvas.proofs {
            put(&p.id, serde_json::to_string(p));
        }
        map
    }
    let old = items(before);
    items(after)
        .into_iter()
        .filter(|(id, value)| old.get(id) != Some(value))
        .map(|(id, _)| id)
        .collect()
}

/// The file's bytes as a canvas that holds together, or why not, as a sentence naming the file.
fn parse(bytes: &[u8]) -> Result<Canvas> {
    serde_json::from_slice::<Canvas>(bytes)
        .map_err(|e| e.to_string())
        .and_then(|canvas| canvas.validate().map(|()| canvas))
        .map_err(|e| format!("{CANVAS_FILE} can't be read: {e}"))
}

/// Writes the canvas pretty-printed with a trailing newline, through a temporary file renamed into place so that
/// whoever watches the file never reads half of it. Returns the hash of the bytes written.
fn write(root: &Path, canvas: &Canvas) -> Result<[u8; 32]> {
    let failed = |e: std::io::Error| format!("Could not write {CANVAS_FILE}: {e}");
    let mut text = serde_json::to_string_pretty(canvas).map_err(|e| format!("Could not write {CANVAS_FILE}: {e}"))?;
    text.push('\n');
    let path = root.join(CANVAS_FILE);
    let dir = path.parent().ok_or_else(|| format!("Could not write {CANVAS_FILE}."))?;
    fs::create_dir_all(dir).map_err(failed)?;
    let temp = dir.join(format!(".canvas.json.{}.tmp", std::process::id()));
    fs::write(&temp, &text).map_err(failed)?;
    if let Err(e) = fs::rename(&temp, &path) {
        let _ = fs::remove_file(&temp);
        return Err(failed(e));
    }
    Ok(hash(text.as_bytes()))
}

fn hash(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// Tells the UI (`ava://design-canvas`); tests pass no app.
fn emit(app: Option<&AppHandle>, state: &CanvasState) {
    if let Some(app) = app {
        let _ = app.emit(EVENT, state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::layout::{NewFrame, frame_changes};
    use serde_json::{Value, json};

    fn scratch(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ava-canvas-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn add_frame(canvas: &Canvas, id: &str) -> Vec<Change> {
        let spec = NewFrame {
            url: "/checkout".into(),
            twin: Some("none".into()),
            ..Default::default()
        };
        frame_changes(canvas, &spec, &mut || id.to_owned()).unwrap().0
    }

    fn file(root: &Path) -> PathBuf {
        root.join(CANVAS_FILE)
    }

    #[test]
    fn the_first_batch_writes_the_file_and_undo_restores() {
        let root = scratch("first");
        let canvases = Canvases::default();
        let state = canvases.open(&root).unwrap();
        assert!(!state.exists && !state.can_undo);
        assert_eq!(state.canvas, Canvas::new());
        assert!(!file(&root).exists());

        let changes = add_frame(&state.canvas, "f1");
        let state = canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();
        assert!(state.exists && state.can_undo && !state.can_redo);
        assert_eq!(state.touched, ["f1"]);
        assert_eq!(state.author.as_deref(), Some("you"));
        let on_disk: Canvas = serde_json::from_slice(&std::fs::read(file(&root)).unwrap()).unwrap();
        assert_eq!(on_disk, state.canvas);
        assert_eq!(on_disk.pages[0].frames.len(), 1);

        let undone = canvases.undo(None, &root, "you").unwrap();
        assert_eq!(undone.canvas, Canvas::new());
        assert!(undone.can_redo && !undone.can_undo);
        assert!(undone.revision > state.revision);
        let redone = canvases.redo(None, &root, "you").unwrap();
        assert_eq!(redone.canvas, state.canvas);
        assert_eq!(redone.label.as_deref(), Some("Redo Add a frame"));
    }

    #[test]
    fn an_undo_is_made_by_whoever_asked() {
        let root = scratch("undo-author");
        let canvases = Canvases::default();
        let changes = add_frame(&canvases.open(&root).unwrap().canvas, "f1");
        canvases.apply(None, &root, "Claude", "added a frame", changes).unwrap();
        let undone = canvases.undo(None, &root, "you").unwrap();
        assert_eq!(undone.author.as_deref(), Some("you"));
        assert_eq!(undone.label.as_deref(), Some("Undo added a frame (Claude)"));
        let redone = canvases.redo(None, &root, "you").unwrap();
        assert_eq!(redone.label.as_deref(), Some("Redo added a frame (Claude)"));
    }

    #[test]
    fn history_is_capped_at_200() {
        let root = scratch("cap");
        let canvases = Canvases::default();
        let mut canvas = canvases.open(&root).unwrap().canvas;
        for i in 0..205 {
            let changes = add_frame(&canvas, &format!("f{i}"));
            canvas = canvases
                .apply(None, &root, "you", &format!("Frame {i}"), changes)
                .unwrap()
                .canvas;
        }
        let history = canvases.history(&root);
        assert_eq!(history.len(), HISTORY_CAP);
        assert_eq!(history[0].label, "Frame 5");
    }

    #[test]
    fn an_edit_on_disk_becomes_an_undoable_batch_by_on_disk() {
        let root = scratch("disk");
        let canvases = Canvases::default();
        let changes = add_frame(&canvases.open(&root).unwrap().canvas, "f1");
        canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();
        let earlier = std::fs::read(file(&root)).unwrap();

        let mut edited: Value = serde_json::from_slice(&earlier).unwrap();
        edited["pages"][0]["frames"][0]["name"] = json!("Login");
        std::fs::write(file(&root), serde_json::to_vec(&edited).unwrap()).unwrap();

        let state = canvases.refresh(None, &root).unwrap();
        assert_eq!(state.canvas.pages[0].frames[0].name, "Login");
        assert_eq!(state.author.as_deref(), Some(ON_DISK));
        assert_eq!(state.label.as_deref(), Some("Edited the file"));
        assert_eq!(state.touched, ["f1"]);
        assert_eq!(canvases.history(&root).len(), 2);

        let again = canvases.refresh(None, &root).unwrap();
        assert_eq!(again.revision, state.revision);
        assert_eq!(canvases.history(&root).len(), 2);

        let undone = canvases.undo(None, &root, "you").unwrap();
        assert_ne!(undone.canvas.pages[0].frames[0].name, "Login");
        assert_eq!(std::fs::read(file(&root)).unwrap(), earlier);
    }

    #[test]
    fn a_broken_file_keeps_the_last_good_canvas_and_blocks_writes() {
        let root = scratch("broken");
        let canvases = Canvases::default();
        let changes = add_frame(&canvases.open(&root).unwrap().canvas, "f1");
        let good = canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();

        std::fs::write(file(&root), b"{ half").unwrap();
        let state = canvases.refresh(None, &root).unwrap();
        let broken = state.broken.clone().unwrap();
        assert!(broken.contains("can't be read: "), "{broken}");
        assert_eq!(state.canvas, good.canvas);
        assert!(!state.can_undo);

        let changes = add_frame(&state.canvas, "f2");
        let e = canvases.apply(None, &root, "you", "More", changes).unwrap_err();
        assert_eq!(e, broken);
        assert_eq!(std::fs::read(file(&root)).unwrap(), b"{ half");

        // Fixed by hand: back in business.
        std::fs::write(file(&root), serde_json::to_vec(&good.canvas).unwrap()).unwrap();
        let state = canvases.refresh(None, &root).unwrap();
        assert_eq!(state.broken, None);
    }

    #[test]
    fn a_file_broken_from_the_start_loads_as_it_is_once_fixed() {
        let root = scratch("broken-first");
        std::fs::create_dir_all(file(&root).parent().unwrap()).unwrap();
        std::fs::write(file(&root), b"nope").unwrap();
        let canvases = Canvases::default();
        let state = canvases.open(&root).unwrap();
        assert!(state.broken.is_some() && state.exists);
        let mut fixed = Canvas::new();
        fixed.pages[0].name = "Home".into();
        std::fs::write(file(&root), serde_json::to_vec(&fixed).unwrap()).unwrap();
        let state = canvases.refresh(None, &root).unwrap();
        assert_eq!((state.broken, state.canvas), (None, fixed));
        assert!(canvases.history(&root).is_empty());
    }

    #[test]
    fn a_deleted_file_is_never_written_back_and_the_next_batch_starts_over() {
        let root = scratch("deleted");
        let canvases = Canvases::default();
        let changes = add_frame(&canvases.open(&root).unwrap().canvas, "f1");
        canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();
        std::fs::remove_file(file(&root)).unwrap();
        let state = canvases.refresh(None, &root).unwrap();
        assert!(state.broken.clone().unwrap().contains("was deleted"));
        assert!(!state.can_undo);
        assert!(canvases.undo(None, &root, "you").is_err());
        assert!(!file(&root).exists());

        // A batch on the deleted design (an edit of its frames) is refused, and shows the new blank canvas.
        let moved = vec![Change::RemoveFrame { id: "f1".into() }];
        assert!(canvases.apply(None, &root, "you", "Remove", moved).is_err());
        let blank = canvases.open(&root).unwrap();
        assert_eq!((blank.broken.as_deref(), blank.exists), (None, false));
        assert_eq!(blank.canvas, Canvas::new());
        assert!(blank.revision > state.revision);
        assert!(!file(&root).exists());

        // The next good one writes a new canvas with only itself in it.
        let changes = add_frame(&blank.canvas, "f2");
        let fresh = canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();
        assert_eq!(fresh.canvas.pages[0].frames.len(), 1);
        assert_eq!(fresh.canvas.pages[0].frames[0].id, "f2");
        assert!(fresh.exists && file(&root).exists());
        assert_eq!(canvases.history(&root).len(), 1);
    }

    #[test]
    fn a_forgotten_folder_opens_fresh() {
        let base = scratch("forget");
        let (session, other) = (base.join("session"), base.join("other"));
        std::fs::create_dir_all(&session).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let canvases = Canvases::default();
        for root in [&session, &other] {
            let changes = add_frame(&canvases.open(root).unwrap().canvas, "f1");
            canvases.apply(None, root, "you", "Add a frame", changes).unwrap();
        }
        // The session is removed, and a new one later gets the same path.
        canvases.forget(&session);
        std::fs::remove_dir_all(&session).unwrap();
        std::fs::create_dir_all(&session).unwrap();
        let state = canvases.open(&session).unwrap();
        assert_eq!((state.broken, state.exists), (None, false));
        assert_eq!(state.canvas, Canvas::new());
        assert!(canvases.history(&session).is_empty());
        // Others are kept.
        assert_eq!(canvases.history(&other).len(), 1);
    }

    #[test]
    fn fields_of_a_newer_build_survive_an_edit() {
        let root = scratch("newer");
        let newer = json!({
            "version": 1,
            "asks": [{"id": "a1"}],
            "pages": [{"id": "p1", "name": "Page 1", "frames": [
                {"id": "f1", "name": "Home", "url": "/", "x": 0, "y": 0, "width": 1440, "height": 900, "z": 0,
                 "review": {"state": "open"}}
            ]}],
            "comments": [{"id": "c1", "frame": "f1", "author": "you", "body": "Hi", "at": 1, "replies": [],
                          "kind": "ask"}],
            "proofs": [{"id": "pr1", "frame": "f1", "before": ".ava/design/captures/a-1.png", "author": "you",
                        "at": 1, "checks": 3}]
        });
        std::fs::create_dir_all(file(&root).parent().unwrap()).unwrap();
        std::fs::write(file(&root), serde_json::to_vec(&newer).unwrap()).unwrap();
        let canvases = Canvases::default();
        canvases.open(&root).unwrap();
        let rename = Change::UpdateFrame {
            id: "f1".into(),
            set: serde_json::from_value(json!({"name": "Start"})).unwrap(),
        };
        canvases.apply(None, &root, "you", "Rename", vec![rename]).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(file(&root)).unwrap()).unwrap();
        assert_eq!(written["asks"], json!([{"id": "a1"}]));
        assert_eq!(written["pages"][0]["frames"][0]["name"], "Start");
        assert_eq!(written["pages"][0]["frames"][0]["review"], json!({"state": "open"}));
        assert_eq!(written["comments"][0]["kind"], "ask");
        assert_eq!(written["proofs"][0]["checks"], 3);
    }

    #[test]
    fn writes_are_atomic_and_pretty_with_a_trailing_newline() {
        let root = scratch("atomic");
        let canvases = Canvases::default();
        let changes = add_frame(&canvases.open(&root).unwrap().canvas, "f1");
        canvases.apply(None, &root, "you", "Add a frame", changes).unwrap();
        let text = std::fs::read_to_string(file(&root)).unwrap();
        assert!(text.ends_with("}\n") && text.contains("\n  \"pages\""), "{text}");
        let left: Vec<_> = std::fs::read_dir(file(&root).parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(left.is_empty());
    }

    #[test]
    fn ava_folder_is_excluded_once() {
        let root = scratch("exclude");
        let git = |args: &[&str]| {
            assert!(
                crate::wsl::Command::new("git")
                    .args(args)
                    .current_dir(&root)
                    .output()
                    .unwrap()
                    .status
                    .success()
            )
        };
        git(&["init", "-q"]);
        let canvases = Canvases::default();
        let mut canvas = canvases.open(&root).unwrap().canvas;
        for id in ["f1", "f2"] {
            let changes = add_frame(&canvas, id);
            canvas = canvases.apply(None, &root, "you", id, changes).unwrap().canvas;
        }
        let exclude = std::fs::read_to_string(root.join(".git/info/exclude")).unwrap();
        assert_eq!(
            exclude.lines().filter(|l| l.trim() == ".ava/design/").count(),
            1,
            "{exclude}"
        );
    }

    #[test]
    fn a_canvas_already_there_is_excluded_when_first_opened() {
        let root = scratch("exclude-open");
        let status = crate::wsl::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&root)
            .status()
            .unwrap();
        assert!(status.success());
        std::fs::create_dir_all(file(&root).parent().unwrap()).unwrap();
        std::fs::write(file(&root), serde_json::to_vec(&Canvas::new()).unwrap()).unwrap();
        Canvases::default().open(&root).unwrap();
        let exclude = std::fs::read_to_string(root.join(".git/info/exclude")).unwrap_or_default();
        assert!(exclude.lines().any(|l| l.trim() == ".ava/design/"), "{exclude}");
    }
}
