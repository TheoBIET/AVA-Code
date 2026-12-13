//! The Design view's tools on AVA's MCP server (`board.rs`): agents read and draw designs through them, and every
//! write is one batch through the same pipeline as the user's hand edits.

use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};

use super::capture::Shot;
use super::change::{ATTRS, Change, Mode};
use super::codegen::{self, Format};
use super::docs::{self, Designs};
use super::model::{Doc, Node};
use super::tokens;
use crate::board::Caller;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How deep `design_get` shows children in full when the agent does not say.
const DEFAULT_DEPTH: u64 = 3;
/// How long the UI has to take a screenshot.
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(15);
/// The largest image `design_add_image` takes.
const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// The extensions `design_add_image` takes, by what they are.
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];

/// What a tool call needs: the store, the open designs, who calls, and how to take a screenshot.
pub struct Ctx<'a> {
    pub store: &'a Store,
    pub designs: &'a Designs,
    pub caller: &'a Caller,
    /// Takes a PNG of `node` in the design file at the path, through the UI.
    pub capture: &'a dyn Fn(&Path, &str) -> Result<Shot>,
    /// The user's home folder: `design_add_image` only copies files from inside it. `None` refuses every path.
    pub home: Option<PathBuf>,
    /// Tells the view about each batch; tests pass none.
    pub app: Option<&'a AppHandle>,
}

/// Runs a design tool for an MCP caller and returns its content blocks.
pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<Vec<Value>> {
    let store = app.state::<Store>();
    let designs = app.state::<Designs>();
    // The `Designs` lock is never held here: `run` takes it only inside each call to `Designs`.
    let capture = |file: &Path, node: &str| super::capture::request(app, file, node, CAPTURE_TIMEOUT);
    let ctx = Ctx {
        store: &store,
        designs: &designs,
        caller,
        capture: &capture,
        home: std::env::var_os("HOME").map(PathBuf::from),
        app: Some(app),
    };
    run(name, args, &ctx)
}

/// Runs a design tool and returns its MCP content blocks.
pub fn run(name: &str, args: &Value, ctx: &Ctx) -> Result<Vec<Value>> {
    let target = Target::of(args, ctx)?;
    match name {
        "design_list_files" => text(json!(docs::list(&target.root))),
        "design_get" => {
            let doc = target.doc(ctx)?;
            let depth = args.get("depth").and_then(Value::as_u64).unwrap_or(DEFAULT_DEPTH);
            match str_arg(args, "node") {
                Some(node) => {
                    if !doc.nodes.contains_key(node) {
                        return Err(missing(node));
                    }
                    text(compact(&doc, node, depth))
                }
                None => {
                    let pages: Vec<Value> = doc
                        .pages
                        .iter()
                        .map(|p| {
                            let screens: Vec<Value> = p.children.iter().map(|id| compact(&doc, id, depth)).collect();
                            json!({ "id": p.id, "name": p.name, "screens": screens })
                        })
                        .collect();
                    text(json!({ "pages": pages }))
                }
            }
        }
        "design_tokens" => {
            let doc = target.doc(ctx)?;
            let repo = tokens::read_repo_tokens(&target.root, &doc.theme_files);
            text(json!(merged_tokens(&doc, &repo)))
        }
        "design_screenshot" => {
            let node = required(args, "node")?;
            let doc = target.doc(ctx)?;
            let found = doc.nodes.get(node).ok_or_else(|| missing(node))?;
            let name = found.name.clone();
            let shot = (ctx.capture)(&target.path, node)?;
            let png = shot.png;
            let pixels = png_size(&png).ok_or("The screenshot is not a PNG.")?;
            // The size the design gives the node: what the UI measured, else the document's, else the PNG's own.
            let (w, h) = shot
                .size
                .or_else(|| found.width.zip(found.height))
                .unwrap_or((f64::from(pixels.0), f64::from(pixels.1)));
            let ratio = f64::from(pixels.0) / w.max(1.0);
            let label = if name.is_empty() { node } else { &name };
            Ok(vec![
                json!({
                    "type": "image",
                    "data": base64::engine::general_purpose::STANDARD.encode(&png),
                    "mimeType": "image/png",
                }),
                json!({ "type": "text", "text": format!("{label} {}×{} (PNG at {}×)", css(w), css(h), css(ratio)) }),
            ])
        }
        "design_code" => {
            let node = required(args, "node")?;
            let format: Format = match args.get("format") {
                None | Some(Value::Null) => Format::React,
                Some(v) => serde_json::from_value(v.clone()).map_err(|_| "`format` is react or html.".to_owned())?,
            };
            let doc = target.doc(ctx)?;
            let repo = tokens::read_repo_tokens(&target.root, &doc.theme_files);
            Ok(vec![
                json!({ "type": "text", "text": codegen::generate(&doc, node, &repo, format)? }),
            ])
        }
        "design_create_file" => {
            target.writable(ctx)?;
            let slug = crate::projects::slug(required(args, "name")?);
            if slug.is_empty() {
                return Err("Name the design.".into());
            }
            let path = docs::file_path(&target.root, Some(&format!("design/{slug}.design.json")))?;
            let state = ctx.designs.create(&path)?;
            text(json!({ "file": state.relative }))
        }
        "design_add" => {
            target.writable(ctx)?;
            // Another call may create the file in between; then it simply exists.
            if !target.path.exists()
                && let Err(e) = ctx.designs.create(&target.path)
                && !target.path.exists()
            {
                return Err(e);
            }
            let doc = target.doc(ctx)?;
            let specs = args
                .get("nodes")
                .and_then(Value::as_array)
                .filter(|n| !n.is_empty())
                .ok_or("`nodes` is a list of nodes to add.")?;
            let parent = str_arg(args, "parent");
            let page = str_arg(args, "page");
            let index = args.get("index").and_then(Value::as_u64).map(|i| i as usize);
            let mut flat = Flat {
                doc: &doc,
                changes: Vec::new(),
                ids: Vec::new(),
            };
            for (i, spec) in specs.iter().enumerate() {
                flat.add(spec, parent, page, index.map(|at| at + i))?;
            }
            let label = match specs.as_slice() {
                [one] => format!("Add {}", spec_label(one)),
                many => format!("Add {} nodes", many.len()),
            };
            let ids = flat.ids;
            target.apply(ctx, &label, flat.changes)?;
            text(json!({ "ids": ids }))
        }
        "design_update" => {
            let updates = args
                .get("updates")
                .and_then(Value::as_array)
                .filter(|u| !u.is_empty())
                .ok_or("`updates` is a list of { id, set: { attribute: value } }.")?;
            let mut changes = Vec::new();
            let mut ids = Vec::new();
            for update in updates {
                let id = required(update, "id")?;
                let set = update
                    .get("set")
                    .and_then(Value::as_object)
                    .ok_or_else(|| format!("The update of \"{id}\" needs `set`: {{ attribute: value }}."))?;
                for (attr, value) in set {
                    changes.push(Change::Set {
                        id: id.to_owned(),
                        attr: attr.clone(),
                        value: value.clone(),
                    });
                }
                ids.push(id);
            }
            let doc = target.doc(ctx)?;
            let label = format!("Update {}", nodes_label(&doc, &ids));
            target.apply(ctx, &label, changes)?;
            text(json!({ "updated": ids.len() }))
        }
        "design_move" => {
            let id = required(args, "id")?;
            let doc = target.doc(ctx)?;
            let label = format!("Move {}", nodes_label(&doc, &[id]));
            let change = Change::Move {
                id: id.to_owned(),
                parent: str_arg(args, "parent").map(Into::into),
                page: str_arg(args, "page").map(Into::into),
                index: args.get("index").and_then(Value::as_u64).map(|i| i as usize),
            };
            target.apply(ctx, &label, vec![change])?;
            text(json!({ "moved": id }))
        }
        "design_remove" => {
            let ids: Vec<&str> = args
                .get("ids")
                .and_then(Value::as_array)
                .map(|ids| ids.iter().filter_map(Value::as_str).collect())
                .filter(|ids: &Vec<&str>| !ids.is_empty())
                .ok_or("`ids` is a list of node ids.")?;
            let doc = target.doc(ctx)?;
            let label = format!("Remove {}", nodes_label(&doc, &ids));
            let changes = ids.iter().map(|id| Change::Remove { id: (*id).to_owned() }).collect();
            target.apply(ctx, &label, changes)?;
            text(json!({ "removed": ids.len() }))
        }
        "design_add_image" => {
            target.writable(ctx)?;
            let name = str_arg(args, "name");
            let src = match (str_arg(args, "path"), str_arg(args, "url")) {
                (Some(path), None) => {
                    let home = ctx.home.as_deref().ok_or("AVA can't tell where your home folder is.")?;
                    add_asset(&target.root, Path::new(path), name, Some(home))?
                }
                (None, Some(url)) => download_asset(&target.root, url, name)?,
                _ => return Err("Give either `path` (a file on this Mac) or `url`.".into()),
            };
            text(json!({ "src": src }))
        }
        "design_set_tokens" => {
            let mode: Mode = serde_json::from_value(args.get("mode").cloned().unwrap_or_default())
                .map_err(|_| "`mode` is light or dark.".to_owned())?;
            let tokens = args
                .get("tokens")
                .and_then(Value::as_object)
                .filter(|t| !t.is_empty())
                .ok_or("`tokens` is an object of { name: value }, null to remove one.")?;
            let mut changes = Vec::new();
            for (name, value) in tokens {
                let value = match value {
                    Value::Null => None,
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => return Err(format!("The token \"{name}\" takes a string, or null to remove it.")),
                };
                changes.push(Change::SetToken {
                    mode,
                    name: name.trim_start_matches("--").to_owned(),
                    value,
                });
            }
            target.apply(ctx, "Set tokens", changes)?;
            text(json!({ "set": tokens.len() }))
        }
        _ => Err(format!("There is no tool called {name}.")),
    }
}

/// The design file a call works on: its project, the copy of the repository (the caller's session worktree, else the
/// main one) and the file in it.
struct Target {
    project: String,
    root: PathBuf,
    path: PathBuf,
}

impl Target {
    fn of(args: &Value, ctx: &Ctx) -> Result<Target> {
        let project = match str_arg(args, "project") {
            Some(key) => ctx
                .store
                .read(|d| crate::board::position(&d.projects, key).map(|i| d.projects[i].id.clone()))?,
            None => ctx
                .caller
                .project
                .clone()
                .ok_or("Say which project: the project argument (an id or a name), or start the agent from AVA.")?,
        };
        // The caller's branch names a session of its own project only.
        let branch = ctx
            .caller
            .branch
            .as_deref()
            .filter(|_| ctx.caller.project.as_deref() == Some(project.as_str()));
        let root = docs::root_for(ctx.store, &project, branch)?;
        let path = docs::file_path(&root, str_arg(args, "file"))?;
        Ok(Target { project, root, path })
    }

    /// The document as it is now (read again if it changed on disk).
    fn doc(&self, ctx: &Ctx) -> Result<Doc> {
        Ok(ctx.designs.open(&self.path)?.doc)
    }

    /// Whether the caller may change this project's designs: the boards' rules (a disabled team member may not, nor
    /// an agent of another project unless the user linked them, nor an agent from outside AVA when the user said so).
    /// Every write checks it before touching a file; reads stay open, as the boards' do.
    fn writable(&self, ctx: &Ctx) -> Result<()> {
        let caller = ctx.caller;
        ctx.store.read(|d| {
            crate::board::check_member(d, caller)?;
            if crate::board::may_write(d, caller, &self.project) {
                return Ok(());
            }
            if caller.lead() {
                return Err(
                    "The lead may not change designs: the user turned it off in AVA, Settings, Integrations.".into(),
                );
            }
            let name_of = |id: &str| d.projects.iter().find(|p| p.id == id).map(|p| p.name.clone());
            let target = name_of(&self.project).unwrap_or_else(|| self.project.clone());
            Err(match caller.project.as_deref().and_then(name_of) {
                Some(from) => format!(
                    "You work in {from}: you may change its designs, not {target}'s. The user links projects in AVA, \
                     Settings, Integrations."
                ),
                None => format!(
                    "Only agents launched from a project in AVA may change designs; {target}'s are read-only here."
                ),
            })
        })
    }

    /// Applies one batch in the caller's name, if it may write.
    fn apply(&self, ctx: &Ctx, label: &str, changes: Vec<Change>) -> Result<()> {
        self.writable(ctx)?;
        let author = author(ctx, &self.project);
        ctx.designs
            .apply(ctx.app, &self.path, &author, label, changes)
            .map(|_| ())
    }
}

/// Who a batch is from, as the history and the live presence show it: the team member's name, else the agent AVA
/// started ("Claude"), else "Agent".
fn author(ctx: &Ctx, project: &str) -> String {
    let caller = ctx.caller;
    let member = caller.member_id().and_then(|m| {
        ctx.store.read(|d| {
            let p = d.projects.iter().find(|p| p.id == project)?;
            p.team
                .members
                .iter()
                .any(|x| x.id == m)
                .then(|| crate::bots::display_name(d, p, m))
        })
    });
    // A header that is not a plain id is not trusted as a name, as on the boards.
    let agent = caller
        .agent
        .as_deref()
        .filter(|a| !a.is_empty() && a.len() <= 32 && a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'));
    let name = member.unwrap_or_else(|| agent.unwrap_or("agent").to_owned());
    let mut chars = name.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => name,
    }
}

/// A string argument, `None` when missing or empty.
fn str_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn required<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    str_arg(args, key).ok_or_else(|| format!("`{key}` is missing."))
}

fn missing(id: &str) -> String {
    format!("There is no node \"{id}\" in this design: design_get lists them.")
}

/// One text block holding `value` as JSON.
fn text(value: Value) -> Result<Vec<Value>> {
    Ok(vec![json!({ "type": "text", "text": value.to_string() })])
}

/// A node as `design_get` shows it: its fields as in the file (defaults left out) without `parent`, children nested,
/// `depth` levels of them in full and the ones below as summaries.
fn compact(doc: &Doc, id: &str, depth: u64) -> Value {
    let Some(node) = doc.nodes.get(id) else {
        return json!({ "id": id });
    };
    let mut value = serde_json::to_value(node).unwrap_or_default();
    if let Value::Object(fields) = &mut value {
        fields.remove("parent");
        if !node.children.is_empty() {
            let children = node
                .children
                .iter()
                .map(|c| {
                    if depth > 0 {
                        compact(doc, c, depth - 1)
                    } else {
                        summary(doc, c)
                    }
                })
                .collect();
            fields.insert("children".into(), Value::Array(children));
        }
    }
    value
}

/// A node too deep to show: what it is and how many children it has.
fn summary(doc: &Doc, id: &str) -> Value {
    match doc.nodes.get(id) {
        Some(n) => json!({ "id": n.id, "type": n.r#type, "name": n.name, "children": n.children.len() }),
        None => json!({ "id": id }),
    }
}

/// The design's tokens and the repository's, the repository's winning a name both have, each with its value in both
/// themes (resolved through `var()` when it can be).
fn merged_tokens(doc: &Doc, repo: &tokens::RepoTokens) -> Vec<Value> {
    let file = &doc.tokens;
    let names: BTreeSet<&String> = file
        .light
        .keys()
        .chain(file.dark.keys())
        .chain(repo.light.keys())
        .chain(repo.dark.keys())
        .collect();
    names
        .into_iter()
        .map(|name| {
            let from_repo = repo.light.contains_key(name) || repo.dark.contains_key(name);
            let (light, dark) = if from_repo {
                (&repo.light, &repo.dark)
            } else {
                (&file.light, &file.dark)
            };
            let value = |mode: Mode| {
                let raw = match mode {
                    Mode::Light => light.get(name),
                    Mode::Dark => dark.get(name).or_else(|| light.get(name)),
                };
                tokens::resolve(name, light, dark, mode).or_else(|| raw.cloned())
            };
            let mut entry = json!({
                "name": name,
                "light": value(Mode::Light),
                "dark": value(Mode::Dark),
                "source": if from_repo { "repo" } else { "file" },
            });
            if let Some(class) = repo.classes.get(name) {
                entry["class"] = json!(class);
            }
            entry
        })
        .collect()
}

/// A size in CSS pixels or a pixel ratio as text: whole numbers without decimals, others to one decimal.
fn css(value: f64) -> String {
    if (value - value.round()).abs() < 0.05 {
        format!("{}", value.round())
    } else {
        format!("{value:.1}")
    }
}

/// A PNG's width and height, from its IHDR chunk.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || &png[..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(png[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(png[20..24].try_into().ok()?);
    Some((w, h))
}

/// `design_add`'s node specs turned into `Add` changes, parents before their children.
struct Flat<'a> {
    doc: &'a Doc,
    changes: Vec<Change>,
    /// The ids added, depth-first in the order of the specs.
    ids: Vec<String>,
}

impl Flat<'_> {
    fn add(&mut self, spec: &Value, parent: Option<&str>, page: Option<&str>, index: Option<usize>) -> Result<()> {
        let Value::Object(fields) = spec else {
            return Err("Each node is an object: { type, name, … }.".into());
        };
        let mut fields = fields.clone();
        if fields.contains_key("parent") {
            return Err(
                "Leave `parent` out of a node: nest it in its parent's `children`, or give design_add `parent`.".into(),
            );
        }
        let children = match fields.remove("children") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(children)) => children,
            Some(_) => return Err("`children` is a list of nodes.".into()),
        };
        if !fields.get("type").is_some_and(Value::is_string) {
            return Err("Each node needs a `type`: frame, text, rect, ellipse, image or icon.".into());
        }
        // Serde would drop an unknown field quietly; a typo must not.
        if let Some(key) = fields
            .keys()
            .find(|k| !matches!(k.as_str(), "id" | "type") && !ATTRS.contains(&k.as_str()))
        {
            return Err(format!(
                "Unknown attribute \"{key}\". Known attributes: id, type, children, {}.",
                ATTRS.join(", ")
            ));
        }
        let id = match fields.get("id").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => id.to_owned(),
            _ => self.new_id(),
        };
        fields.insert("id".into(), json!(id));
        let node: Node = serde_json::from_value(Value::Object(fields)).map_err(|e| format!("Node \"{id}\": {e}"))?;
        self.ids.push(id.clone());
        self.changes.push(Change::Add {
            node,
            parent: parent.map(Into::into),
            page: page.map(Into::into),
            index,
        });
        for child in &children {
            self.add(child, Some(&id), None, None)?;
        }
        Ok(())
    }

    /// Eight hex characters no node of the design or of this batch has.
    fn new_id(&self) -> String {
        loop {
            let id = uuid::Uuid::new_v4().simple().to_string()[..8].to_owned();
            if !self.doc.nodes.contains_key(&id) && !self.ids.contains(&id) {
                return id;
            }
        }
    }
}

/// What a node spec is called in a batch's label: its name, else its type.
fn spec_label(spec: &Value) -> &str {
    str_arg(spec, "name")
        .or_else(|| str_arg(spec, "type"))
        .unwrap_or("node")
}

/// The nodes a batch is about, in its label: the one node's name, or how many.
fn nodes_label(doc: &Doc, ids: &[&str]) -> String {
    match ids {
        [id] => doc
            .nodes
            .get(*id)
            .map(|n| n.name.as_str())
            .filter(|n| !n.is_empty())
            .unwrap_or(id)
            .to_owned(),
        _ => format!("{} nodes", ids.len()),
    }
}

/// Copies the image at `source` into `design/assets/` below `root` and returns its `src`. With `within`, the file must
/// be inside that folder (an agent's call: the user's home).
pub fn add_asset(root: &Path, source: &Path, name: Option<&str>, within: Option<&Path>) -> Result<String> {
    let source = source
        .canonicalize()
        .map_err(|_| format!("{} does not exist.", source.display()))?;
    if let Some(home) = within {
        let home = home.canonicalize().map_err(|e| e.to_string())?;
        if !source.starts_with(&home) {
            return Err(format!(
                "{} is outside your home folder; only images inside it can be added.",
                source.display()
            ));
        }
    }
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| IMAGE_EXTENSIONS.contains(&e.as_str()))
        .ok_or_else(|| format!("{} is not an image (png, jpg, gif, webp or svg).", source.display()))?;
    let meta = fs::metadata(&source).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err(format!("{} is not a file.", source.display()));
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!("{} is larger than 10 MB.", source.display()));
    }
    let bytes = fs::read(&source).map_err(|e| e.to_string())?;
    let stem = source.file_stem().and_then(|s| s.to_str());
    save_asset(root, &bytes, name.or(stem), &ext)
}

/// Downloads the image at `url` into `design/assets/` below `root` and returns its `src`.
fn download_asset(root: &Path, url: &str, name: Option<&str>) -> Result<String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| format!("{url} is not a URL."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http and https images can be downloaded.".into());
    }
    let client = reqwest::blocking::Client::builder()
        .user_agent("AVA-Code")
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(parsed.clone())
        .send()
        .map_err(|e| format!("Can't download {url}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("{url} answered {}.", response.status()));
    }
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let ext = match kind.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        _ if kind.starts_with("image/") => return Err(format!("{url} is a {kind}, which designs don't take.")),
        _ => {
            return Err(format!(
                "{url} is not an image ({}).",
                if kind.is_empty() { "no type" } else { &kind }
            ));
        }
    };
    if response.content_length().is_some_and(|n| n > MAX_IMAGE_BYTES) {
        return Err(format!("{url} is larger than 10 MB."));
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Can't download {url}: {e}"))?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(format!("{url} is larger than 10 MB."));
    }
    let stem: Option<String> = parsed
        .path_segments()
        .and_then(|mut s| s.next_back())
        .and_then(|last| Path::new(last).file_stem())
        .and_then(|s| s.to_str())
        .map(str::to_owned);
    save_asset(root, &bytes, name.or(stem.as_deref()), ext)
}

/// Writes an image as `design/assets/<slug>-<8 hex>.<ext>` below `root` and returns that path.
fn save_asset(root: &Path, bytes: &[u8], base: Option<&str>, ext: &str) -> Result<String> {
    let slug: String = crate::projects::slug(base.unwrap_or_default())
        .chars()
        .take(40)
        .collect();
    let slug = match slug.trim_end_matches('-') {
        "" => "image",
        s => s,
    };
    let dir = root.join("design").join("assets");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let hex = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let file = format!("{slug}-{hex}.{ext}");
    fs::write(dir.join(&file), bytes).map_err(|e| e.to_string())?;
    Ok(format!("design/assets/{file}"))
}

/// The design tools, as `tools/list` lists them.
pub fn tools() -> Vec<Value> {
    let project = json!({
        "type": "string",
        "description": "The project's id or name; the one you were started in by default.",
    });
    let file = json!({
        "type": "string",
        "description": "The design file, design/<name>.design.json; design/app.design.json by default.",
    });
    // Every tool takes the project and the file, plus its own arguments.
    let schema = |props: Value, required: &[&str]| {
        let mut properties = Map::new();
        properties.insert("project".into(), project.clone());
        properties.insert("file".into(), file.clone());
        if let Value::Object(own) = props {
            properties.extend(own);
        }
        json!({ "type": "object", "properties": properties, "required": required })
    };
    let node_id = json!({ "type": "string", "description": "A node's id." });
    let index = json!({ "type": "integer", "minimum": 0, "description": "Position among the siblings; appended when left out." });
    vec![
        json!({
            "name": "design_list_files",
            "description": "The project's design files (design/*.design.json), each with its number of screens.",
            "inputSchema": schema(json!({}), &[]),
        }),
        json!({
            "name": "design_get",
            "description": "A design as compact JSON: without `node`, the pages and their screens; with `node`, that \
                node. Fields are as in the file (defaults left out), children nested, `depth` levels in full (3 by \
                default), deeper ones as { id, type, name, children: count }.",
            "inputSchema": schema(json!({
                "node": node_id,
                "depth": { "type": "integer", "minimum": 0, "description": "Levels of children shown in full; 3 by default." },
            }), &[]),
        }),
        json!({
            "name": "design_tokens",
            "description": "The theme's tokens: the design file's and the repository's CSS variables (the repository \
                wins a name both have), each { name, light, dark, source: repo|file, class? } where class is the \
                Tailwind colour suffix (bg-<class>). Use them as var(--name) in colours, radii and fonts.",
            "inputSchema": schema(json!({}), &[]),
        }),
        json!({
            "name": "design_screenshot",
            "description": "A PNG of a screen or a node as AVA renders it. Take one after drawing to check the result.",
            "inputSchema": schema(json!({ "node": node_id }), &["node"]),
        }),
        json!({
            "name": "design_code",
            "description": "A node as code: React + Tailwind (react, the default) or plain HTML/CSS (html), using the \
                repository's Tailwind colour classes for its tokens. A starting point to adapt to the repo's components.",
            "inputSchema": schema(json!({
                "node": node_id,
                "format": { "type": "string", "enum": ["react", "html"] },
            }), &["node"]),
        }),
        json!({
            "name": "design_create_file",
            "description": "Creates design/<slug of name>.design.json, blank with the default tokens. design_add \
                creates the default file by itself.",
            "inputSchema": schema(json!({ "name": { "type": "string" } }), &["name"]),
        }),
        json!({
            "name": "design_add",
            "description": "Adds nodes, whole subtrees at once (a screen arrives in one batch, which the user sees and \
                can undo). Without `parent`, each node is a screen on the page: give it a size, 390×844 for mobile or \
                1440×900 for desktop. A node: { id?, type: frame|text|rect|ellipse|image|icon, name, width, height, \
                sizing: { h, v: fixed|hug|fill }, layout: { mode: flex|none, direction: row|column, gap, padding: \
                [t,r,b,l], align, justify, wrap }, fills: [{ color }], strokes, radius: [tl,tr,br,bl], shadows, text, \
                font: { family, size, weight }, textAlign, src, fit, icon (a @getnothing/icons name, Phosphor's: magnifying-glass, gear, x), children: [nodes] }. Prefer \
                flex frames to absolute positions; colours as var(--token) (design_tokens). Returns the ids created, \
                parents first, in the order given.",
            "inputSchema": schema(json!({
                "parent": { "type": "string", "description": "The frame to add into; a new screen when left out." },
                "page": { "type": "string", "description": "The page of a new screen; the first one by default." },
                "index": index,
                "nodes": { "type": "array", "items": { "type": "object" }, "description": "The nodes, children nested." },
            }), &["nodes"]),
        }),
        json!({
            "name": "design_update",
            "description": "Changes attributes of nodes, in one batch: each update is { id, set: { attribute: value } }, \
                null clears one. Attributes are named as in design_get; move a node with design_move.",
            "inputSchema": schema(json!({
                "updates": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": { "id": { "type": "string" }, "set": { "type": "object" } },
                        "required": ["id", "set"],
                    },
                },
            }), &["updates"]),
        }),
        json!({
            "name": "design_move",
            "description": "Moves a node into the frame `parent`, or to the top of a page (a screen) when `parent` is \
                left out.",
            "inputSchema": schema(json!({
                "id": node_id,
                "parent": { "type": "string" },
                "page": { "type": "string" },
                "index": index,
            }), &["id"]),
        }),
        json!({
            "name": "design_remove",
            "description": "Removes nodes and everything inside them, in one batch.",
            "inputSchema": schema(json!({ "ids": { "type": "array", "items": { "type": "string" } } }), &["ids"]),
        }),
        json!({
            "name": "design_add_image",
            "description": "Copies an image (png, jpg, gif, webp, svg; 10 MB at most) from a path in your home folder \
                or downloads it from a URL into design/assets/, and returns the `src` to give an image node.",
            "inputSchema": schema(json!({
                "path": { "type": "string", "description": "A file on this Mac, inside the home folder." },
                "url": { "type": "string", "description": "An http(s) image." },
                "name": { "type": "string", "description": "What to call the file." },
            }), &[]),
        }),
        json!({
            "name": "design_set_tokens",
            "description": "Sets the design file's tokens of one theme, in one batch: { name: value }, names without \
                `--`, null removes one. The repository's own tokens are read-only and win over these.",
            "inputSchema": schema(json!({
                "mode": { "type": "string", "enum": ["light", "dark"] },
                "tokens": { "type": "object" },
            }), &["mode", "tokens"]),
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder of its own for one test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-design-mcp-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A store with one project `p1` whose folder is `main`, and a session on `feat/x` in `worktree`.
    fn setup(name: &str) -> (Store, PathBuf, PathBuf) {
        let dir = scratch(name);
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
        (store, main, worktree)
    }

    fn claude() -> Caller {
        Caller {
            project: Some("p1".into()),
            agent: Some("claude".into()),
            ..Default::default()
        }
    }

    fn no_capture(_: &Path, _: &str) -> Result<Shot> {
        Err("no capture in tests".into())
    }

    fn ctx<'a>(store: &'a Store, designs: &'a Designs, caller: &'a Caller) -> Ctx<'a> {
        Ctx {
            store,
            designs,
            caller,
            capture: &no_capture,
            home: None,
            app: None,
        }
    }

    /// The text of the first content block, parsed as JSON.
    fn json_of(blocks: &[Value]) -> Value {
        serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap()
    }

    fn login() -> Value {
        json!({ "nodes": [{
            "type": "frame", "name": "Login", "width": 390, "height": 844,
            "children": [
                { "type": "frame", "name": "Header", "children": [
                    { "type": "text", "name": "Title", "text": "Welcome" }
                ]}
            ]
        }]})
    }

    #[test]
    fn add_screen_writes_file() {
        let (store, main, _) = setup("add");
        let designs = Designs::default();
        let caller = claude();
        let args =
            json!({ "nodes": [{ "id": "login", "type": "frame", "name": "Login", "width": 390, "height": 844 }] });
        let out = run("design_add", &args, &ctx(&store, &designs, &caller)).unwrap();
        assert_eq!(json_of(&out)["ids"], json!(["login"]));
        let path = main.join("design/app.design.json");
        let doc: crate::design::model::Doc = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(doc.pages[0].children, ["login"]);
        assert_eq!(doc.nodes["login"].name, "Login");
        let history = designs.history(&path);
        assert_eq!(history.len(), 1, "one batch");
        assert_eq!(history[0].author, "Claude");
        assert_eq!(history[0].label, "Add Login");
    }

    #[test]
    fn add_nested_returns_ids() {
        let (store, main, _) = setup("nested");
        let designs = Designs::default();
        let caller = claude();
        let out = run("design_add", &login(), &ctx(&store, &designs, &caller)).unwrap();
        let ids: Vec<String> = serde_json::from_value(json_of(&out)["ids"].clone()).unwrap();
        assert_eq!(ids.len(), 3);
        assert!(ids.iter().all(|id| id.len() == 8), "{ids:?}");
        let path = main.join("design/app.design.json");
        let doc = designs.open(&path).unwrap().doc;
        assert_eq!(doc.nodes[&ids[0]].name, "Login");
        assert_eq!(doc.nodes[&ids[0]].parent, None);
        assert_eq!(doc.nodes[&ids[1]].parent.as_deref(), Some(ids[0].as_str()));
        assert_eq!(doc.nodes[&ids[2]].parent.as_deref(), Some(ids[1].as_str()));
        assert_eq!(doc.nodes[&ids[2]].text.as_deref(), Some("Welcome"));
        assert_eq!(designs.history(&path).len(), 1, "a whole screen is one batch");

        let e = run(
            "design_add",
            &json!({ "nodes": [{ "name": "No type" }] }),
            &ctx(&store, &designs, &caller),
        )
        .unwrap_err();
        assert!(e.contains("type"), "{e}");
    }

    #[test]
    fn update_and_get_round_trip() {
        let (store, _, _) = setup("update");
        let designs = Designs::default();
        let caller = claude();
        let c = ctx(&store, &designs, &caller);
        let ids = json_of(&run("design_add", &login(), &c).unwrap())["ids"].clone();
        let header = ids[1].as_str().unwrap();
        let title = ids[2].as_str().unwrap();
        let args = json!({ "updates": [
            { "id": header, "set": { "fills": [{ "color": "var(--primary)" }] } },
            { "id": title, "set": { "text": "Hello" } }
        ]});
        run("design_update", &args, &c).unwrap();

        let got = json_of(&run("design_get", &json!({ "node": ids[0] }), &c).unwrap());
        assert_eq!(got["name"], "Login");
        assert!(got.get("parent").is_none(), "no parent in the compact form");
        assert!(got.get("visible").is_none(), "defaults are left out");
        assert_eq!(got["children"][0]["fills"][0]["color"], "var(--primary)");
        assert_eq!(got["children"][0]["children"][0]["text"], "Hello");

        // Below `depth`, children are summaries.
        let shallow = json_of(&run("design_get", &json!({ "node": ids[0], "depth": 0 }), &c).unwrap());
        assert_eq!(
            shallow["children"][0],
            json!({ "id": header, "type": "frame", "name": "Header", "children": 1 })
        );

        // Without a node: the pages and their screens.
        let all = json_of(&run("design_get", &json!({}), &c).unwrap());
        assert_eq!(all["pages"][0]["screens"][0]["name"], "Login");

        let path = std::path::PathBuf::from(designs.open(&store_path(&store)).unwrap().file);
        assert_eq!(designs.history(&path)[1].label, "Update 2 nodes");
    }

    /// The default design file of `p1`'s main folder.
    fn store_path(store: &Store) -> PathBuf {
        crate::design::docs::file_path(&crate::design::docs::root_for(store, "p1", None).unwrap(), None).unwrap()
    }

    #[test]
    fn routes_to_session_worktree() {
        let (store, main, worktree) = setup("route");
        let designs = Designs::default();
        let caller = Caller {
            branch: Some("feat/x".into()),
            ..claude()
        };
        let args = json!({ "nodes": [{ "type": "frame", "name": "Login" }] });
        run("design_add", &args, &ctx(&store, &designs, &caller)).unwrap();
        assert!(worktree.join("design/app.design.json").is_file());
        assert!(!main.join("design/app.design.json").exists());
    }

    #[test]
    fn add_image_refuses_outside_home() {
        let (store, main, _) = setup("image");
        let home = scratch("home");
        let outside = scratch("outside");
        std::fs::write(home.join("logo.png"), b"png").unwrap();
        std::fs::write(home.join("notes.txt"), b"text").unwrap();
        std::fs::write(outside.join("logo.png"), b"png").unwrap();
        let designs = Designs::default();
        let caller = claude();
        let c = Ctx {
            home: Some(home.clone()),
            ..ctx(&store, &designs, &caller)
        };
        let path = |p: PathBuf| json!({ "path": p.to_string_lossy() });

        let e = run("design_add_image", &path(outside.join("logo.png")), &c).unwrap_err();
        assert!(e.contains("home"), "{e}");
        let e = run("design_add_image", &path(home.join("notes.txt")), &c).unwrap_err();
        assert!(e.contains("image"), "{e}");
        // A path that climbs out of the home folder is outside too.
        let climb = home.join("..").join(outside.file_name().unwrap()).join("logo.png");
        assert!(run("design_add_image", &path(climb), &c).is_err());

        let out = run("design_add_image", &path(home.join("logo.png")), &c).unwrap();
        let src = json_of(&out)["src"].as_str().unwrap().to_owned();
        assert!(src.starts_with("design/assets/logo-") && src.ends_with(".png"), "{src}");
        assert_eq!(std::fs::read(main.join(&src)).unwrap(), b"png");
    }

    /// The first bytes of a PNG `w` by `h` pixels: enough for its size to be read.
    fn png_header(w: u32, h: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend_from_slice(&w.to_be_bytes());
        bytes.extend_from_slice(&h.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes
    }

    #[test]
    fn screenshot_returns_image_block() {
        let (store, _, _) = setup("shot");
        let designs = Designs::default();
        let caller = claude();
        let c = ctx(&store, &designs, &caller);
        let ids = json_of(&run("design_add", &login(), &c).unwrap())["ids"].clone();
        let asked = std::sync::Mutex::new(None);
        let capture = |file: &Path, node: &str| {
            *asked.lock().unwrap() = Some((file.to_path_buf(), node.to_owned()));
            Ok(Shot {
                png: png_header(780, 1688),
                size: Some((390.0, 844.0)),
            })
        };
        let c = Ctx {
            capture: &capture,
            ..ctx(&store, &designs, &caller)
        };
        let out = run("design_screenshot", &json!({ "node": ids[0] }), &c).unwrap();
        assert_eq!(out[0]["type"], "image");
        assert_eq!(out[0]["mimeType"], "image/png");
        let data = base64::engine::general_purpose::STANDARD
            .decode(out[0]["data"].as_str().unwrap())
            .unwrap();
        assert_eq!(data, png_header(780, 1688));
        assert_eq!(out[1]["text"], "Login 390×844 (PNG at 2×)");
        let (file, node) = asked.lock().unwrap().clone().unwrap();
        assert_eq!(file, store_path(&store));
        assert_eq!(node, ids[0].as_str().unwrap());

        // Without a measured size the document's is reported.
        let bare = |_: &Path, _: &str| {
            Ok(Shot {
                png: png_header(390, 844),
                size: None,
            })
        };
        let c1 = Ctx {
            capture: &bare,
            ..ctx(&store, &designs, &caller)
        };
        let out = run("design_screenshot", &json!({ "node": ids[0] }), &c1).unwrap();
        assert_eq!(out[1]["text"], "Login 390×844 (PNG at 1×)");

        let e = run("design_screenshot", &json!({ "node": "nope" }), &c).unwrap_err();
        assert!(e.contains("nope"), "{e}");
    }

    #[test]
    fn unknown_attr_error_lists_known() {
        let (store, _, _) = setup("attr");
        let designs = Designs::default();
        let caller = claude();
        let c = ctx(&store, &designs, &caller);
        let ids = json_of(&run("design_add", &login(), &c).unwrap())["ids"].clone();
        let args = json!({ "updates": [{ "id": ids[0], "set": { "colour": "red" } }] });
        let e = run("design_update", &args, &c).unwrap_err();
        assert!(e.contains("colour") && e.contains("fills"), "{e}");
        // A node spec with an unknown field is refused the same way.
        let args = json!({ "nodes": [{ "type": "rect", "colour": "red" }] });
        let e = run("design_add", &args, &c).unwrap_err();
        assert!(e.contains("colour") && e.contains("fills"), "{e}");
    }

    #[test]
    fn project_comes_from_the_caller_or_the_argument() {
        let (store, main, _) = setup("project");
        let designs = Designs::default();
        let nobody = Caller::default();
        let args = json!({ "nodes": [{ "type": "frame", "name": "A" }] });
        let e = run("design_add", &args, &ctx(&store, &designs, &nobody)).unwrap_err();
        assert!(e.contains("project"), "{e}");
        let named = json!({ "project": "halden", "nodes": [{ "type": "frame", "name": "A" }] });
        run("design_add", &named, &ctx(&store, &designs, &nobody)).unwrap();
        let path = main.join("design/app.design.json");
        assert_eq!(designs.history(&path)[0].author, "Agent");
    }

    #[test]
    fn writes_follow_board_access() {
        let (store, main, _) = setup("access");
        let other = main.parent().unwrap().join("other");
        std::fs::create_dir_all(&other).unwrap();
        let home = scratch("access-home");
        std::fs::write(home.join("logo.png"), b"png").unwrap();
        store
            .write(|d| {
                let p2: crate::store::Project = serde_json::from_value(json!({
                    "id": "p2", "name": "Other", "createdAt": 0, "path": other.to_string_lossy(),
                }))
                .unwrap();
                d.projects.push(p2);
                d.projects[0].team = serde_json::from_value(json!({ "members": [
                    { "id": "m-off", "botId": "b", "createdAt": 1, "enabled": false }
                ]}))
                .unwrap();
                d.settings.board_access.outside = false;
                Ok(())
            })
            .unwrap();
        let designs = Designs::default();
        let caller = claude();
        let c = Ctx {
            home: Some(home.clone()),
            ..ctx(&store, &designs, &caller)
        };
        let screen = json!({ "type": "frame", "name": "A" });

        // An agent of p1 may not write into p2, which is not linked: no file, no asset, nothing created.
        let into_p2 = |extra: Value| {
            let mut args = json!({ "project": "p2" });
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            args
        };
        for (tool, extra) in [
            ("design_add", json!({ "nodes": [screen.clone()] })),
            ("design_create_file", json!({ "name": "Checkout" })),
            (
                "design_add_image",
                json!({ "path": home.join("logo.png").to_string_lossy() }),
            ),
            (
                "design_set_tokens",
                json!({ "mode": "light", "tokens": { "brand": "red" } }),
            ),
        ] {
            let e = run(tool, &into_p2(extra), &c).unwrap_err();
            assert!(e.contains("You work in Halden") && e.contains("Other"), "{tool}: {e}");
        }
        assert!(!other.join("design").exists(), "a refused write leaves nothing behind");

        // Reads stay open.
        assert!(run("design_list_files", &into_p2(json!({})), &c).is_ok());

        // Its own project, it may.
        run("design_add", &json!({ "nodes": [screen.clone()] }), &c).unwrap();
        assert!(main.join("design/app.design.json").is_file());

        // An agent from outside AVA, with `outside` off, may not.
        let outside = Caller::default();
        let args = json!({ "project": "p1", "nodes": [screen.clone()] });
        let e = run("design_add", &args, &ctx(&store, &designs, &outside)).unwrap_err();
        assert!(e.contains("Only agents launched from a project"), "{e}");

        // A team member the user disabled may not either.
        let disabled = Caller {
            member: Some("m-off".into()),
            ..claude()
        };
        let e = run(
            "design_add",
            &json!({ "nodes": [screen] }),
            &ctx(&store, &designs, &disabled),
        )
        .unwrap_err();
        assert!(e.contains("disabled"), "{e}");
        assert_eq!(designs.history(&main.join("design/app.design.json")).len(), 1);
    }

    #[test]
    fn tools_are_design_tools() {
        let all = tools();
        assert!(all.len() >= 12);
        let mut names = std::collections::BTreeSet::new();
        for tool in &all {
            let name = tool["name"].as_str().unwrap();
            assert!(name.starts_with("design_"), "{name}");
            assert!(names.insert(name.to_owned()), "{name} is listed twice");
            assert_eq!(tool["inputSchema"]["type"], "object", "{name}");
            assert!(tool["description"].as_str().is_some_and(|d| !d.is_empty()), "{name}");
        }
    }
}
