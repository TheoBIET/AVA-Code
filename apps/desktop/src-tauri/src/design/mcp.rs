//! The canvas's tools on AVA's MCP server (`board.rs`): agents start the project's dev server, place frames of its
//! pages, capture them, read the user's comments and picks, and prove their changes. Every write is one batch through
//! `open::Canvases::apply` in the agent's name, so it is one undo step and the canvas outlines what it touched with its
//! name. Paths come from the canvas model, never from arguments: nothing is written outside the session's folder.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::canvas::{self, Canvas, Comment, Frame, Page, Proof, Reply, Section, preset};
use super::capture::{NO_ANSWER, Shot};
use super::edit::{Change, FramePatch, ImagePatch, SectionPatch, apply_batch};
use super::layout::{GAP, GROUP_GAP, NewFrame, SECTION_PAD, frame_changes, section_changes};
use super::media;
use super::open::{CanvasState, Canvases, root_for};
use super::server::{self, ServerState, ServerStatus};
use crate::board::Caller;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How long a capture may take: the UI loads a frame that is not on screen (up to 10 s), captures it (up to 20 s), and
/// may have others queued before it.
pub const CAPTURE_TIMEOUT: Duration = Duration::from_secs(45);
/// The pixel ratio of the captures agents get: one PNG pixel per CSS pixel keeps the images small.
const CAPTURE_RATIO: f64 = 1.0;
/// How many captures `design_comments` sends as images.
const COMMENT_IMAGES: usize = 6;
/// How many lines of the server's log `design_server_status` gives.
const LOG_LINES: usize = 30;
/// How many items an error lists before it points at the listing tool.
const LISTED: usize = 20;
/// A frame's side, in CSS pixels (the canvas's own bounds).
const FRAME_SIDE: (f64, f64) = (200.0, 4096.0);
/// A section's largest side.
const SECTION_SIDE: f64 = 20000.0;
const NOT_RUNNING: &str = "The dev server isn't running: call design_server_start.";
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Takes a PNG of the frame (of the element at the CSS selector when given) of the canvas at the root.
pub type CaptureFn<'a> = dyn Fn(&Path, &str, Option<&str>) -> Result<Shot> + 'a;
/// The status of the project's (first argument) dev server for the root; `true` starts it first.
pub type ServerFn<'a> = dyn Fn(&str, &Path, bool) -> Result<ServerStatus> + 'a;

/// What a tool call needs: the store, the open canvases, who calls, how to capture a frame and how to reach the dev
/// server (both through the app, stubs in tests).
pub struct Ctx<'a> {
    pub store: &'a Store,
    pub canvases: &'a Canvases,
    pub caller: &'a Caller,
    /// Captures through the UI.
    pub capture: &'a CaptureFn<'a>,
    pub server: &'a ServerFn<'a>,
    /// Tells the UI about each batch and task comment; tests pass none.
    pub app: Option<&'a AppHandle>,
}

/// Runs a design tool for an MCP caller and returns its content blocks.
pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<Vec<Value>> {
    let store = app.state::<Store>();
    let canvases = app.state::<Canvases>();
    // The canvas lock is never held here: `request` reads the canvas to tell the UI where the frame loads.
    let capture = |root: &Path, frame: &str, path: Option<&str>| {
        super::capture::request(app, root, frame, path, CAPTURE_RATIO, CAPTURE_TIMEOUT)
    };
    let server = |project: &str, root: &Path, start: bool| {
        if start {
            server::start(app, project, root)
        } else {
            Ok(server::status(app, root))
        }
    };
    let ctx = Ctx {
        store: &store,
        canvases: &canvases,
        caller,
        capture: &capture,
        server: &server,
        app: Some(app),
    };
    run(name, args, &ctx)
}

/// Runs a design tool and returns its MCP content blocks.
pub fn run(name: &str, args: &Value, ctx: &Ctx) -> Result<Vec<Value>> {
    let a = Args(checked(name, args)?);
    let target = Target::of(&a, ctx)?;
    match name {
        "design_server_start" => {
            target.writable(ctx)?;
            let status = (ctx.server)(&target.project, &target.root, true)?;
            Ok(vec![say(server_said(&status))])
        }
        "design_server_status" => {
            let s = (ctx.server)(&target.project, &target.root, false)?;
            let skip = s.log.len().saturating_sub(LOG_LINES);
            text(json!({
                "state": s.state,
                "url": s.upstream,
                "proxy": s.proxy,
                "exitCode": s.exit_code,
                "error": s.error,
                "log": s.log[skip..],
            }))
        }
        "design_frames" => {
            let canvas = target.canvas(ctx)?;
            let only = match a.given("page") {
                Some(page) => Some(page_of(&canvas, Some(page))?.id.clone()),
                None => None,
            };
            let pages: Vec<Value> = canvas
                .pages
                .iter()
                .filter(|p| only.as_ref().is_none_or(|id| &p.id == id))
                .map(|p| page_json(&canvas, p, &target))
                .collect();
            text(json!({ "root": target.root.to_string_lossy(), "pages": pages }))
        }
        "design_frame_add" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let page = page_of(&canvas, a.given("page"))?;
            if let Some(section) = a.given("section") {
                section_on(page, section)?;
            }
            let spec = NewFrame {
                page: Some(page.id.clone()),
                name: a.name("name")?,
                url: url_arg(a.required("url")?)?,
                preset: a.given("preset").map(Into::into),
                width: a.size("width", FRAME_SIDE)?,
                height: a.size("height", FRAME_SIDE)?,
                section: a.given("section").map(Into::into),
                variant: a.variant()?.flatten(),
                twin: a.given("twin").map(Into::into),
                x: a.num("x"),
                y: a.num("y"),
            };
            let mut fresh = Fresh::of(&canvas);
            let (changes, ids) = frame_changes(&canvas, &spec, &mut || fresh.id())?;
            let what = match ids.len() {
                1 => format!("added the frame {}", spec.name.as_deref().unwrap_or(&spec.url)),
                n => format!("added {n} frames"),
            };
            target.apply(ctx, &what, changes)?;
            text(json!({ "ids": ids }))
        }
        "design_frame_update" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let id = a.required("id")?;
            let changes = frame_update(&canvas, id, &a)?;
            let name = &frame_in(&canvas, id)?.1.name;
            target.apply(ctx, &format!("updated the frame {name}"), changes)?;
            text(json!({ "updated": id }))
        }
        "design_frame_remove" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let given = a.list("ids");
            if given.is_empty() {
                return Err("`ids` is a list of frame ids: design_frames lists them.".into());
            }
            let wanted: HashSet<&str> = given.iter().copied().collect();
            let mut changes = Vec::new();
            let mut removed: Vec<String> = Vec::new();
            for id in &given {
                let (_, frame) = frame_in(&canvas, id)?;
                // A twin goes with its main when both are named; a frame named twice goes once.
                let with_main = frame.twin_of.as_deref().is_some_and(|m| wanted.contains(m));
                if with_main || removed.iter().any(|r| r == id) {
                    continue;
                }
                changes.push(Change::RemoveFrame { id: (*id).to_owned() });
                removed.push((*id).to_owned());
                removed.extend(canvas.twins_of(id).iter().map(|t| t.id.clone()));
            }
            let what = match given.as_slice() {
                [one] => format!("removed the frame {}", frame_in(&canvas, one)?.1.name),
                _ => format!("removed {} frames", removed.len()),
            };
            target.apply(ctx, &what, changes)?;
            text(json!({ "removed": removed }))
        }
        "design_section_add" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let page = page_of(&canvas, a.given("page"))?;
            let name = a
                .name("name")?
                .ok_or("`name` is missing: the surface the section holds.")?;
            let mut fresh = Fresh::of(&canvas);
            let (mut changes, id) = section_changes(&canvas, Some(page.id.as_str()), &name, None, &mut || fresh.id())?;
            if let Some(Change::AddSection { section, .. }) = changes.first_mut() {
                section.x = a.num("x").unwrap_or(section.x);
                section.y = a.num("y").unwrap_or(section.y);
            }
            target.apply(ctx, &format!("added the section {name}"), changes)?;
            text(json!({ "id": id }))
        }
        "design_section_update" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let id = a.required("id")?;
            let (page, section) = section_in(&canvas, id)?;
            let changes = section_update(page, section, &a)?;
            target.apply(ctx, &format!("updated the section {}", section.name), changes)?;
            text(json!({ "updated": id }))
        }
        "design_section_remove" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let id = a.required("id")?;
            let (_, section) = section_in(&canvas, id)?;
            let change = Change::RemoveSection { id: id.to_owned() };
            target.apply(ctx, &format!("removed the section {}", section.name), vec![change])?;
            text(json!({ "removed": id }))
        }
        "design_capture" => {
            // A capture is a file in the session's folder: a write, as the boards count them.
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let (_, frame) = frame_in(&canvas, a.required("frame")?)?;
            let path = a.given("path");
            running(ctx, &target)?;
            let shot = take(ctx, &target, &frame.id, path)?;
            let file = media::save_capture(&target.root, &shot.png, &frame.name)?;
            let (w, h) = shot_size(&shot, frame);
            let what = match path {
                Some(path) => format!("{} {path}", frame.name),
                None => frame.name.clone(),
            };
            Ok(vec![
                image(&shot.png, "image/png", &target.abs(&file)),
                say(format!("{what} {}×{}, saved as {}", css(w), css(h), target.abs(&file))),
            ])
        }
        "design_comments" => {
            let canvas = target.canvas(ctx)?;
            let all = a.flag("resolved").unwrap_or(false);
            let frame = match a.given("frame") {
                Some(id) => Some(frame_in(&canvas, id)?.1.id.clone()),
                None => None,
            };
            let listed: Vec<&Comment> = canvas
                .comments
                .iter()
                .filter(|c| (all || !c.resolved) && frame.as_ref().is_none_or(|f| &c.frame == f))
                .collect();
            let value: Vec<Value> = listed.iter().map(|c| comment_json(&canvas, c, &target)).collect();
            let mut blocks = text(json!(value))?;
            let shown = listed.iter().filter_map(|c| Some((*c, c.capture.as_deref()?)));
            for (comment, capture) in shown.take(COMMENT_IMAGES) {
                if let Ok((bytes, mime)) = media::read(&target.root, capture) {
                    blocks.push(say(format!("The capture of comment {}:", comment.id)));
                    blocks.push(image(&bytes, mime, &target.abs(capture)));
                }
            }
            Ok(blocks)
        }
        "design_comment_reply" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let comment = comment_in(&canvas, a.required("id")?)?;
            let body = a
                .required("body")
                .map_err(|_| "`body` is empty: write the reply.".to_owned())?;
            if body.len() > canvas::MAX_BODY {
                return Err(format!("`body` is at most {} bytes.", canvas::MAX_BODY));
            }
            let reply = Reply {
                id: Fresh::of(&canvas).id(),
                author: target.author(ctx),
                body: body.to_owned(),
                at: crate::projects::now(),
            };
            let reply_id = reply.id.clone();
            let change = Change::ReplyComment {
                id: comment.id.clone(),
                reply,
            };
            let what = format!("replied to a comment on {}", frame_name(&canvas, &comment.frame));
            target.apply(ctx, &what, vec![change])?;
            text(json!({ "reply": reply_id }))
        }
        "design_comment_resolve" => {
            target.writable(ctx)?;
            let canvas = target.canvas(ctx)?;
            let comment = comment_in(&canvas, a.required("id")?)?;
            let resolved = a.flag("resolved").unwrap_or(true);
            let change = Change::ResolveComment {
                id: comment.id.clone(),
                resolved,
            };
            let verb = if resolved { "resolved" } else { "reopened" };
            let what = format!("{verb} a comment on {}", frame_name(&canvas, &comment.frame));
            target.apply(ctx, &what, vec![change])?;
            text(json!({ "id": comment.id, "resolved": resolved }))
        }
        "design_picks" => {
            let canvas = target.canvas(ctx)?;
            let picks: Vec<Value> = canvas
                .pages
                .iter()
                .flat_map(|p| p.sections.iter())
                .map(|s| {
                    let frame = canvas
                        .picks
                        .get(&s.id)
                        .and_then(|id| canvas.find_frame(id))
                        .map(|(_, f)| json!({ "id": f.id, "name": f.name, "url": f.url, "variant": f.variant }));
                    json!({ "section": { "id": s.id, "name": s.name }, "frame": frame })
                })
                .collect();
            text(json!(picks))
        }
        "design_proof" => proof(&a, &target, ctx),
        "design_references" => {
            let canvas = target.canvas(ctx)?;
            let images = canvas.pages.iter().flat_map(|p| p.images.iter().map(move |i| (p, i)));
            match a.given("id") {
                None => {
                    let list: Vec<Value> = images
                        .map(|(p, i)| {
                            json!({
                                "id": i.id, "name": i.name, "file": target.abs(&i.file), "width": i.width,
                                "height": i.height, "section": i.section, "page": p.id,
                            })
                        })
                        .collect();
                    text(json!(list))
                }
                Some(id) => {
                    let found = images.map(|(_, i)| i).find(|i| i.id == id);
                    let Some(found) = found else {
                        let known: Vec<String> = canvas
                            .pages
                            .iter()
                            .flat_map(|p| &p.images)
                            .map(|i| format!("{} ({})", i.id, i.name))
                            .collect();
                        return Err(listing(
                            &format!("There is no image \"{id}\""),
                            "Images",
                            &known,
                            "design_references",
                        ));
                    };
                    let (bytes, mime) = media::read(&target.root, &found.file)?;
                    Ok(vec![
                        say(format!("{} {}", found.name, target.abs(&found.file))),
                        image(&bytes, mime, &target.abs(&found.file)),
                    ])
                }
            }
        }
        _ => Err(format!("There is no tool called {name}.")),
    }
}

/// The copy of the repository a call works on: its project, and the caller's session worktree (`X-Ava-Branch`), else
/// the project's main copy.
struct Target {
    project: String,
    root: PathBuf,
}

impl Target {
    fn of(a: &Args, ctx: &Ctx) -> Result<Target> {
        let project = match a.given("project") {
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
        let root = root_for(ctx.store, &project, branch)?;
        Ok(Target { project, root })
    }

    /// The canvas as it is now (read again if it changed on disk; the last good one when the file is broken).
    fn canvas(&self, ctx: &Ctx) -> Result<Canvas> {
        Ok(ctx.canvases.open(&self.root)?.canvas)
    }

    /// A path below the root, as the agent can open it.
    fn abs(&self, relative: &str) -> String {
        self.root.join(relative).to_string_lossy().into_owned()
    }

    fn author(&self, ctx: &Ctx) -> String {
        author(ctx, &self.project)
    }

    /// Whether the caller may change this project's canvas: the boards' rules (a disabled team member may not, nor an
    /// agent of another project unless the user linked them, nor an agent from outside AVA when the user said so).
    /// Every write checks it before touching a file; reads stay open, as the boards' do.
    fn writable(&self, ctx: &Ctx) -> Result<()> {
        ctx.store.read(|d| may_change(d, ctx.caller, &self.project, "designs"))
    }

    /// Applies one batch in the caller's name, labelled "<author> <what>" in the history, if it may write.
    fn apply(&self, ctx: &Ctx, what: &str, changes: Vec<Change>) -> Result<CanvasState> {
        self.writable(ctx)?;
        let author = self.author(ctx);
        ctx.canvases
            .apply(ctx.app, &self.root, &author, &format!("{author} {what}"), changes)
    }
}

/// Whether the caller may change the project's `what` (its designs, its asks): the boards' rules, a refusal that says
/// why and how to fix it otherwise.
pub(crate) fn may_change(d: &crate::store::Data, caller: &Caller, project: &str, what: &str) -> Result<()> {
    crate::board::check_member(d, caller)?;
    if crate::board::may_write(d, caller, project) {
        return Ok(());
    }
    if caller.lead() {
        return Err(format!(
            "The lead may not change {what}: the user turned it off in AVA, Settings, Integrations."
        ));
    }
    let name_of = |id: &str| d.projects.iter().find(|p| p.id == id).map(|p| p.name.clone());
    let target = name_of(project).unwrap_or_else(|| project.to_owned());
    Err(match caller.project.as_deref().and_then(name_of) {
        Some(from) => format!(
            "You work in {from}: you may change its {what}, not {target}'s. The user links projects in AVA, Settings, \
             Integrations."
        ),
        None => format!("Only agents launched from a project in AVA may change {what}; {target}'s are read-only here."),
    })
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

/// A tool's arguments once checked against its schema: no unknown key, each of its type and among its values, the
/// required ones there. A `null` counts as left out.
struct Args(Map<String, Value>);

impl Args {
    fn has(&self, key: &str) -> bool {
        self.0.contains_key(key)
    }

    /// A string as given, empty included.
    fn text(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(Value::as_str)
    }

    /// A string, trimmed; `None` when missing or blank.
    fn given(&self, key: &str) -> Option<&str> {
        self.text(key).map(str::trim).filter(|s| !s.is_empty())
    }

    fn required(&self, key: &str) -> Result<&str> {
        self.given(key).ok_or_else(|| format!("`{key}` is missing."))
    }

    fn num(&self, key: &str) -> Option<f64> {
        self.0.get(key).and_then(Value::as_f64)
    }

    fn flag(&self, key: &str) -> Option<bool> {
        self.0.get(key).and_then(Value::as_bool)
    }

    fn list(&self, key: &str) -> Vec<&str> {
        let items = self.0.get(key).and_then(Value::as_array);
        items.into_iter().flatten().filter_map(Value::as_str).collect()
    }

    fn name(&self, key: &str) -> Result<Option<String>> {
        match self.given(key) {
            Some(name) if name.chars().count() > canvas::MAX_NAME => {
                Err(format!("`{key}` is at most {} characters.", canvas::MAX_NAME))
            }
            name => Ok(name.map(Into::into)),
        }
    }

    /// A side between `min` and `max` pixels.
    fn size(&self, key: &str, (min, max): (f64, f64)) -> Result<Option<f64>> {
        match self.num(key) {
            Some(v) if !(min..=max).contains(&v) => Err(format!("`{key}` is between {min} and {max} pixels; not {v}.")),
            v => Ok(v),
        }
    }

    /// `variant`: absent keeps (`None`), "" clears (`Some(None)`), a label sets.
    fn variant(&self) -> Result<Option<Option<String>>> {
        match self.text("variant").map(str::trim) {
            None => Ok(None),
            Some("") => Ok(Some(None)),
            Some(v) if v.chars().count() > canvas::MAX_VARIANT => Err(format!(
                "`variant` is a short label (A, B, C), at most {} characters.",
                canvas::MAX_VARIANT
            )),
            Some(v) => Ok(Some(Some(v.to_owned()))),
        }
    }
}

/// The arguments of `name` checked against its schema in `tools()`, so a typo or a wrong type never passes quietly.
fn checked(name: &str, args: &Value) -> Result<Map<String, Value>> {
    let all = tools();
    let tool = all.iter().find(|t| t["name"] == name).ok_or_else(|| {
        let names: Vec<&str> = all.iter().filter_map(|t| t["name"].as_str()).collect();
        format!(
            "There is no tool called {name}. The design tools: {}.",
            names.join(", ")
        )
    })?;
    let schema = &tool["inputSchema"];
    let props = schema["properties"].as_object().cloned().unwrap_or_default();
    let given = match args {
        Value::Object(map) => map.clone(),
        Value::Null => Map::new(),
        _ => return Err("The arguments are an object.".into()),
    };
    let mut out = Map::new();
    for (key, value) in given {
        if value.is_null() {
            continue;
        }
        let Some(prop) = props.get(&key) else {
            let known: Vec<&str> = props.keys().map(String::as_str).collect();
            return Err(format!(
                "{name} has no argument `{key}`. Its arguments: {}.",
                known.join(", ")
            ));
        };
        check_value(&key, prop, &value)?;
        out.insert(key, value);
    }
    let required = schema["required"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    for key in required {
        let present = match out.get(key) {
            Some(Value::String(s)) => !s.trim().is_empty(),
            Some(Value::Array(a)) => !a.is_empty(),
            Some(_) => true,
            None => false,
        };
        if !present {
            let about = props[key]["description"].as_str().unwrap_or_default();
            return Err(format!("`{key}` is missing. {about}").trim_end().to_owned());
        }
    }
    Ok(out)
}

fn check_value(key: &str, prop: &Value, value: &Value) -> Result<()> {
    let kind = prop["type"].as_str().unwrap_or_default();
    let fits = match kind {
        "string" => value.is_string(),
        "number" => value.as_f64().is_some_and(f64::is_finite),
        "boolean" => value.is_boolean(),
        "array" => value.as_array().is_some_and(|a| a.iter().all(Value::is_string)),
        _ => true,
    };
    if !fits {
        let wanted = match kind {
            "string" => "a string",
            "number" => "a number",
            "boolean" => "true or false",
            _ => "a list of strings",
        };
        return Err(format!("`{key}` is {wanted}, not {value}."));
    }
    if let Some(choices) = prop["enum"].as_array()
        && !choices.contains(value)
    {
        let names: Vec<&str> = choices.iter().filter_map(Value::as_str).collect();
        return Err(format!("`{key}` is one of {}; not {value}.", names.join(", ")));
    }
    Ok(())
}

/// A frame's `url`: a path of the app, as the canvas keeps it.
fn url_arg(url: &str) -> Result<String> {
    let bad = !url.starts_with('/')
        || url.starts_with("//")
        || url.len() > canvas::MAX_URL
        || url.chars().any(|c| c.is_whitespace() || c.is_control());
    if bad {
        return Err(format!(
            "`url` is a path of the app as its dev server serves it, starting with one / and without spaces (like \
             /checkout or /checkout?variant=b), not {url:?}."
        ));
    }
    Ok(url.to_owned())
}

/// Ids no item of the canvas has, nor any given out before.
struct Fresh(HashSet<String>);

impl Fresh {
    fn of(canvas: &Canvas) -> Fresh {
        let mut taken = HashSet::new();
        for p in &canvas.pages {
            taken.insert(p.id.clone());
            taken.extend(p.sections.iter().map(|s| s.id.clone()));
            taken.extend(p.frames.iter().map(|f| f.id.clone()));
            taken.extend(p.images.iter().map(|i| i.id.clone()));
        }
        for c in &canvas.comments {
            taken.insert(c.id.clone());
            taken.extend(c.replies.iter().map(|r| r.id.clone()));
        }
        taken.extend(canvas.proofs.iter().map(|p| p.id.clone()));
        Fresh(taken)
    }

    fn id(&mut self) -> String {
        loop {
            let id = uuid::Uuid::new_v4().simple().to_string()[..8].to_owned();
            if self.0.insert(id.clone()) {
                return id;
            }
        }
    }
}

/// "<what>. <Kind>: a, b, …; <tool> lists them." with the first few known items.
fn listing(what: &str, kind: &str, known: &[String], tool: &str) -> String {
    if known.is_empty() {
        return format!("{what}; there are none yet ({tool} lists them).");
    }
    let more = if known.len() > LISTED { ", …" } else { "" };
    let shown: Vec<&str> = known.iter().take(LISTED).map(String::as_str).collect();
    format!("{what}. {kind}: {}{more}; {tool} lists them.", shown.join(", "))
}

/// The page by id or name; the first one when not given.
fn page_of<'c>(canvas: &'c Canvas, given: Option<&str>) -> Result<&'c Page> {
    let Some(given) = given else {
        return canvas.pages.first().ok_or_else(|| "The canvas has no page.".into());
    };
    canvas
        .pages
        .iter()
        .find(|p| p.id == given || p.name.eq_ignore_ascii_case(given))
        .ok_or_else(|| {
            let known: Vec<String> = canvas.pages.iter().map(|p| format!("{} ({})", p.id, p.name)).collect();
            listing(
                &format!("There is no page \"{given}\""),
                "Pages",
                &known,
                "design_frames",
            )
        })
}

fn frame_in<'c>(canvas: &'c Canvas, id: &str) -> Result<(&'c Page, &'c Frame)> {
    canvas
        .pages
        .iter()
        .find_map(|p| p.frames.iter().find(|f| f.id == id).map(|f| (p, f)))
        .ok_or_else(|| {
            let known: Vec<String> = canvas
                .pages
                .iter()
                .flat_map(|p| &p.frames)
                .map(|f| format!("{} ({})", f.id, f.name))
                .collect();
            listing(
                &format!("There is no frame \"{id}\""),
                "Frames",
                &known,
                "design_frames",
            )
        })
}

fn frame_name<'c>(canvas: &'c Canvas, id: &str) -> &'c str {
    canvas
        .find_frame(id)
        .map_or("a removed frame", |(_, f)| f.name.as_str())
}

fn sections_known(sections: &[Section]) -> Vec<String> {
    sections.iter().map(|s| format!("{} ({})", s.id, s.name)).collect()
}

/// A section of `page`, for a frame going into it.
fn section_on<'p>(page: &'p Page, id: &str) -> Result<&'p Section> {
    page.sections.iter().find(|s| s.id == id).ok_or_else(|| {
        let what = format!("There is no section \"{id}\" on {}", page.name);
        match page.sections.as_slice() {
            [] => format!("{what}: design_section_add adds one."),
            all => format!(
                "{what}. Sections: {}; design_section_add adds one.",
                sections_known(all).join(", ")
            ),
        }
    })
}

fn section_in<'c>(canvas: &'c Canvas, id: &str) -> Result<(&'c Page, &'c Section)> {
    canvas
        .pages
        .iter()
        .find_map(|p| p.sections.iter().find(|s| s.id == id).map(|s| (p, s)))
        .ok_or_else(|| {
            let all: Vec<Section> = canvas.pages.iter().flat_map(|p| p.sections.clone()).collect();
            listing(
                &format!("There is no section \"{id}\""),
                "Sections",
                &sections_known(&all),
                "design_frames",
            )
        })
}

fn comment_in<'c>(canvas: &'c Canvas, id: &str) -> Result<&'c Comment> {
    canvas.comments.iter().find(|c| c.id == id).ok_or_else(|| {
        let open: Vec<String> = canvas
            .comments
            .iter()
            .filter(|c| !c.resolved)
            .map(|c| c.id.clone())
            .collect();
        listing(
            &format!("There is no comment \"{id}\""),
            "Open comments",
            &open,
            "design_comments",
        )
    })
}

/// The right and bottom edges of what is in the section, `skip` aside.
fn section_edges(page: &Page, section: &str, skip: &HashSet<&str>) -> Option<(f64, f64)> {
    let frames = page
        .frames
        .iter()
        .filter(|f| f.section.as_deref() == Some(section) && !skip.contains(f.id.as_str()))
        .map(|f| (f.x + f.width, f.y + f.height));
    let images = page
        .images
        .iter()
        .filter(|i| i.section.as_deref() == Some(section) && !skip.contains(i.id.as_str()))
        .map(|i| (i.x + i.width, i.y + i.height));
    frames.chain(images).reduce(|a, b| (a.0.max(b.0), a.1.max(b.1)))
}

/// The change that grows the section to hold what is in it, if it must.
fn grow_section(canvas: &Canvas, section: &str) -> Option<Change> {
    let (page, s) = section_in(canvas, section).ok()?;
    let (right, bottom) = section_edges(page, section, &HashSet::new())?;
    let width = (right + SECTION_PAD - s.x).min(SECTION_SIDE);
    let height = (bottom + SECTION_PAD - s.y).min(SECTION_SIDE);
    let set = SectionPatch {
        width: (width > s.width).then_some(width),
        height: (height > s.height).then_some(height),
        ..Default::default()
    };
    (set != SectionPatch::default()).then(|| Change::UpdateSection {
        id: section.to_owned(),
        set,
    })
}

/// `design_frame_update`'s batch: the frame's own changes, what its twins follow, the twin added, switched or removed,
/// and its section grown to hold it.
fn frame_update(canvas: &Canvas, id: &str, a: &Args) -> Result<Vec<Change>> {
    let (page, frame) = frame_in(canvas, id)?;
    if let Some(main) = &frame.twin_of {
        for key in ["url", "twin", "section", "variant"] {
            if a.has(key) {
                return Err(format!(
                    "\"{}\" is a twin of \"{main}\": it shows its main's {key}. Give `{key}` to its main, \"{main}\".",
                    frame.name
                ));
            }
        }
    }
    let mut set = FramePatch {
        name: a.name("name")?,
        url: a.given("url").map(url_arg).transpose()?,
        x: a.num("x"),
        y: a.num("y"),
        variant: a.variant()?,
        installed: a.flag("installed"),
        ..Default::default()
    };
    if let Some(p) = a.given("preset").and_then(preset) {
        set.width = Some(p.width);
        set.height = Some(p.height);
    }
    if let Some(w) = a.size("width", FRAME_SIDE)? {
        set.width = Some(w);
    }
    if let Some(h) = a.size("height", FRAME_SIDE)? {
        set.height = Some(h);
    }
    let twins = canvas.twins_of(id);
    if let Some(section) = a.text("section").map(str::trim) {
        if section.is_empty() {
            set.section = Some(None);
        } else {
            let s = section_on(page, section)?;
            set.section = Some(Some(s.id.clone()));
            // Into a section without a place: after what is already in it.
            if frame.section.as_deref() != Some(section) && set.x.is_none() && set.y.is_none() {
                let mut group: HashSet<&str> = twins.iter().map(|t| t.id.as_str()).collect();
                group.insert(id);
                let right = section_edges(page, section, &group).map(|e| e.0);
                set.x = Some(right.map_or(s.x + SECTION_PAD, |r| r + GROUP_GAP));
                set.y = Some(s.y + SECTION_PAD);
            }
        }
    }
    let mut changes = Vec::new();
    let mut follow = Vec::new();
    if frame.twin_of.is_none() {
        let dx = set.x.map_or(0.0, |x| x - frame.x);
        let dy = set.y.map_or(0.0, |y| y - frame.y);
        for twin in &twins {
            // A twin named after its main ("Checkout · Phone") keeps up with its main's name.
            let name = set.name.as_ref().and_then(|new| {
                let suffix = twin.name.strip_prefix(&format!("{} · ", frame.name))?;
                Some(format!("{new} · {suffix}"))
            });
            let patch = FramePatch {
                name,
                x: (dx != 0.0).then_some(twin.x + dx),
                y: (dy != 0.0).then_some(twin.y + dy),
                section: set.section.clone(),
                variant: set.variant.clone(),
                ..Default::default()
            };
            if patch != FramePatch::default() {
                follow.push(Change::UpdateFrame {
                    id: twin.id.clone(),
                    set: patch,
                });
            }
        }
    }
    if set != FramePatch::default() {
        changes.push(Change::UpdateFrame { id: id.to_owned(), set });
    }
    changes.extend(follow);
    if let Some(twin) = a.given("twin") {
        let after = apply_batch(canvas, &changes)?;
        changes.extend(twin_changes(&after, id, twin)?);
    }
    if changes.is_empty() {
        // Asked for what it already is: nothing to do, and no empty batch in the history.
        let keys = [
            "name",
            "url",
            "x",
            "y",
            "width",
            "height",
            "preset",
            "variant",
            "section",
            "twin",
            "installed",
        ];
        if keys.iter().any(|k| a.has(k)) {
            return Ok(changes);
        }
        return Err(
            "Nothing to change: give name, url, x, y, width, height, preset, variant, section, twin or installed."
                .into(),
        );
    }
    let after = apply_batch(canvas, &changes)?;
    let section = after.find_frame(id).and_then(|(_, f)| f.section.clone());
    if let Some(grow) = section.and_then(|s| grow_section(&after, &s)) {
        changes.push(grow);
    }
    Ok(changes)
}

/// What a new twin of `main` would cover, and all that is right of it in the same section, moved right by its width.
fn room_for(page: &Page, main: &Frame, twin: &Frame) -> Vec<Change> {
    let other = |f: &&Frame| f.section == main.section && f.id != main.id && f.twin_of.as_ref() != Some(&main.id);
    let frames: Vec<&Frame> = page.frames.iter().filter(other).collect();
    let images: Vec<_> = page.images.iter().filter(|i| i.section == main.section).collect();
    let covers = |x: f64, y: f64, w: f64, h: f64| {
        x < twin.x + twin.width && twin.x < x + w && y < twin.y + twin.height && twin.y < y + h
    };
    if !frames.iter().any(|f| covers(f.x, f.y, f.width, f.height))
        && !images.iter().any(|i| covers(i.x, i.y, i.width, i.height))
    {
        return Vec::new();
    }
    let by = twin.width + GAP;
    let right = twin.x - GAP;
    let frames = frames.iter().filter(|f| f.x >= right).map(|f| Change::UpdateFrame {
        id: f.id.clone(),
        set: FramePatch {
            x: Some(f.x + by),
            ..Default::default()
        },
    });
    let images = images.iter().filter(|i| i.x >= right).map(|i| Change::UpdateImage {
        id: i.id.clone(),
        set: ImagePatch {
            x: Some(i.x + by),
            ..Default::default()
        },
    });
    frames.chain(images).collect()
}

/// The main frame's twin set to `twin`: `none` removes its twins, a preset switches the twin to that size (or adds one,
/// right of the main, in its section with its variant).
fn twin_changes(canvas: &Canvas, main_id: &str, twin: &str) -> Result<Vec<Change>> {
    let (page, main) = frame_in(canvas, main_id)?;
    let all = canvas.twins_of(main_id);
    let remove = |f: &&Frame| Change::RemoveFrame { id: f.id.clone() };
    if twin == "none" {
        return Ok(all.iter().map(remove).collect());
    }
    // The page as an installed app stands beside the browser's twin: neither takes the other's place.
    let installed = twin == "app";
    let size = preset(if installed { "phone" } else { twin })
        .ok_or_else(|| format!("`twin` is one of phone, tablet, desktop, app, none; not {twin:?}."))?;
    let right = all.iter().map(|t| t.x + t.width).fold(main.x + main.width, f64::max);
    let twins: Vec<_> = all.into_iter().filter(|t| t.installed == installed).collect();
    let Some((first, rest)) = twins.split_first() else {
        let top = page
            .frames
            .iter()
            .map(|f| f.z)
            .chain(page.images.iter().map(|i| i.z))
            .max()
            .unwrap_or(0);
        let frame = Frame {
            id: Fresh::of(canvas).id(),
            name: format!("{} · {}", main.name, if installed { "App" } else { size.name }),
            url: main.url.clone(),
            x: right + GAP,
            y: main.y,
            width: size.width,
            height: size.height,
            z: top + 1,
            section: main.section.clone(),
            variant: main.variant.clone(),
            twin_of: Some(main.id.clone()),
            installed,
            ..Default::default()
        };
        let mut changes = room_for(page, main, &frame);
        changes.insert(
            0,
            Change::AddFrame {
                page: page.id.clone(),
                frame,
            },
        );
        return Ok(changes);
    };
    if installed {
        return Ok(Vec::new());
    }
    let mut set = FramePatch::default();
    if (first.width, first.height) != (size.width, size.height) {
        set.width = Some(size.width);
        set.height = Some(size.height);
    }
    let named_by_size = canvas::PRESETS
        .iter()
        .any(|p| first.name == format!("{} · {}", main.name, p.name));
    if named_by_size {
        set.name = Some(format!("{} · {}", main.name, size.name)).filter(|n| *n != first.name);
    }
    let mut changes: Vec<Change> = Vec::new();
    if set != FramePatch::default() {
        changes.push(Change::UpdateFrame {
            id: first.id.clone(),
            set,
        });
    }
    changes.extend(rest.iter().map(remove));
    Ok(changes)
}

/// `design_section_update`'s batch: the section's own changes, and what is in it moved along.
fn section_update(page: &Page, section: &Section, a: &Args) -> Result<Vec<Change>> {
    let set = SectionPatch {
        name: a.name("name")?,
        x: a.num("x"),
        y: a.num("y"),
        width: a.size("width", (1.0, SECTION_SIDE))?,
        height: a.size("height", (1.0, SECTION_SIDE))?,
        ..Default::default()
    };
    if set == SectionPatch::default() {
        return Err("Nothing to change: give name, x, y, width or height.".into());
    }
    let dx = set.x.map_or(0.0, |x| x - section.x);
    let dy = set.y.map_or(0.0, |y| y - section.y);
    let mut changes = vec![Change::UpdateSection {
        id: section.id.clone(),
        set,
    }];
    if dx != 0.0 || dy != 0.0 {
        let inside = |s: &Option<String>| s.as_deref() == Some(section.id.as_str());
        for f in page.frames.iter().filter(|f| inside(&f.section)) {
            let set = FramePatch {
                x: Some(f.x + dx),
                y: Some(f.y + dy),
                ..Default::default()
            };
            changes.push(Change::UpdateFrame { id: f.id.clone(), set });
        }
        for i in page.images.iter().filter(|i| inside(&i.section)) {
            let set = ImagePatch {
                x: Some(i.x + dx),
                y: Some(i.y + dy),
                ..Default::default()
            };
            changes.push(Change::UpdateImage { id: i.id.clone(), set });
        }
    }
    Ok(changes)
}

/// The dev server's status, refused unless it runs: a frame shows nothing without it.
fn running(ctx: &Ctx, target: &Target) -> Result<ServerStatus> {
    let status = (ctx.server)(&target.project, &target.root, false)?;
    if status.state == ServerState::Running {
        Ok(status)
    } else {
        Err(NOT_RUNNING.into())
    }
}

/// A capture through the UI; its silence becomes a sentence the agent can act on.
fn take(ctx: &Ctx, target: &Target, frame: &str, path: Option<&str>) -> Result<Shot> {
    let shot = (ctx.capture)(&target.root, frame, path).map_err(|e| {
        if e == NO_ANSWER {
            format!(
                "AVA didn't send the capture within {} s: is AVA open on this project? A frame whose page never \
                 loads can't be captured; design_server_status shows the server's log.",
                CAPTURE_TIMEOUT.as_secs()
            )
        } else {
            e
        }
    })?;
    if !shot.png.starts_with(PNG_SIGNATURE) {
        return Err("The capture is not a PNG.".into());
    }
    Ok(shot)
}

/// What a capture shows, in CSS pixels: what the UI measured, else the PNG's pixels by the ratio, else the frame's.
fn shot_size(shot: &Shot, frame: &Frame) -> (f64, f64) {
    shot.size
        .or_else(|| png_size(&shot.png).map(|(w, h)| (f64::from(w) / CAPTURE_RATIO, f64::from(h) / CAPTURE_RATIO)))
        .unwrap_or((frame.width, frame.height))
}

/// A PNG's width and height, from its IHDR chunk.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || &png[..8] != PNG_SIGNATURE || &png[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(png[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(png[20..24].try_into().ok()?);
    Some((w, h))
}

/// A size in CSS pixels as text: whole numbers without decimals, others to one decimal.
fn css(value: f64) -> String {
    if (value - value.round()).abs() < 0.05 {
        format!("{}", value.round())
    } else {
        format!("{value:.1}")
    }
}

/// `design_server_start`'s answer: where the server stands, and what to do next.
fn server_said(s: &ServerStatus) -> String {
    match s.state {
        ServerState::Running => format!(
            "The dev server is running ({}) at {}. Frames show its pages: design_frame_add, then design_capture.",
            s.command,
            s.upstream.as_deref().unwrap_or("its port")
        ),
        ServerState::Starting => format!(
            "The dev server is starting ({}) in a terminal tab of AVA. Call design_server_status until it is running.",
            s.command
        ),
        state => format!(
            "{} design_server_status shows its log.",
            server::explanation(state, s.exit_code, s.error.as_deref(), &[])
        ),
    }
}

fn frame_json(canvas: &Canvas, f: &Frame) -> Value {
    let open = canvas
        .comments
        .iter()
        .filter(|c| c.frame == f.id && !c.resolved)
        .count();
    json!({
        "id": f.id, "name": f.name, "url": f.url, "width": f.width, "height": f.height, "x": f.x, "y": f.y,
        "variant": f.variant, "twinOf": f.twin_of, "installed": f.installed, "section": f.section, "openComments": open,
    })
}

/// A page as `design_frames` shows it: its sections with their frames, the frames outside them, its images.
fn page_json(canvas: &Canvas, page: &Page, target: &Target) -> Value {
    let in_section = |id: Option<&str>| {
        page.frames
            .iter()
            .filter(move |f| f.section.as_deref() == id)
            .map(|f| frame_json(canvas, f))
            .collect::<Vec<_>>()
    };
    let sections: Vec<Value> = page
        .sections
        .iter()
        .map(|s| {
            json!({
                "id": s.id, "name": s.name, "x": s.x, "y": s.y, "width": s.width, "height": s.height,
                "picked": canvas.picks.get(&s.id), "frames": in_section(Some(&s.id)),
            })
        })
        .collect();
    let images: Vec<Value> = page
        .images
        .iter()
        .map(|i| json!({ "id": i.id, "name": i.name, "file": target.abs(&i.file), "section": i.section }))
        .collect();
    json!({
        "id": page.id, "name": page.name, "sections": sections, "frames": in_section(None), "images": images,
    })
}

fn comment_json(canvas: &Canvas, c: &Comment, target: &Target) -> Value {
    json!({
        "id": c.id,
        "frame": c.frame,
        "frameName": frame_name(canvas, &c.frame),
        "anchor": c.anchor,
        "author": c.author,
        "body": c.body,
        "at": c.at,
        "resolved": c.resolved,
        "replies": c.replies,
        "capture": c.capture.as_deref().map(|f| target.abs(f)),
    })
}

/// `design_proof`: a before (a new proof), an after (of `proof`), or both at once from a comment's capture. A completed
/// proof with a task leaves a comment on it.
fn proof(a: &Args, target: &Target, ctx: &Ctx) -> Result<Vec<Value>> {
    target.writable(ctx)?;
    let canvas = target.canvas(ctx)?;
    let task = match a.given("task") {
        Some(given) => Some(task_of(ctx.store, &target.project, given)?),
        None => None,
    };
    let (proof, change, before_png, after_png) = match a.given("proof") {
        Some(id) => {
            let old = canvas.proofs.iter().find(|p| p.id == id).ok_or_else(|| {
                let open: Vec<String> = canvas
                    .proofs
                    .iter()
                    .filter(|p| p.after.is_none())
                    .map(|p| format!("{} ({})", p.id, frame_name(&canvas, &p.frame)))
                    .collect();
                listing(
                    &format!("There is no proof \"{id}\""),
                    "Proofs waiting for their after",
                    &open,
                    "the Design view",
                )
            })?;
            for (key, has) in [("frame", Some(old.frame.as_str())), ("path", old.path.as_deref())] {
                if let Some(given) = a.given(key)
                    && Some(given) != has
                {
                    return Err(format!(
                        "Proof \"{id}\" is of {key} {}: leave `{key}` out to take its after.",
                        has.map_or_else(|| "none".to_owned(), |h| format!("\"{h}\""))
                    ));
                }
            }
            if a.has("comment") {
                return Err(format!(
                    "`comment` starts a new proof: leave it out to take the after of \"{id}\"."
                ));
            }
            let (_, frame) = frame_in(&canvas, &old.frame)?;
            running(ctx, target)?;
            let shot = take(ctx, target, &frame.id, old.path.as_deref())?;
            let after = media::save_capture(&target.root, &shot.png, &format!("{}-after", frame.name))?;
            let task = task.or_else(|| old.task.clone());
            let change = Change::UpdateProof {
                id: old.id.clone(),
                after: Some(after.clone()),
                task: task.clone(),
            };
            let before = media::read(&target.root, &old.before).ok().map(|(bytes, _)| bytes);
            let proof = Proof {
                after: Some(after),
                task,
                ..old.clone()
            };
            (proof, change, before, Some(shot.png))
        }
        None => {
            let comment = match a.given("comment") {
                Some(id) => Some(comment_in(&canvas, id)?),
                None => None,
            };
            let frame_id = match (a.given("frame"), comment) {
                (Some(f), Some(c)) if f != c.frame => {
                    return Err(format!(
                        "Comment \"{}\" is on frame \"{}\", not \"{f}\".",
                        c.id, c.frame
                    ));
                }
                (Some(f), _) => f.to_owned(),
                (None, Some(c)) => c.frame.clone(),
                (None, None) => {
                    return Err(
                        "`frame` is missing: the frame to prove a change in (or `comment`, or `proof` to \
                                take the after of one)."
                            .into(),
                    );
                }
            };
            let (_, frame) = frame_in(&canvas, &frame_id)?;
            let anchor = comment
                .and_then(|c| c.anchor.as_ref())
                .map(|x| x.path.clone())
                .filter(|p| !p.is_empty());
            let path = a.given("path").map(str::to_owned).or_else(|| anchor.clone());
            running(ctx, target)?;
            let shot = take(ctx, target, &frame.id, path.as_deref())?;
            // The comment's capture is the before when it shows the same element: the change is already made.
            let from_comment = comment.and_then(|c| c.capture.clone()).filter(|_| path == anchor);
            let stem = if from_comment.is_some() { "after" } else { "before" };
            let file = media::save_capture(&target.root, &shot.png, &format!("{}-{stem}", frame.name))?;
            let mut proof = Proof {
                id: Fresh::of(&canvas).id(),
                frame: frame.id.clone(),
                path,
                before: file.clone(),
                after: None,
                task,
                comment: comment.map(|c| c.id.clone()),
                author: target.author(ctx),
                at: crate::projects::now(),
                extra: Default::default(),
            };
            let (before, after) = match from_comment {
                Some(before) => {
                    proof.before = before.clone();
                    proof.after = Some(file);
                    let bytes = media::read(&target.root, &before).ok().map(|(b, _)| b);
                    (bytes, Some(shot.png))
                }
                None => (Some(shot.png), None),
            };
            let change = Change::AddProof { proof: proof.clone() };
            (proof, change, before, after)
        }
    };
    let name = frame_name(&canvas, &proof.frame).to_owned();
    let done = proof.after.is_some();
    let what = if done {
        format!("proved a change to {name}")
    } else {
        format!("captured the before of {name}")
    };
    target.apply(ctx, &what, vec![change])?;
    let noted = match (&proof.task, done) {
        (Some(task), true) => {
            let session = ctx.store.read(|d| {
                let p = d.projects.iter().find(|p| p.id == target.project)?;
                p.sessions
                    .iter()
                    .find(|s| Path::new(&s.path) == target.root)
                    .map(|s| s.name.clone())
            });
            let body = proof_comment(&canvas, &proof, session.as_deref());
            Some(comment_on_task(ctx, &target.project, task, &body).map_or_else(|e| e, |()| "added".to_owned()))
        }
        _ => None,
    };
    let mut blocks = text(json!({
        "proof": proof.id,
        "frame": proof.frame,
        "path": proof.path,
        "before": target.abs(&proof.before),
        "after": proof.after.as_deref().map(|f| target.abs(f)),
        "task": proof.task,
        "taskComment": noted,
        "next": if done { "Done: the user sees the pair in the Design view." }
                else { "Make the change, then call design_proof with this `proof` to take the after." },
    }))?;
    if let Some(png) = before_png {
        blocks.push(say("Before:".into()));
        blocks.push(image(&png, "image/png", &target.abs(&proof.before)));
    }
    if let Some(png) = after_png {
        let after = proof.after.as_deref().unwrap_or_default();
        blocks.push(say("After:".into()));
        blocks.push(image(&png, "image/png", &target.abs(after)));
    }
    Ok(blocks)
}

/// The task an agent named (id, key or number) on the project's board.
pub(crate) fn task_of(store: &Store, project: &str, given: &str) -> Result<String> {
    store
        .read(|d| {
            let p = d.projects.iter().find(|p| p.id == project)?;
            crate::tasks::task_id(p, given)
        })
        .ok_or_else(|| {
            format!("There is no task \"{given}\" on this project's board: give its id, key or number (list_tasks).")
        })
}

/// What a completed proof says on its task: what changed, where both captures are, and where to see them.
fn proof_comment(canvas: &Canvas, proof: &Proof, session: Option<&str>) -> String {
    let frame = frame_name(canvas, &proof.frame);
    let component = proof
        .comment
        .as_ref()
        .and_then(|id| canvas.comments.iter().find(|c| &c.id == id))
        .and_then(|c| c.anchor.as_ref())
        .and_then(|x| x.component.clone());
    let subject = match component.or_else(|| proof.path.clone()) {
        Some(what) => format!("{frame} › {what}"),
        None => frame.to_owned(),
    };
    let place = match session {
        Some(name) => format!("Design view, session {name}"),
        None => "Design view".to_owned(),
    };
    format!(
        "Before/after proof of {subject}: {} → {} ({place})",
        proof.before,
        proof.after.as_deref().unwrap_or_default()
    )
}

/// Comments on a board task, as the boards' `add_comment` does, under the same rules.
fn comment_on_task(ctx: &Ctx, project: &str, task: &str, body: &str) -> Result<()> {
    let changed = ctx.store.write(|d| {
        let index = crate::board::position(&d.projects, project)?;
        crate::board::guard(d, ctx.caller, index)?;
        let actor = crate::board::actor(d, ctx.caller);
        let p = &mut d.projects[index];
        crate::tasks::comment(p, task, body, &actor)?;
        Ok(p.clone())
    })?;
    if let Some(app) = ctx.app {
        let _ = app.emit("project-changed", &changed);
    }
    Ok(())
}

fn say(text: String) -> Value {
    json!({ "type": "text", "text": text })
}

/// One text block holding `value` as JSON.
fn text(value: Value) -> Result<Vec<Value>> {
    Ok(vec![say(value.to_string())])
}

/// The largest image sent to the model as an image block (its API refuses past about 5 MB once in base64).
const IMAGE_BYTES: usize = 3_700_000;
/// The longest side, in pixels, of a PNG sent to the model.
const IMAGE_SIDE: u32 = 8000;

/// An image block, or, for one the model cannot take (too heavy, too large, not a raster image), a sentence naming
/// the file at `path`, so that a whole tool result is not refused for it.
fn image(bytes: &[u8], mime: &str, path: &str) -> Value {
    if mime == "image/svg+xml" {
        return say(format!("The image is an SVG: read it at {path}."));
    }
    let side = png_size(bytes).map_or(0, |(w, h)| w.max(h));
    if bytes.len() > IMAGE_BYTES || side > IMAGE_SIDE {
        return say(format!(
            "The image is too large to show here ({} KB, {side} px on its longest side): open it at {path}.",
            bytes.len() / 1024
        ));
    }
    json!({
        "type": "image",
        "data": base64::engine::general_purpose::STANDARD.encode(bytes),
        "mimeType": mime,
    })
}

/// The image file at `path` as a content block (a sentence naming it when the model cannot take it); `None` when it is
/// not an image or cannot be read.
pub(crate) fn image_block(path: &Path) -> Option<Value> {
    let ext = path.extension()?.to_str()?.to_lowercase();
    let mime = media::mime(&ext)?;
    let bytes = std::fs::read(path).ok()?;
    Some(image(&bytes, mime, &path.to_string_lossy()))
}

/// How an agent designs with the canvas, told where it starts (`design_frame_add`, `design_frames`).
const WORKFLOW: &str = "How to design here: the canvas shows real pages of the project's app, served by its dev \
    server, in frames. (1) design_server_start, then design_server_status until it runs. (2) For each surface to \
    design (a page, or a component in its page), design_section_add named after it, then write 3 variants of it as \
    real pages or routes of the app in this session (variants are never merged into main) and add one frame per \
    variant into the section, with variant A, B and C. A desktop frame gets its phone twin by default, so each \
    variant shows at both sizes; keep it. (3) design_capture every frame you add or change and look at it: fix \
    overflow, crowding, contrast or a broken layout before telling the user it is ready. (4) The user picks one frame \
    per section and comments on elements: design_picks and design_comments say what they chose and asked; reply, \
    fix, resolve. (5) Build the picked variant into the real page, then prove it with design_proof.";

/// The design tools, as `tools/list` lists them. Their schemas are also what `run` checks the arguments against.
pub fn tools() -> Vec<Value> {
    let project = json!({
        "type": "string",
        "description": "The project's id or name; the one you were started in by default (your session's copy of it).",
    });
    // Every tool takes the project, plus its own arguments.
    let schema = |props: Value, required: &[&str]| {
        let mut properties = Map::new();
        properties.insert("project".into(), project.clone());
        if let Value::Object(own) = props {
            properties.extend(own);
        }
        json!({ "type": "object", "properties": properties, "required": required })
    };
    let presets = json!({
        "type": "string",
        "enum": ["desktop", "laptop", "tablet", "phone"],
        "description": "The frame's size: desktop 1440×900 (the default), laptop 1280×800, tablet 834×1194, phone \
            390×844.",
    });
    let twin = json!({
        "type": "string",
        "enum": ["phone", "tablet", "desktop", "none"],
    });
    let number = |about: &str| json!({ "type": "number", "description": about });
    let string = |about: &str| json!({ "type": "string", "description": about });
    let frame_id = string("A frame's id (design_frames lists them).");
    let page = string("A page's id or name; the first page by default.");
    let variant = string(
        "The variant's label: A, B, C (24 characters at most). The frame is badged as a variant, never for main.",
    );
    vec![
        json!({
            "name": "design_server_start",
            "description": "Starts the project's dev server for your session's folder (the command the user set in \
                the Design view, else its dev script), in a terminal tab of AVA, so frames can show its pages. A \
                server already starting or running stays as it is. Answers where it stands; design_server_status \
                follows it until it runs.",
            "inputSchema": schema(json!({}), &[]),
        }),
        json!({
            "name": "design_server_status",
            "description": "The dev server: { state: stopped|starting|running|exited, url (where it answers), proxy \
                (what frames load through), exitCode, error, log (its last 30 lines) }. Read the log when it fails to \
                start or a frame stays blank.",
            "inputSchema": schema(json!({}), &[]),
        }),
        json!({
            "name": "design_frames",
            "description": format!("What is on the canvas, per page: its sections (each with `picked`, the frame \
                the user starred in it) and their frames, the frames outside any section, and the image references \
                (moodboards, screenshots the user dropped; `file` is absolute). A frame: {{ id, name, url (the app's \
                path it shows), width, height, x, y, variant, twinOf (the main frame it is the responsive twin of), \
                section, openComments }}. {WORKFLOW}"),
            "inputSchema": schema(json!({ "page": page }), &[]),
        }),
        json!({
            "name": "design_frame_add",
            "description": format!("Adds a frame showing a page of the app, `url`, live: by default a desktop frame \
                1440×900 with its phone twin 390×844 beside it (the same url at phone size), as one batch the user \
                can undo. In a `section`, the frame goes after the ones already in it and the section grows to hold \
                it. Answers the new ids, the main frame first. {WORKFLOW}"),
            "inputSchema": schema(json!({
                "url": string("The page's path in the app, as its dev server serves it: /checkout, \
                    /checkout?variant=b."),
                "name": string("What the frame is called; its url by default. Name variants by their idea: \
                    \"B · Steps\"."),
                "preset": presets,
                "width": number("A free width in CSS pixels (200 to 4096), over the preset's."),
                "height": number("A free height in CSS pixels (200 to 4096), over the preset's."),
                "section": string("A section's id (design_section_add) to put the frame in."),
                "variant": variant,
                "twin": {
                    "type": "string",
                    "enum": twin["enum"],
                    "description": "Its responsive twin, the same url at another size beside it: phone for a desktop \
                        or laptop frame and desktop for a phone one by default; none for no twin.",
                },
                "page": page,
                "x": number("Where it goes on the canvas; right of everything by default."),
                "y": number("Where it goes on the canvas; level with the top by default."),
            }), &["url"]),
        }),
        json!({
            "name": "design_frame_update",
            "description": "Changes a frame, in one batch: name, url, place (x, y), size (width, height or preset), \
                variant (\"\" clears it), section (an id puts it there, after the frames in it; \"\" takes it out), \
                twin (phone, tablet or desktop adds or switches its twin, app adds the page as an installed app beside \
                it, none removes them) and installed (the page \
                as a PWA opened from the home screen). Moving a main frame \
                moves its twins by as much, and its url, variant and section go to them; a twin only takes a name, a \
                place, a size and installed.",
            "inputSchema": schema(json!({
                "id": frame_id,
                "name": string("Its new name."),
                "url": string("Its new path in the app, for it and its twins."),
                "x": number("Its new left edge on the canvas."),
                "y": number("Its new top edge on the canvas."),
                "width": number("Its new width in CSS pixels (200 to 4096)."),
                "height": number("Its new height in CSS pixels (200 to 4096)."),
                "preset": presets,
                "variant": string("Its variant label (A, B, C); \"\" makes it a plain frame again."),
                "section": string("A section's id to move it into; \"\" takes it out of its section."),
                "installed": {
                    "type": "boolean",
                    "description": "true shows the page as an installed app (display-mode: standalone, the phone's \
                        safe areas, status bar and home indicator); false as in a browser.",
                },
                "twin": {
                    "type": "string",
                    "enum": ["phone", "tablet", "desktop", "app", "none"],
                    "description": "phone, tablet or desktop adds its twin at that size, or switches the one it has; \
                        none removes it.",
                },
            }), &["id"]),
        }),
        json!({
            "name": "design_frame_remove",
            "description": "Removes frames, with their twins and the comments and proofs on them, in one batch the \
                user can undo.",
            "inputSchema": schema(json!({
                "ids": { "type": "array", "items": { "type": "string" }, "description": "The frames' ids." },
            }), &["ids"]),
        }),
        json!({
            "name": "design_section_add",
            "description": "Adds a section: a named area for one surface and its variants (\"Checkout\", \"Next \
                match\"), below everything on the page unless x and y say where. Answers its id, for \
                design_frame_add's `section`. The user picks one frame per section.",
            "inputSchema": schema(json!({
                "name": string("The surface it holds."),
                "page": page,
                "x": number("Its left edge on the canvas."),
                "y": number("Its top edge on the canvas."),
            }), &["name"]),
        }),
        json!({
            "name": "design_section_update",
            "description": "Renames, moves or resizes a section; moving it moves the frames and images in it by as \
                much.",
            "inputSchema": schema(json!({
                "id": string("The section's id."),
                "name": string("Its new name."),
                "x": number("Its new left edge."),
                "y": number("Its new top edge."),
                "width": number("Its new width (up to 20000)."),
                "height": number("Its new height (up to 20000)."),
            }), &["id"]),
        }),
        json!({
            "name": "design_section_remove",
            "description": "Removes a section. Its frames and images stay where they are, outside any section; its \
                pick goes.",
            "inputSchema": schema(json!({ "id": string("The section's id.") }), &["id"]),
        }),
        json!({
            "name": "design_capture",
            "description": "A PNG of a frame as the app renders it (its whole viewport), or of one element in it by \
                its CSS selector `path` (design_comments' anchors give them), kept in the session's \
                .ava/design/captures/. Capture every frame you add or change, and look, before telling the user it \
                is done. The dev server must be running.",
            "inputSchema": schema(json!({
                "frame": frame_id,
                "path": string("A CSS selector of one element in the page; the whole frame when left out."),
            }), &["frame"]),
        }),
        json!({
            "name": "design_comments",
            "description": "The user's comments on frames, the open ones (resolved: true lists the resolved ones \
                too), all frames' or one's: each with its anchor (the element: CSS path, component, owners, text, \
                box), author, body, replies, and its capture's absolute path; then up to 6 of the captures as images. \
                Answer with design_comment_reply, fix, then design_comment_resolve.",
            "inputSchema": schema(json!({
                "resolved": { "type": "boolean", "description": "Also list the resolved comments; false by default." },
                "frame": string("Only the comments on this frame."),
            }), &[]),
        }),
        json!({
            "name": "design_comment_reply",
            "description": "Replies to a comment in your name: what you changed, or what you need to know. Markdown.",
            "inputSchema": schema(json!({
                "id": string("The comment's id."),
                "body": string("The reply, in Markdown."),
            }), &["id", "body"]),
        }),
        json!({
            "name": "design_comment_resolve",
            "description": "Marks a comment resolved once it is handled; resolved: false opens it again.",
            "inputSchema": schema(json!({
                "id": string("The comment's id."),
                "resolved": { "type": "boolean", "description": "true by default." },
            }), &["id"]),
        }),
        json!({
            "name": "design_picks",
            "description": "The frame the user picked (starred) in each section, the variant to build: [{ section: \
                { id, name }, frame: { id, name, url, variant } | null }], null where they have not picked yet.",
            "inputSchema": schema(json!({}), &[]),
        }),
        json!({
            "name": "design_proof",
            "description": "A before/after proof of a change, for the user and the board. Before changing the code, \
                call it with `frame` (and `path` for one element): it captures the before and answers the proof's \
                id. After the change, call it with that `proof`: it captures the after. With `comment`, the \
                comment's own capture is the before, so one call after the fix completes it. With `task` (an id, key \
                or number), a completed proof is noted on that board task. Answers the captures as images.",
            "inputSchema": schema(json!({
                "frame": frame_id,
                "path": string("A CSS selector of the element; the whole frame when left out."),
                "proof": string("A proof's id: take its after."),
                "task": string("A board task to note the completed proof on: its id, key (HAL-12) or number."),
                "comment": string("A comment's id: the proof answers it; its capture is the before."),
            }), &[]),
        }),
        json!({
            "name": "design_references",
            "description": "The image references on the canvas (moodboards, screenshots the user dropped): without \
                `id`, a list with their absolute files; with `id`, that image.",
            "inputSchema": schema(json!({ "id": string("An image's id.") }), &[]),
        }),
    ]
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::design::canvas::{CANVAS_FILE, Canvas, Comment};
    use crate::design::edit::Change;
    use crate::design::server::ServerState;
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::Mutex;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-design-mcp-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A store with one project `p1` ("Halden", key HAL) whose folder is `main`, a session on `feat/x` in `worktree`,
    /// and a task `t1`.
    pub(crate) fn setup(name: &str) -> (Store, PathBuf, PathBuf) {
        let dir = scratch(name);
        let main = dir.join("main");
        let worktree = dir.join("feat-x");
        std::fs::create_dir_all(&main).unwrap();
        std::fs::create_dir_all(&worktree).unwrap();
        let store = Store::open(dir.join("ava-test.json")).unwrap();
        let project: crate::store::Project = serde_json::from_value(json!({
            "id": "p1",
            "name": "Halden",
            "key": "HAL",
            "createdAt": 0,
            "path": main.to_string_lossy(),
            "sessions": [{
                "id": "s1",
                "name": "checkout",
                "path": worktree.to_string_lossy(),
                "branch": "feat/x",
                "base": "main",
                "createdAt": 0
            }],
            "tasks": [{ "id": "t1", "title": "Checkout", "createdAt": 0, "number": 1 }]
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

    fn status(state: ServerState) -> ServerStatus {
        ServerStatus {
            state,
            folder: "/work".into(),
            command: "pnpm dev".into(),
            upstream: Some("http://localhost:3000".into()),
            proxy: Some("http://127.0.0.1:5555".into()),
            terminal: Some(3),
            log: (1..=40).map(|i| format!("line {i}")).collect(),
            error: None,
            exit_code: None,
        }
    }

    fn running(_: &str, _: &Path, _: bool) -> Result<ServerStatus> {
        Ok(status(ServerState::Running))
    }

    fn stopped(_: &str, _: &Path, _: bool) -> Result<ServerStatus> {
        Ok(status(ServerState::Stopped))
    }

    /// The first bytes of a PNG `w` by `h` pixels: enough for its size to be read.
    pub(crate) fn png_header(w: u32, h: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend_from_slice(&w.to_be_bytes());
        bytes.extend_from_slice(&h.to_be_bytes());
        bytes.extend_from_slice(&[8, 6, 0, 0, 0]);
        bytes
    }

    #[test]
    fn an_image_file_becomes_a_block() {
        let dir = scratch("image-block");
        let png = dir.join("a.PNG");
        std::fs::write(&png, png_header(120, 48)).unwrap();
        let block = image_block(&png).unwrap();
        assert_eq!(
            (block["type"].as_str(), block["mimeType"].as_str()),
            (Some("image"), Some("image/png"))
        );
        std::fs::write(dir.join("notes.txt"), "secret").unwrap();
        assert_eq!(image_block(&dir.join("notes.txt")), None, "only images");
        assert_eq!(image_block(&dir.join("missing.png")), None);
    }

    #[test]
    fn an_image_too_large_for_the_model_is_named_instead() {
        let small = image(&png_header(1440, 900), "image/png", "/w/a.png");
        assert_eq!(small["type"], "image");
        let tall = image(&png_header(2880, 16000), "image/png", "/w/tall.png");
        assert_eq!(tall["type"], "text");
        assert!(tall["text"].as_str().unwrap().contains("/w/tall.png"), "{tall}");
        let mut heavy = png_header(1440, 900);
        heavy.resize(IMAGE_BYTES + 1, 0);
        let heavy = image(&heavy, "image/png", "/w/heavy.png");
        assert_eq!(heavy["type"], "text");
        // The model reads raster images only: an SVG is named, to be read as text.
        let svg = image(b"<svg/>", "image/svg+xml", "/w/a.svg");
        assert_eq!(svg["type"], "text");
        assert!(svg["text"].as_str().unwrap().contains("/w/a.svg"), "{svg}");
    }

    fn shot(_: &Path, _: &str, path: Option<&str>) -> Result<Shot> {
        Ok(match path {
            Some(_) => Shot {
                png: png_header(240, 96),
                size: Some((120.0, 48.0)),
            },
            None => Shot {
                png: png_header(1440, 900),
                size: Some((1440.0, 900.0)),
            },
        })
    }

    fn ctx<'a>(store: &'a Store, canvases: &'a Canvases, caller: &'a Caller) -> Ctx<'a> {
        Ctx {
            store,
            canvases,
            caller,
            capture: &shot,
            server: &running,
            app: None,
        }
    }

    /// The text of the first content block, parsed as JSON.
    fn json_of(blocks: &[Value]) -> Value {
        serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap()
    }

    fn on_disk(root: &Path) -> Canvas {
        serde_json::from_slice(&std::fs::read(root.join(CANVAS_FILE)).unwrap()).unwrap()
    }

    fn ids(blocks: &[Value]) -> Vec<String> {
        serde_json::from_value(json_of(blocks)["ids"].clone()).unwrap()
    }

    #[test]
    fn frame_add_defaults_to_desktop_with_a_phone_twin() {
        let (store, main, _) = setup("add");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let out = run("design_frame_add", &json!({ "url": "/checkout" }), &c).unwrap();
        let ids = ids(&out);
        assert_eq!(ids.len(), 2);
        let canvas = on_disk(&main);
        let frames = &canvas.pages[0].frames;
        assert_eq!((frames[0].width, frames[0].height), (1440.0, 900.0));
        assert_eq!((frames[1].width, frames[1].height), (390.0, 844.0));
        assert_eq!(frames[1].twin_of.as_deref(), Some(ids[0].as_str()));
        assert_eq!(frames[0].url, "/checkout");
        let history = canvases.history(&main);
        assert_eq!(history.len(), 1, "one batch");
        assert_eq!(history[0].author, "Claude");
        assert_eq!(history[0].label, "Claude added 2 frames");

        // A phone gets its desktop twin; `none` gets none.
        let out = run("design_frame_add", &json!({ "url": "/m", "preset": "phone" }), &c).unwrap();
        let (_, twin) = on_disk(&main)
            .find_frame(&ids_of(&out)[1])
            .map(|(i, f)| (i, f.clone()))
            .unwrap();
        assert_eq!((twin.width, twin.height), (1440.0, 900.0));
        let out = run("design_frame_add", &json!({ "url": "/x", "twin": "none" }), &c).unwrap();
        assert_eq!(ids_of(&out).len(), 1);
    }

    fn ids_of(blocks: &[Value]) -> Vec<String> {
        ids(blocks)
    }

    #[test]
    fn arguments_are_checked_and_errors_list_what_is_valid() {
        let (store, _, _) = setup("args");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let e = run("design_frame_add", &json!({}), &c).unwrap_err();
        assert!(e.contains("`url`"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "/a", "colour": "red" }), &c).unwrap_err();
        assert!(
            e.contains("colour") && e.contains("preset") && e.contains("twin"),
            "{e}"
        );
        let e = run("design_frame_add", &json!({ "url": "/a", "preset": "watch" }), &c).unwrap_err();
        assert!(
            e.contains("watch") && e.contains("desktop, laptop, tablet, phone"),
            "{e}"
        );
        let e = run("design_frame_add", &json!({ "url": "/a", "twin": "laptop" }), &c).unwrap_err();
        assert!(e.contains("phone, tablet, desktop, none"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "/a", "width": "wide" }), &c).unwrap_err();
        assert!(e.contains("`width`") && e.contains("number"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "/a", "width": 20 }), &c).unwrap_err();
        assert!(e.contains("200") && e.contains("4096"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "http://localhost:3000/a" }), &c).unwrap_err();
        assert!(e.contains("path") && e.contains("/checkout"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "/a", "section": "nope" }), &c).unwrap_err();
        assert!(e.contains("nope") && e.contains("design_section_add"), "{e}");
        let e = run("design_frame_add", &json!({ "url": "/a", "page": "nope" }), &c).unwrap_err();
        assert!(e.contains("nope") && e.contains("page-1"), "{e}");
        let e = run("design_frame_update", &json!({ "id": "nope", "x": 1 }), &c).unwrap_err();
        assert!(e.contains("nope") && e.contains("design_frames"), "{e}");
        let e = run("design_frobnicate", &json!({}), &c).unwrap_err();
        assert!(e.contains("design_frame_add"), "{e}");
        // Nothing was written by any of them.
        assert!(
            canvases
                .history(&crate::design::open::root_for(&store, "p1", None).unwrap())
                .is_empty()
        );
    }

    #[test]
    fn writes_go_to_the_callers_session_folder() {
        let (store, main, worktree) = setup("route");
        let canvases = Canvases::default();
        let caller = Caller {
            branch: Some("feat/x".into()),
            ..claude()
        };
        let c = ctx(&store, &canvases, &caller);
        let out = run("design_frame_add", &json!({ "url": "/checkout" }), &c).unwrap();
        assert!(worktree.join(CANVAS_FILE).is_file());
        assert!(!main.join(CANVAS_FILE).exists());
        let frame = ids(&out)[0].clone();
        let out = run("design_capture", &json!({ "frame": frame }), &c).unwrap();
        let text = out[1]["text"].as_str().unwrap();
        let saved = worktree.join(".ava/design/captures");
        assert!(text.contains(&saved.to_string_lossy().into_owned()), "{text}");
        assert!(!main.join(".ava").exists());

        // A branch names a session of the caller's own project only: another project's main copy is not routed.
        let caller = Caller {
            branch: Some("feat/x".into()),
            project: None,
            ..claude()
        };
        let c = ctx(&store, &canvases, &caller);
        run("design_frames", &json!({ "project": "p1" }), &c).unwrap();
    }

    fn frame_of(root: &Path, id: &str) -> crate::design::canvas::Frame {
        on_disk(root).find_frame(id).unwrap().1.clone()
    }

    #[test]
    fn moving_a_main_frame_moves_its_twin() {
        let (store, main, _) = setup("move");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let ids = ids(&run("design_frame_add", &json!({ "url": "/checkout" }), &c).unwrap());
        let (m0, t0) = (frame_of(&main, &ids[0]), frame_of(&main, &ids[1]));
        run(
            "design_frame_update",
            &json!({ "id": ids[0], "x": m0.x + 100.0, "y": m0.y + 50.0 }),
            &c,
        )
        .unwrap();
        let (m1, t1) = (frame_of(&main, &ids[0]), frame_of(&main, &ids[1]));
        assert_eq!((m1.x, m1.y), (m0.x + 100.0, m0.y + 50.0));
        assert_eq!((t1.x, t1.y), (t0.x + 100.0, t0.y + 50.0));
        assert_eq!(canvases.history(&main).len(), 2, "one batch for the group");
        assert!(canvases.history(&main)[1].label.starts_with("Claude "));

        // A twin moves alone.
        run("design_frame_update", &json!({ "id": ids[1], "x": 0 }), &c).unwrap();
        assert_eq!(frame_of(&main, &ids[0]).x, m1.x);
        // A twin shows its main's url.
        let e = run("design_frame_update", &json!({ "id": ids[1], "url": "/other" }), &c).unwrap_err();
        assert!(e.contains(&ids[0]), "{e}");
        // The url of a main goes to its twin; the variant too, and "" clears it.
        run(
            "design_frame_update",
            &json!({ "id": ids[0], "url": "/checkout?v=a", "variant": "A", "name": "A · Steps" }),
            &c,
        )
        .unwrap();
        let t = frame_of(&main, &ids[1]);
        assert_eq!((t.url.as_str(), t.variant.as_deref()), ("/checkout?v=a", Some("A")));
        run("design_frame_update", &json!({ "id": ids[0], "variant": "" }), &c).unwrap();
        assert_eq!(frame_of(&main, &ids[0]).variant, None);
        assert_eq!(frame_of(&main, &ids[1]).variant, None);
        let e = run("design_frame_update", &json!({ "id": ids[0] }), &c).unwrap_err();
        assert!(e.contains("Nothing to change"), "{e}");
        // Asking for what it already is changes nothing, without an error or an empty batch.
        let batches = canvases.history(&main).len();
        run("design_frame_update", &json!({ "id": ids[0], "twin": "phone" }), &c).unwrap();
        assert_eq!(canvases.history(&main).len(), batches);
    }

    #[test]
    fn twin_none_removes_and_tablet_switches_the_twin() {
        let (store, main, _) = setup("twin");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let ids = ids(&run("design_frame_add", &json!({ "url": "/checkout" }), &c).unwrap());
        run("design_frame_update", &json!({ "id": ids[0], "twin": "tablet" }), &c).unwrap();
        let canvas = on_disk(&main);
        let twins = canvas.twins_of(&ids[0]);
        assert_eq!(twins.len(), 1);
        assert_eq!((twins[0].width, twins[0].height), (834.0, 1194.0));
        assert!(twins[0].name.ends_with("Tablet"), "{}", twins[0].name);

        run("design_frame_update", &json!({ "id": ids[0], "twin": "none" }), &c).unwrap();
        let canvas = on_disk(&main);
        assert!(canvas.twins_of(&ids[0]).is_empty());
        assert_eq!(canvas.pages[0].frames.len(), 1);

        // And back: a phone twin beside its main.
        run("design_frame_update", &json!({ "id": ids[0], "twin": "phone" }), &c).unwrap();
        let canvas = on_disk(&main);
        let main_frame = canvas.find_frame(&ids[0]).unwrap().1;
        let twins = canvas.twins_of(&ids[0]);
        assert_eq!((twins[0].width, twins[0].height), (390.0, 844.0));
        assert!(twins[0].x >= main_frame.x + main_frame.width);
        assert_eq!(twins[0].url, main_frame.url);

        // The installed app stands beside the phone, which can still be switched.
        run("design_frame_update", &json!({ "id": ids[0], "twin": "app" }), &c).unwrap();
        run("design_frame_update", &json!({ "id": ids[0], "twin": "tablet" }), &c).unwrap();
        run("design_frame_update", &json!({ "id": ids[0], "twin": "phone" }), &c).unwrap();
        let canvas = on_disk(&main);
        let twins = canvas.twins_of(&ids[0]);
        assert_eq!(twins.iter().map(|t| t.installed).collect::<Vec<_>>(), [false, true]);
        assert!(twins[1].x >= twins[0].x + twins[0].width);
        // What stands in the next twin's place leaves it.
        run("design_frame_remove", &json!({ "ids": [twins[1].id] }), &c).unwrap();
        let (x, y) = (twins[0].x + twins[0].width + GAP, twins[0].y);
        let next = ids_of(&run("design_frame_add", &json!({ "url": "/next", "x": x, "y": y }), &c).unwrap());
        run("design_frame_update", &json!({ "id": ids[0], "twin": "app" }), &c).unwrap();
        assert_eq!(frame_of(&main, &next[0]).x, x + 390.0 + GAP);
        run("design_frame_remove", &json!({ "ids": [next[0]] }), &c).unwrap();
        let app = on_disk(&main).twins_of(&ids[0])[1].id.clone();
        run("design_frame_update", &json!({ "id": app, "installed": false }), &c).unwrap();
        assert!(!on_disk(&main).find_frame(&app).unwrap().1.installed);
        run("design_frame_remove", &json!({ "ids": [app] }), &c).unwrap();

        // Removing a main removes its twin.
        let out = run("design_frame_remove", &json!({ "ids": [ids[0]] }), &c).unwrap();
        assert_eq!(json_of(&out)["removed"].as_array().unwrap().len(), 2);
        assert!(on_disk(&main).pages[0].frames.is_empty());
    }

    #[test]
    fn sections_hold_frames_and_move_them() {
        let (store, main, _) = setup("sections");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let section = json_of(&run("design_section_add", &json!({ "name": "Checkout" }), &c).unwrap())["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/checkout?v=a", "section": section, "variant": "A" }),
            &c,
        )
        .unwrap());
        let before = frame_of(&main, &ids[1]);
        assert_eq!(before.section.as_deref(), Some(section.as_str()));
        let s0 = on_disk(&main).pages[0].sections[0].clone();
        run(
            "design_section_update",
            &json!({ "id": section, "x": s0.x + 10.0, "name": "Pay" }),
            &c,
        )
        .unwrap();
        assert_eq!(frame_of(&main, &ids[1]).x, before.x + 10.0);
        assert_eq!(on_disk(&main).pages[0].sections[0].name, "Pay");
        run("design_section_remove", &json!({ "id": section }), &c).unwrap();
        let canvas = on_disk(&main);
        assert!(canvas.pages[0].sections.is_empty());
        assert_eq!(canvas.pages[0].frames.len(), 2, "its frames stay");
    }

    #[test]
    fn capture_refuses_when_the_server_is_not_running() {
        let (store, _, _) = setup("down");
        let canvases = Canvases::default();
        let caller = claude();
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/a" }),
            &ctx(&store, &canvases, &caller),
        )
        .unwrap());
        let asked = Mutex::new(false);
        let capture = |_: &Path, _: &str, _: Option<&str>| {
            *asked.lock().unwrap() = true;
            shot(Path::new("/"), "", None)
        };
        let c = Ctx {
            server: &stopped,
            capture: &capture,
            ..ctx(&store, &canvases, &caller)
        };
        let e = run("design_capture", &json!({ "frame": ids[0] }), &c).unwrap_err();
        assert_eq!(e, "The dev server isn't running: call design_server_start.");
        let e = run("design_proof", &json!({ "frame": ids[0] }), &c).unwrap_err();
        assert_eq!(e, "The dev server isn't running: call design_server_start.");
        assert!(!*asked.lock().unwrap());
    }

    #[test]
    fn capture_returns_an_image_block_and_saves_the_file() {
        let (store, main, _) = setup("capture");
        let canvases = Canvases::default();
        let caller = claude();
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/checkout", "name": "Checkout" }),
            &ctx(&store, &canvases, &caller),
        )
        .unwrap());
        let asked = Mutex::new(Vec::new());
        let capture = |root: &Path, frame: &str, path: Option<&str>| {
            asked
                .lock()
                .unwrap()
                .push((root.to_path_buf(), frame.to_owned(), path.map(str::to_owned)));
            shot(root, frame, path)
        };
        let c = Ctx {
            capture: &capture,
            ..ctx(&store, &canvases, &caller)
        };
        let out = run("design_capture", &json!({ "frame": ids[0] }), &c).unwrap();
        assert_eq!(out[0]["type"], "image");
        assert_eq!(out[0]["mimeType"], "image/png");
        let data = base64::engine::general_purpose::STANDARD
            .decode(out[0]["data"].as_str().unwrap())
            .unwrap();
        assert_eq!(data, png_header(1440, 900));
        let text = out[1]["text"].as_str().unwrap();
        assert!(text.starts_with("Checkout 1440×900, saved as "), "{text}");
        let file = PathBuf::from(text.rsplit_once("saved as ").unwrap().1);
        assert!(file.starts_with(main.join(".ava/design/captures")), "{text}");
        assert_eq!(std::fs::read(&file).unwrap(), png_header(1440, 900));

        let out = run("design_capture", &json!({ "frame": ids[0], "path": "button.pay" }), &c).unwrap();
        let text = out[1]["text"].as_str().unwrap();
        assert!(text.starts_with("Checkout button.pay 120×48, saved as "), "{text}");
        assert_eq!(
            asked.lock().unwrap()[1],
            (main.clone(), ids[0].clone(), Some("button.pay".to_owned()))
        );
        // A capture is no change to the canvas.
        assert_eq!(canvases.history(&main).len(), 1);
        let e = run("design_capture", &json!({ "frame": "nope" }), &c).unwrap_err();
        assert!(e.contains("nope"), "{e}");
    }

    #[test]
    fn a_capture_that_never_comes_back_says_so() {
        let (store, main, _) = setup("timeout");
        let canvases = Canvases::default();
        let caller = claude();
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/a" }),
            &ctx(&store, &canvases, &caller),
        )
        .unwrap());
        let silent = |_: &Path, _: &str, _: Option<&str>| Err(crate::design::capture::NO_ANSWER.to_owned());
        let c = Ctx {
            capture: &silent,
            ..ctx(&store, &canvases, &caller)
        };
        let e = run("design_capture", &json!({ "frame": ids[0] }), &c).unwrap_err();
        assert!(e.contains("45 s") && e.contains("design_server_status"), "{e}");
        let e = run("design_proof", &json!({ "frame": ids[0] }), &c).unwrap_err();
        assert!(e.contains("45 s"), "{e}");
        assert!(!main.join(".ava/design/captures").exists(), "nothing saved");
        assert!(on_disk(&main).proofs.is_empty(), "no proof without its capture");
        // The UI's own wait (10 s load and 20 s capture) fits in it.
        assert!(CAPTURE_TIMEOUT > Duration::from_secs(30));
    }

    /// Adds a frame and two comments by the user on it, one resolved, the open one with a capture.
    fn commented(store: &Store, canvases: &Canvases, caller: &Caller, root: &Path) -> (String, String) {
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/checkout", "name": "Checkout", "twin": "none" }),
            &ctx(store, canvases, caller),
        )
        .unwrap());
        let capture = crate::design::media::save_capture(root, &png_header(120, 48), "pay").unwrap();
        let comment = |id: &str, resolved: bool, capture: Option<String>| Change::AddComment {
            comment: Comment {
                id: id.into(),
                frame: ids[0].clone(),
                anchor: Some(crate::design::canvas::Anchor {
                    path: "button.pay".into(),
                    component: Some("PayButton".into()),
                    ..Default::default()
                }),
                capture,
                author: "you".into(),
                body: format!("Comment {id}"),
                at: 1,
                resolved,
                ..Default::default()
            },
        };
        canvases
            .apply(
                None,
                root,
                "you",
                "Comment",
                vec![comment("c1", false, Some(capture)), comment("c2", true, None)],
            )
            .unwrap();
        (ids[0].clone(), "c1".into())
    }

    #[test]
    fn comments_list_open_ones_with_their_captures() {
        let (store, main, _) = setup("comments");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let (frame, comment) = commented(&store, &canvases, &caller, &main);
        let out = run("design_comments", &json!({}), &c).unwrap();
        let list = json_of(&out);
        assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
        assert_eq!(list[0]["id"], "c1");
        assert_eq!(list[0]["body"], "Comment c1");
        assert_eq!(list[0]["anchor"]["component"], "PayButton");
        let capture = PathBuf::from(list[0]["capture"].as_str().unwrap());
        assert!(capture.is_absolute() && capture.is_file(), "{capture:?}");
        let images: Vec<_> = out.iter().filter(|b| b["type"] == "image").collect();
        assert_eq!(images.len(), 1);
        let all = json_of(&run("design_comments", &json!({ "resolved": true }), &c).unwrap());
        assert_eq!(all.as_array().unwrap().len(), 2);
        let other = json_of(&run("design_comments", &json!({ "frame": frame }), &c).unwrap());
        assert_eq!(other.as_array().unwrap().len(), 1);

        // Replying and resolving are one batch each, in the agent's name.
        run(
            "design_comment_reply",
            &json!({ "id": comment, "body": "Done: bigger." }),
            &c,
        )
        .unwrap();
        run("design_comment_resolve", &json!({ "id": comment }), &c).unwrap();
        let canvas = on_disk(&main);
        let c1 = canvas.comments.iter().find(|x| x.id == "c1").unwrap();
        assert_eq!(c1.replies[0].author, "Claude");
        assert_eq!(c1.replies[0].body, "Done: bigger.");
        assert!(c1.resolved);
        let history = canvases.history(&main);
        assert_eq!(history.len(), 4);
        assert_eq!(history[3].author, "Claude");
        assert!(
            json_of(&run("design_comments", &json!({}), &c).unwrap())
                .as_array()
                .unwrap()
                .is_empty()
        );
        let e = run("design_comment_reply", &json!({ "id": comment, "body": "  " }), &c).unwrap_err();
        assert!(e.contains("body"), "{e}");
        let e = run("design_comment_resolve", &json!({ "id": "nope" }), &c).unwrap_err();
        assert!(e.contains("nope") && e.contains("design_comments"), "{e}");
    }

    fn task_comments(store: &Store) -> Vec<String> {
        store.read(|d| d.projects[0].tasks[0].comments.iter().map(|c| c.body.clone()).collect())
    }

    #[test]
    fn a_completed_proof_comments_on_its_task() {
        let (store, main, worktree) = setup("proof");
        let canvases = Canvases::default();
        let caller = Caller {
            branch: Some("feat/x".into()),
            ..claude()
        };
        let c = ctx(&store, &canvases, &caller);
        let ids = ids(&run(
            "design_frame_add",
            &json!({ "url": "/checkout", "name": "Checkout", "twin": "none" }),
            &c,
        )
        .unwrap());
        let out = run(
            "design_proof",
            &json!({ "frame": ids[0], "path": "button.pay", "task": "HAL-1" }),
            &c,
        )
        .unwrap();
        let said = json_of(&out);
        let proof = said["proof"].as_str().unwrap().to_owned();
        assert!(said["after"].is_null());
        assert_eq!(out.iter().filter(|b| b["type"] == "image").count(), 1, "the before");
        assert!(task_comments(&store).is_empty(), "no comment before the after");
        let open = on_disk(&worktree).proofs[0].clone();
        assert_eq!(open.task.as_deref(), Some("t1"));
        assert_eq!(open.author, "Claude");

        let out = run("design_proof", &json!({ "proof": proof }), &c).unwrap();
        assert_eq!(
            out.iter().filter(|b| b["type"] == "image").count(),
            2,
            "before and after"
        );
        let done = on_disk(&worktree).proofs[0].clone();
        let after = done.after.clone().unwrap();
        let comments = task_comments(&store);
        assert_eq!(comments.len(), 1);
        assert_eq!(
            comments[0],
            format!(
                "Before/after proof of Checkout › button.pay: {} → {after} (Design view, session checkout)",
                done.before
            )
        );
        assert!(!main.join(".ava").exists());

        // A proof from a comment: its capture is the before, so it completes at once, and names the component.
        let (frame, comment) = commented(&store, &canvases, &caller, &worktree);
        let out = run("design_proof", &json!({ "comment": comment, "task": "t1" }), &c).unwrap();
        let said = json_of(&out);
        assert!(said["after"].is_string());
        let proof = on_disk(&worktree).proofs.last().unwrap().clone();
        assert_eq!(
            (proof.frame.as_str(), proof.comment.as_deref()),
            (frame.as_str(), Some("c1"))
        );
        assert!(task_comments(&store)[1].starts_with("Before/after proof of Checkout › PayButton: "));
        let e = run("design_proof", &json!({ "frame": ids[0], "task": "HAL-99" }), &c).unwrap_err();
        assert!(e.contains("HAL-99"), "{e}");
    }

    #[test]
    fn picks_name_the_frame_per_section() {
        let (store, main, _) = setup("picks");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let add_section = |name: &str| {
            json_of(&run("design_section_add", &json!({ "name": name }), &c).unwrap())["id"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let (checkout, cart) = (add_section("Checkout"), add_section("Cart"));
        let b = ids(&run(
            "design_frame_add",
            &json!({ "url": "/checkout?v=b", "name": "B · Steps", "section": checkout, "variant": "B" }),
            &c,
        )
        .unwrap());
        canvases
            .apply(
                None,
                &main,
                "you",
                "Pick",
                vec![Change::SetPick {
                    section: checkout.clone(),
                    frame: Some(b[0].clone()),
                }],
            )
            .unwrap();
        let picks = json_of(&run("design_picks", &json!({}), &c).unwrap());
        assert_eq!(
            picks,
            json!([
                { "section": { "id": checkout, "name": "Checkout" },
                  "frame": { "id": b[0], "name": "B · Steps", "url": "/checkout?v=b", "variant": "B" } },
                { "section": { "id": cart, "name": "Cart" }, "frame": null },
            ])
        );
        let frames = json_of(&run("design_frames", &json!({}), &c).unwrap());
        let section = &frames["pages"][0]["sections"][0];
        assert_eq!(section["picked"], json!(b[0]));
        assert_eq!(section["frames"][0]["variant"], "B");
        assert_eq!(section["frames"][1]["twinOf"], json!(b[0]));
    }

    #[test]
    fn references_and_server_status() {
        let (store, main, _) = setup("refs");
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);
        let file = crate::design::media::save_asset(&main, &png_header(10, 10), "logo").unwrap();
        canvases
            .apply(
                None,
                &main,
                "you",
                "Image",
                vec![Change::AddImage {
                    page: "page-1".into(),
                    image: crate::design::canvas::ImageRef {
                        id: "i1".into(),
                        name: "Moodboard".into(),
                        file: file.clone(),
                        width: 10.0,
                        height: 10.0,
                        ..Default::default()
                    },
                }],
            )
            .unwrap();
        let list = json_of(&run("design_references", &json!({}), &c).unwrap());
        assert_eq!(list[0]["file"], json!(main.join(&file).to_string_lossy()));
        let one = run("design_references", &json!({ "id": "i1" }), &c).unwrap();
        assert!(one.iter().any(|b| b["type"] == "image"));

        let s = json_of(&run("design_server_status", &json!({}), &c).unwrap());
        assert_eq!(s["state"], "running");
        assert_eq!(s["url"], "http://localhost:3000");
        assert_eq!(s["proxy"], "http://127.0.0.1:5555");
        assert_eq!(s["log"].as_array().unwrap().len(), 30);
        assert_eq!(s["log"][29], "line 40");
        let started = run("design_server_start", &json!({}), &c).unwrap();
        assert!(started[0]["text"].as_str().unwrap().contains("running"));
    }

    #[test]
    fn writes_follow_board_access() {
        let (store, main, _) = setup("access");
        let other = main.parent().unwrap().join("other");
        std::fs::create_dir_all(&other).unwrap();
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
        let canvases = Canvases::default();
        let caller = claude();
        let c = ctx(&store, &canvases, &caller);

        // An agent of p1 may not write into p2, which is not linked: nothing created.
        for (tool, args) in [
            ("design_frame_add", json!({ "project": "p2", "url": "/a" })),
            ("design_section_add", json!({ "project": "p2", "name": "A" })),
            ("design_server_start", json!({ "project": "p2" })),
        ] {
            let e = run(tool, &args, &c).unwrap_err();
            assert!(e.contains("You work in Halden") && e.contains("Other"), "{tool}: {e}");
        }
        assert!(!other.join(".ava").exists(), "a refused write leaves nothing behind");

        // Reads stay open.
        assert!(run("design_frames", &json!({ "project": "Other" }), &c).is_ok());
        assert!(run("design_picks", &json!({ "project": "p2" }), &c).is_ok());

        // Its own project, it may.
        run("design_frame_add", &json!({ "url": "/a" }), &c).unwrap();
        assert!(main.join(CANVAS_FILE).is_file());

        // An agent from outside AVA, with `outside` off, may not.
        let outside = Caller::default();
        let e = run(
            "design_frame_add",
            &json!({ "project": "p1", "url": "/b" }),
            &ctx(&store, &canvases, &outside),
        )
        .unwrap_err();
        assert!(e.contains("Only agents launched from a project"), "{e}");
        let e = run("design_frames", &json!({}), &ctx(&store, &canvases, &outside)).unwrap_err();
        assert!(e.contains("project"), "{e}");

        // A team member the user disabled may not either.
        let disabled = Caller {
            member: Some("m-off".into()),
            ..claude()
        };
        let e = run(
            "design_frame_add",
            &json!({ "url": "/c" }),
            &ctx(&store, &canvases, &disabled),
        )
        .unwrap_err();
        assert!(e.contains("disabled"), "{e}");
        assert_eq!(canvases.history(&main).len(), 1);
    }

    #[test]
    fn tools_list_the_sixteen_design_tools() {
        let all = tools();
        let names: Vec<&str> = all.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(
            names,
            [
                "design_server_start",
                "design_server_status",
                "design_frames",
                "design_frame_add",
                "design_frame_update",
                "design_frame_remove",
                "design_section_add",
                "design_section_update",
                "design_section_remove",
                "design_capture",
                "design_comments",
                "design_comment_reply",
                "design_comment_resolve",
                "design_picks",
                "design_proof",
                "design_references",
            ]
        );
        for tool in &all {
            let name = tool["name"].as_str().unwrap();
            assert_eq!(tool["inputSchema"]["type"], "object", "{name}");
            assert!(tool["inputSchema"]["properties"]["project"].is_object(), "{name}");
            assert!(tool["description"].as_str().is_some_and(|d| d.len() > 40), "{name}");
        }
        // The workflow is taught where the agent starts: 3 variants, the phone twin, capturing to check.
        let add = all[3]["description"].as_str().unwrap();
        assert!(
            add.contains("3 variants") && add.contains("phone") && add.contains("design_capture"),
            "{add}"
        );
    }
}
