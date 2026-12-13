//! `ask_user`, `ask_answer` and `ask_cancel` on AVA's MCP server (`board.rs` routes the `ask_` tools here). `ask_user`
//! stores the ask, tells the inbox, and holds the call until the user answers, the wait runs out or the client hangs up;
//! then the answer, or `pending` and how the answer will come.

use std::path::Path;
use std::time::Duration;

use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::model::{self, Ask, AskStatus, Asker, DeliveredBy, Delivery, Origin};
use super::wait::{AskWaits, WaitEnd};
use crate::board::Caller;
use crate::design::canvas::Canvas;
use crate::design::open::{Canvases, root_for};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// How long `ask_user` waits when the agent does not say.
pub const DEFAULT_WAIT: u64 = 600;
/// The longest wait an agent may ask for.
pub const MAX_WAIT: u64 = 3600;
/// How long a client that did not say how long it waits (no `X-Ava-Ask-Wait`) is held: under its own 60 s limit.
pub const UNKNOWN_CLIENT_WAIT: u64 = 50;
/// How often a waiting call looks at its client.
pub const TICK: Duration = Duration::from_secs(1);

/// How long a call waits: the `wait_seconds` asked (`None` is the default, 600 s), no longer than the client waits.
pub fn effective_wait(requested: Option<&Value>, client_max: Option<u64>) -> Result<Duration> {
    let asked = match requested {
        None | Some(Value::Null) => DEFAULT_WAIT,
        Some(v) => v
            .as_u64()
            .filter(|s| *s <= MAX_WAIT)
            .ok_or_else(|| format!("`wait_seconds` is a whole number of seconds from 0 to {MAX_WAIT}, not {v}."))?,
    };
    Ok(Duration::from_secs(
        asked.min(client_max.unwrap_or(UNKNOWN_CLIENT_WAIT)),
    ))
}

/// What a call needs: the store, who calls, the waits, how to read a folder's canvas, whether the client left, the
/// time (ms), how often to look at the client, and the app to tell the inbox (none in tests).
pub struct Ctx<'a> {
    pub store: &'a Store,
    pub caller: &'a Caller,
    pub waits: &'a AskWaits,
    pub canvas: &'a dyn Fn(&Path) -> Result<Canvas>,
    pub gone: &'a dyn Fn() -> bool,
    pub now: &'a dyn Fn() -> u64,
    pub tick: Duration,
    pub app: Option<&'a AppHandle>,
}

/// Runs an ask tool for an MCP caller; `gone` says whether its client hung up.
pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller, gone: &dyn Fn() -> bool) -> Result<Vec<Value>> {
    let store = app.state::<Store>();
    let waits = app.state::<AskWaits>();
    let canvases = app.state::<Canvases>();
    let canvas = |root: &Path| canvases.open(root).map(|state| state.canvas);
    let ctx = Ctx {
        store: &store,
        caller,
        waits: &waits,
        canvas: &canvas,
        gone,
        now: &crate::projects::now,
        tick: TICK,
        app: Some(app),
    };
    run(name, args, &ctx)
}

/// Runs an ask tool and returns its MCP content blocks.
pub fn run(name: &str, args: &Value, ctx: &Ctx) -> Result<Vec<Value>> {
    if !matches!(name, "ask_user" | "ask_answer" | "ask_cancel") {
        return Err(format!("There is no tool called {name}."));
    }
    if !(args.is_object() || args.is_null()) {
        return Err("The arguments are an object.".into());
    }
    match name {
        "ask_user" => ask_user(args, ctx, &project_of(args, ctx)?),
        "ask_answer" => ask_answer(args, ctx),
        _ => ask_cancel(args, ctx),
    }
}

/// An optional text argument: absent, null or blank is `None`.
fn text<'v>(args: &'v Value, key: &str) -> Result<Option<&'v str>> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.trim()).filter(|s| !s.is_empty())),
        Some(_) => Err(format!("`{key}` must be text.")),
    }
}

/// The project a call is about: the one named, else the caller's (the design tools' rule).
fn project_of(args: &Value, ctx: &Ctx) -> Result<String> {
    match text(args, "project")? {
        Some(key) => ctx
            .store
            .read(|d| crate::board::position(&d.projects, key).map(|i| d.projects[i].id.clone())),
        None => ctx.caller.project.clone().ok_or_else(|| {
            "Say which project: the project argument (an id or a name), or start the agent from AVA.".into()
        }),
    }
}

/// Who the caller is, as an ask keeps it: the project AVA launched it in, the lead, or an agent from outside AVA. A
/// team member that names no project is none of them: it could never read its answer, so it may not ask.
fn asker_of(caller: &Caller) -> Result<Asker> {
    if caller.lead() {
        return Ok(Asker::Lead);
    }
    match (&caller.project, &caller.member) {
        (Some(id), _) => Ok(Asker::Project { id: id.clone() }),
        (None, None) => Ok(Asker::Outside),
        (None, Some(_)) => Err(
            "AVA can't tell who you are: you run as a team member but name no project, so you could \
                                never read the answer. Start the agent from its project in AVA."
                .into(),
        ),
    }
}

/// Whether the caller may ask in `project`: the boards' rules.
fn may_change(ctx: &Ctx, project: &str) -> Result<()> {
    ctx.store
        .read(|d| crate::design::mcp::may_change(d, ctx.caller, project, "asks"))
}

/// Something changed in the asks: the waiting calls look again, the inbox reads them again.
fn changed(ctx: &Ctx) {
    ctx.waits.notify();
    if let Some(app) = ctx.app {
        let _ = app.emit("inbox-changed", ());
    }
}

fn new_id() -> String {
    format!("ask-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

fn ask_user(args: &Value, ctx: &Ctx, project: &str) -> Result<Vec<Value>> {
    let caller = ctx.caller;
    let limit = effective_wait(args.get("wait_seconds"), caller.ask_wait)?;
    let asked_by = asker_of(caller)?;
    may_change(ctx, project)?;
    // The caller's branch names a session of its own project only.
    let branch = caller
        .branch
        .clone()
        .filter(|_| caller.project.as_deref() == Some(project));
    let root = root_for(ctx.store, project, branch.as_deref())?;
    let task_id = match text(args, "task")? {
        Some(given) => Some(crate::design::mcp::task_of(ctx.store, project, given)?),
        None => None,
    };
    let canvas = match args.get("kind").and_then(Value::as_str) {
        Some("review") => Some((ctx.canvas)(&root)?),
        _ => None,
    };
    let project_name = ctx.store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project)
            .map_or_else(|| project.to_owned(), |p| p.name.clone())
    });
    let origin = Origin {
        project_id: project.to_owned(),
        project_name,
        folder: root.to_string_lossy().into_owned(),
        branch: branch.unwrap_or_default(),
        member_id: caller.member_id().map(str::to_owned),
        // As the inbox reads an agent's runtime: `claude`, `codex`…
        agent: caller
            .agent
            .as_deref()
            .and_then(|kind| serde_json::from_value(Value::String(kind.to_owned())).ok()),
        terminal: caller.terminal.clone(),
        task_id,
        asked_by,
    };
    let now = (ctx.now)();
    let ask = ctx.store.write(|d| {
        model::prune(&mut d.asks, now);
        let mut id = new_id();
        while d.asks.iter().any(|a| a.id == id) {
            id = new_id();
        }
        let open = model::open_in(&d.asks, project);
        let ask = model::new_ask(id, args, origin, canvas.as_ref(), open, now)?;
        d.asks.push(ask.clone());
        Ok(ask)
    })?;
    changed(ctx);
    // However the wait ends (answered, timed out, the client gone), the call gives the ask back now: still open, it
    // is marked returned, and the late path takes over.
    wait(ctx, &ask.id, limit);
    finish(ctx, &ask.id, DeliveredBy::Call)
}

/// Waits until the ask `id` is settled (or gone), `limit` passes, or the client hangs up.
fn wait(ctx: &Ctx, id: &str, limit: Duration) -> WaitEnd {
    let mut settled = || {
        ctx.store.read(|d| {
            d.asks
                .iter()
                .find(|a| a.id == id)
                .is_none_or(|a| a.status != AskStatus::Open)
        })
    };
    ctx.waits.wait_for(limit, ctx.tick, &mut settled, ctx.gone)
}

/// The ask `id` as the call gives it back, `by` this call: a settled answer is marked delivered (once); an open ask a
/// blocking call lets go of is marked returned, so the answer can be typed into its terminal later.
/// A client that left as the answer came (Esc a moment after the user sent it) gets nothing: the answer is not marked
/// delivered, the call counts as returned, and the answer is typed into its terminal (or read with `ask_answer`).
fn finish(ctx: &Ctx, id: &str, by: DeliveredBy) -> Result<Vec<Value>> {
    let left = (ctx.gone)();
    let due = |a: &Ask| match a.status {
        AskStatus::Open => by == DeliveredBy::Call && a.returned_at.is_none(),
        AskStatus::Answered | AskStatus::Skipped if left => a.delivered.is_none() && a.returned_at.is_none(),
        AskStatus::Answered | AskStatus::Skipped => a.delivered.is_none(),
        AskStatus::Cancelled => false,
    };
    let gone = || format!("The ask {id} is gone.");
    let current = ctx
        .store
        .read(|d| d.asks.iter().find(|a| a.id == id).cloned())
        .ok_or_else(gone)?;
    let ask = if due(&current) {
        let now = (ctx.now)();
        let ask = ctx.store.write(|d| {
            let a = d.asks.iter_mut().find(|a| a.id == id).ok_or_else(gone)?;
            if due(a) {
                if a.status == AskStatus::Open || left {
                    a.returned_at = Some(now);
                } else {
                    a.delivered = Some(Delivery { by, at: now });
                }
            }
            Ok(a.clone())
        })?;
        changed(ctx);
        if left
            && ask.status != AskStatus::Open
            && let Some(app) = ctx.app
        {
            super::deliver::try_deliver(app, id);
        }
        ask
    } else {
        current
    };
    Ok(blocks(&ask))
}

/// The answer as content blocks: its JSON, then a review's captures as images.
fn blocks(ask: &Ask) -> Vec<Value> {
    if ask.status == AskStatus::Open {
        return vec![say(model::pending_json(ask).to_string())];
    }
    let mut out = vec![say(model::answer_json(ask).to_string())];
    for path in model::capture_files(ask) {
        if let Some(image) = crate::design::mcp::image_block(Path::new(&path)) {
            out.push(say(format!("The capture {path}:")));
            out.push(image);
        }
    }
    out
}

fn say(text: String) -> Value {
    json!({ "type": "text", "text": text })
}

/// The ask `id`, for the caller that made it, which may `verb` it (`read`, `withdraw`): whichever project it asked in
/// (a linked one, or any for the lead and agents outside AVA). The `project` argument, when given, narrows the search.
fn find(args: &Value, ctx: &Ctx, verb: &str) -> Result<String> {
    let id = text(args, "id")?.ok_or("Give the ask's `id`, as ask_user answered it.")?;
    let me = asker_of(ctx.caller)?;
    let scope = match text(args, "project")? {
        Some(_) => Some(project_of(args, ctx)?),
        None => None,
    };
    ctx.store.read(|d| {
        let name_of = |p: &str| {
            d.projects
                .iter()
                .find(|x| x.id == p)
                .map_or_else(|| p.to_owned(), |x| x.name.clone())
        };
        let found = d
            .asks
            .iter()
            .find(|a| a.id == id && scope.as_ref().is_none_or(|p| &a.project_id == p));
        let Some(ask) = found else {
            return Err(match scope.as_deref().or(ctx.caller.project.as_deref()) {
                Some(p) => format!("There is no ask {id} in {}.", name_of(p)),
                None => format!("There is no ask {id}."),
            });
        };
        let owner = model::asker(ask);
        if owner == me {
            return Ok(id.to_owned());
        }
        let whose = match &owner {
            Asker::Project { id } => format!("{}'s agents", name_of(id)),
            Asker::Lead => "the lead".into(),
            Asker::Outside => "agents started outside AVA".into(),
        };
        Err(match &me {
            Asker::Project { id: from } => {
                format!(
                    "You work in {}: only {whose}, which asked it, may {verb} the ask {id}.",
                    name_of(from)
                )
            }
            _ => format!("Only {whose}, which asked it, may {verb} the ask {id}."),
        })
    })
}

fn ask_answer(args: &Value, ctx: &Ctx) -> Result<Vec<Value>> {
    // A poll unless the agent asks to wait.
    let requested = args
        .get("wait_seconds")
        .filter(|v| !v.is_null())
        .unwrap_or(&json!(0))
        .clone();
    let limit = effective_wait(Some(&requested), ctx.caller.ask_wait)?;
    let id = find(args, ctx, "read")?;
    if !limit.is_zero() {
        wait(ctx, &id, limit);
    }
    finish(ctx, &id, DeliveredBy::Tool)
}

fn ask_cancel(args: &Value, ctx: &Ctx) -> Result<Vec<Value>> {
    // A withdrawal is a write: a disabled team member's is refused, as on the boards.
    ctx.store.read(|d| crate::board::check_member(d, ctx.caller))?;
    let id = find(args, ctx, "withdraw")?;
    let reason = text(args, "reason")?.map(str::to_owned);
    if let Some(r) = &reason
        && r.chars().count() > model::MAX_REASON
    {
        return Err(format!(
            "`reason` is {} characters: keep it to {}.",
            r.chars().count(),
            model::MAX_REASON
        ));
    }
    let now = (ctx.now)();
    ctx.store.write(|d| {
        let ask = d
            .asks
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or_else(|| format!("The ask {id} is gone."))?;
        model::cancel(ask, now)?;
        ask.reason = reason;
        Ok(())
    })?;
    changed(ctx);
    Ok(vec![say("Withdrawn.".into())])
}

/// The ask tools, as `tools/list` lists them.
pub fn tools() -> Vec<Value> {
    let project = json!({
        "type": "string",
        "description": "The project's id or name; the one you were started in by default.",
    });
    let wait =
        |description: &str| json!({ "type": "integer", "minimum": 0, "maximum": MAX_WAIT, "description": description });
    let id = json!({ "type": "string", "description": "The ask's id, as ask_user answered it (ask-…)." });
    vec![
        json!({
            "name": "ask_user",
            "description": "Ask the user and wait for the answer in AVA's inbox. kind `questionnaire`: 1–6 questions, \
                each with 2–4 options (label, optional description, `recommended`); the user can always write their \
                own answer instead, and pick several options where `multiple` is true. kind `review`: sections of the \
                Design view's canvas for the user to review: they star one frame per section, comment on elements and \
                add a note. Waits until the user answers or `wait_seconds` pass (600 by default, 3600 at most), then \
                answers `status: pending` with the ask's `id`: end your turn, AVA types the answer into your terminal \
                when it comes; without an AVA terminal, call `ask_answer`. `status: skipped` means the user left it \
                to you: follow its `note` when there is one, otherwise decide yourself. Use it whenever you would ask the user to \
                choose: brainstorming, grilling, a plan's open questions, which variant to build.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "kind": { "type": "string", "enum": ["questionnaire", "review"] },
                    "title": {
                        "type": "string",
                        "description": "One line the inbox shows; by default the first question, or \"Review <sections>\".",
                    },
                    "context": { "type": "string", "description": "Markdown: why you ask, what you know so far." },
                    "questions": {
                        "type": "array",
                        "description": "A questionnaire's questions, 1 to 6.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string", "description": "q1, q2… by default." },
                                "header": { "type": "string", "description": "A short tag, 24 characters at most." },
                                "question": { "type": "string" },
                                "options": {
                                    "type": "array",
                                    "description": "2 to 4 options; the user can always write their own answer.",
                                    "items": {
                                        "type": "object",
                                        "properties": {
                                            "label": { "type": "string", "description": "1 to 80 characters, unique in its question." },
                                            "description": { "type": "string" },
                                            "recommended": { "type": "boolean" },
                                        },
                                        "required": ["label"],
                                    },
                                },
                                "multiple": { "type": "boolean", "description": "Several options may be picked." },
                            },
                            "required": ["question", "options"],
                        },
                    },
                    "review": {
                        "type": "object",
                        "description": "A review's sections of the canvas, on one page.",
                        "properties": {
                            "page": { "type": "string", "description": "The page's id or name; the sections' by default." },
                            "sections": {
                                "type": "array",
                                "items": { "type": "string" },
                                "description": "1 to 6 sections, by id or name (design_frames lists them).",
                            },
                            "prompt": { "type": "string", "description": "Markdown: what to look at." },
                        },
                        "required": ["sections"],
                    },
                    "task": { "type": "string", "description": "A board task the ask is about: its id, key or number." },
                    "wait_seconds": wait("How long to wait for the answer: 600 by default, 3600 at most."),
                },
                "required": ["kind"],
            },
        }),
        json!({
            "name": "ask_answer",
            "description": "The answer to one of your asks: `answered` with the answers (a review's picks, comments with \
                their anchors and captures, and note; the captures also as images), `skipped` (decide yourself and say \
                what you chose; when it has a `note`, follow the note), `cancelled`, or `pending`. `wait_seconds` (0 \
                by default) waits for it like ask_user.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "id": id,
                    "wait_seconds": wait("How long to wait for the answer: 0 by default (look and return), 3600 at most."),
                },
                "required": ["id"],
            },
        }),
        json!({
            "name": "ask_cancel",
            "description": "Withdraws an open ask you no longer need (you decided, or the question changed); it leaves \
                the user's inbox.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "id": id,
                    "reason": { "type": "string", "description": "Why, in a sentence: the user sees it." },
                },
                "required": ["id"],
            },
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asks::model::{AskStatus, DeliveredBy, QuestionAnswer, Reply, open_in, settle};
    use crate::design::mcp::tests::{png_header, setup};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::time::Instant;

    const TEST_TICK: Duration = Duration::from_millis(10);

    /// The design tools' test store (project `p1`, "Halden", key HAL, its main copy, a session on `feat/x` and task
    /// `t1`), the waits, whether the client left, and a clock that moves by one at each reading.
    struct Env {
        store: Store,
        main: PathBuf,
        worktree: PathBuf,
        waits: AskWaits,
        gone: AtomicBool,
        clock: AtomicU64,
    }

    fn env(name: &str) -> Env {
        let (store, main, worktree) = setup(&format!("asks-{name}"));
        Env {
            store,
            main,
            worktree,
            waits: AskWaits::default(),
            gone: AtomicBool::new(false),
            clock: AtomicU64::new(1000),
        }
    }

    /// The canvas any folder has: one page, a section "Checkout" with two frames, two comments with captures.
    fn canvas(_: &Path) -> Result<Canvas> {
        serde_json::from_value(json!({
            "pages": [{
                "id": "pg", "name": "Checkout",
                "sections": [{ "id": "sec-a", "name": "Checkout" }],
                "frames": [
                    { "id": "f-a", "name": "A · Cart", "url": "/a", "section": "sec-a", "variant": "A" },
                    { "id": "f-b", "name": "B · Steps", "url": "/b", "section": "sec-a", "variant": "B" }
                ]
            }],
            "picks": { "sec-a": "f-b" },
            "comments": [
                { "id": "c1", "frame": "f-b", "body": "Too tight", "capture": ".ava/design/captures/c1.png" },
                { "id": "c2", "frame": "f-a", "body": "Wrong copy", "capture": ".ava/design/captures/c2.png" }
            ]
        }))
        .map_err(|e| e.to_string())
    }

    fn with<R>(env: &Env, caller: &Caller, f: impl FnOnce(&Ctx) -> R) -> R {
        let gone = || env.gone.load(Ordering::SeqCst);
        let now = || env.clock.fetch_add(1, Ordering::SeqCst);
        let ctx = Ctx {
            store: &env.store,
            caller,
            waits: &env.waits,
            canvas: &canvas,
            gone: &gone,
            now: &now,
            tick: TEST_TICK,
            app: None,
        };
        f(&ctx)
    }

    /// Claude Code launched by AVA in p1, configured for long waits.
    fn claude() -> Caller {
        Caller {
            project: Some("p1".into()),
            agent: Some("claude".into()),
            ask_wait: Some(3600),
            ..Default::default()
        }
    }

    fn questionnaire(wait: u64) -> Value {
        json!({
            "kind": "questionnaire",
            "context": "The refund flow needs a rule.",
            "questions": [{
                "question": "Where does a partial refund go?",
                "options": [{ "label": "Original card" }, { "label": "Store credit", "recommended": true }]
            }],
            "wait_seconds": wait,
        })
    }

    fn json_of(blocks: &[Value]) -> Value {
        serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap()
    }

    fn ask_of(env: &Env, id: &str) -> crate::asks::model::Ask {
        env.store.read(|d| d.asks.iter().find(|a| a.id == id).cloned()).unwrap()
    }

    /// The user answers the open ask `id` with `label`, as the inbox does.
    fn answer(env: &Env, id: &str, label: &str) {
        env.store
            .write(|d| {
                let ask = d.asks.iter_mut().find(|a| a.id == id).ok_or("no ask")?;
                let reply = Reply::Questionnaire {
                    answers: vec![QuestionAnswer {
                        question: "q1".into(),
                        choices: vec![label.into()],
                        other: None,
                    }],
                    note: None,
                };
                settle(ask, reply, None, Path::new("/"), 5000)
            })
            .unwrap();
        env.waits.notify();
    }

    #[test]
    fn effective_wait_caps_unknown_clients_at_50_seconds() {
        assert_eq!(effective_wait(None, None).unwrap(), Duration::from_secs(50));
        assert_eq!(effective_wait(None, Some(3600)).unwrap(), Duration::from_secs(600));
        assert_eq!(
            effective_wait(Some(&json!(3600)), None).unwrap(),
            Duration::from_secs(50)
        );
        assert_eq!(effective_wait(Some(&json!(0)), Some(3600)).unwrap(), Duration::ZERO);
        assert_eq!(
            effective_wait(Some(&json!(1200)), Some(99999)).unwrap(),
            Duration::from_secs(1200)
        );
        assert!(
            effective_wait(Some(&json!(4000)), Some(3600))
                .unwrap_err()
                .contains("3600")
        );
        assert!(effective_wait(Some(&json!(-1)), None).is_err());
        assert!(effective_wait(Some(&json!(1.5)), None).is_err());
        assert!(effective_wait(Some(&json!("600")), None).is_err());
        // A client that says it waits less than asked is waited for no longer.
        assert_eq!(
            effective_wait(Some(&json!(600)), Some(30)).unwrap(),
            Duration::from_secs(30)
        );
        // `null` is left out.
        assert_eq!(
            effective_wait(Some(&Value::Null), Some(3600)).unwrap(),
            Duration::from_secs(600)
        );
    }

    #[test]
    fn a_call_returns_the_answer_given_while_it_waits() {
        let env = env("waits");
        let caller = Caller {
            terminal: Some("0a1b2c3d-7".into()),
            ..claude()
        };
        let started = Instant::now();
        let out = std::thread::scope(|s| {
            s.spawn(|| {
                // The user answers 50 ms after the ask shows in the inbox.
                let id = loop {
                    let open = env.store.read(|d| d.asks.first().map(|a| a.id.clone()));
                    if let Some(id) = open {
                        break id;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                };
                std::thread::sleep(Duration::from_millis(50));
                answer(&env, &id, "Store credit");
            });
            with(&env, &caller, |c| run("ask_user", &questionnaire(5), c)).unwrap()
        });
        assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
        let v = json_of(&out);
        assert_eq!(v["status"], "answered", "{v}");
        assert_eq!(v["answers"][0]["question"], "Where does a partial refund go?");
        assert_eq!(v["answers"][0]["choices"], json!(["Store credit"]));
        assert!(v.get("delivery").is_none(), "an answer is no pending: {v}");
        let id = v["id"].as_str().unwrap();
        assert!(
            id.len() == 12 && id.starts_with("ask-") && id[4..].chars().all(|c| c.is_ascii_hexdigit()),
            "{id}"
        );
        let ask = ask_of(&env, id);
        assert_eq!(ask.delivered.as_ref().map(|d| d.by), Some(DeliveredBy::Call));
        assert_eq!(ask.returned_at, None, "the call held it to the end");
    }

    #[test]
    fn an_ask_records_who_asked_and_where() {
        let env = env("origin");
        let caller = Caller {
            branch: Some("feat/x".into()),
            terminal: Some("0a1b2c3d-7".into()),
            ..claude()
        };
        let mut args = questionnaire(0);
        args["task"] = json!("HAL-1");
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &args, c)).unwrap());
        let ask = ask_of(&env, v["id"].as_str().unwrap());
        assert_eq!(ask.project_id, "p1");
        assert_eq!(PathBuf::from(&ask.folder), env.worktree, "the session's copy");
        assert_eq!(ask.branch, "feat/x");
        assert_eq!(ask.agent, Some(crate::agents::AgentKind::Claude));
        assert_eq!(ask.terminal.as_deref(), Some("0a1b2c3d-7"));
        assert_eq!(ask.task_id.as_deref(), Some("t1"));
        assert_eq!(ask.context.as_deref(), Some("The refund flow needs a rule."));
        assert_eq!(ask.title, "Where does a partial refund go?");
        // Without a branch, the main copy; an unknown task is refused before anything is stored.
        let v = json_of(&with(&env, &claude(), |c| run("ask_user", &questionnaire(0), c)).unwrap());
        assert_eq!(PathBuf::from(ask_of(&env, v["id"].as_str().unwrap()).folder), env.main);
        args["task"] = json!("HAL-99");
        let e = with(&env, &caller, |c| run("ask_user", &args, c)).unwrap_err();
        assert!(e.contains("HAL-99") && e.contains("list_tasks"), "{e}");
        assert_eq!(env.store.read(|d| d.asks.len()), 2);
        // No project known: say which.
        let e = with(&env, &Caller::default(), |c| run("ask_user", &questionnaire(0), c)).unwrap_err();
        assert!(e.contains("project"), "{e}");
    }

    #[test]
    fn a_call_that_times_out_is_pending_and_marked_returned() {
        let env = env("timeout");
        let v = json_of(&with(&env, &claude(), |c| run("ask_user", &questionnaire(0), c)).unwrap());
        assert_eq!(
            (v["status"].as_str(), v["delivery"].as_str()),
            (Some("pending"), Some("ask_answer"))
        );
        assert!(v["next"].as_str().unwrap().contains("ask_answer"), "{v}");
        let ask = ask_of(&env, v["id"].as_str().unwrap());
        assert_eq!(ask.status, AskStatus::Open, "it stays in the inbox");
        assert!(ask.returned_at.is_some());
        assert_eq!(ask.delivered, None);

        let caller = Caller {
            terminal: Some("0a1b2c3d-7".into()),
            ..claude()
        };
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        assert_eq!(v["delivery"], "terminal");
        assert!(v["next"].as_str().unwrap().contains("terminal"), "{v}");
        assert!(ask_of(&env, v["id"].as_str().unwrap()).returned_at.is_some());

        // A wait past the cap is refused before an ask is made.
        let e = with(&env, &caller, |c| run("ask_user", &questionnaire(4000), c)).unwrap_err();
        assert!(e.contains("3600"), "{e}");
        assert_eq!(env.store.read(|d| d.asks.len()), 2);
    }

    #[test]
    fn a_call_whose_client_left_stops_waiting_and_marks_returned() {
        let env = env("gone");
        env.gone.store(true, Ordering::SeqCst);
        let started = Instant::now();
        let v = json_of(&with(&env, &claude(), |c| run("ask_user", &questionnaire(600), c)).unwrap());
        assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
        assert_eq!(v["status"], "pending");
        let ask = ask_of(&env, v["id"].as_str().unwrap());
        assert!(ask.returned_at.is_some());
        assert_eq!(ask.status, AskStatus::Open);
    }

    #[test]
    fn ask_answer_reads_a_late_answer_once_and_marks_it_delivered() {
        let env = env("late");
        let caller = claude();
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        let id = v["id"].as_str().unwrap().to_owned();

        // Still open: a poll says pending, at once.
        let started = Instant::now();
        let v = json_of(&with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert!(started.elapsed() < Duration::from_millis(500));
        assert_eq!(
            (v["status"].as_str(), v["id"].as_str()),
            (Some("pending"), Some(id.as_str()))
        );
        assert_eq!(ask_of(&env, &id).delivered, None);

        answer(&env, &id, "Original card");
        let v = json_of(&with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert_eq!(v["status"], "answered");
        assert_eq!(v["answers"][0]["choices"], json!(["Original card"]));
        let first = ask_of(&env, &id).delivered.unwrap();
        assert_eq!(first.by, DeliveredBy::Tool);

        // Read again: the same answer, delivered once (the first time stays).
        let v = json_of(&with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert_eq!(v["status"], "answered");
        assert_eq!(ask_of(&env, &id).delivered, Some(first));

        // `wait_seconds` waits for an answer like ask_user.
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        let second = v["id"].as_str().unwrap().to_owned();
        let v = std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(50));
                answer(&env, &second, "Store credit");
            });
            json_of(
                &with(&env, &caller, |c| {
                    run("ask_answer", &json!({ "id": second, "wait_seconds": 5 }), c)
                })
                .unwrap(),
            )
        });
        assert_eq!(v["status"], "answered", "{v}");

        let e = with(&env, &caller, |c| run("ask_answer", &json!({ "id": "ask-nope" }), c)).unwrap_err();
        assert_eq!(e, "There is no ask ask-nope in Halden.");
    }

    /// Adds project `p2` ("Other"), not linked to p1.
    fn add_other(env: &Env) {
        let other = env.main.parent().unwrap().join("other");
        std::fs::create_dir_all(&other).unwrap();
        env.store
            .write(|d| {
                d.projects.push(
                    serde_json::from_value(json!({
                        "id": "p2", "name": "Other", "createdAt": 0, "path": other.to_string_lossy(),
                    }))
                    .unwrap(),
                );
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn ask_answer_refuses_an_ask_of_another_project() {
        let env = env("other");
        add_other(&env);
        let theirs = Caller {
            project: Some("p2".into()),
            ..claude()
        };
        let v = json_of(&with(&env, &theirs, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        let id = v["id"].as_str().unwrap().to_owned();
        answer(&env, &id, "Store credit");

        // p1's agent may not read it, by its id alone or naming p2.
        let e = with(&env, &claude(), |c| run("ask_answer", &json!({ "id": id }), c)).unwrap_err();
        assert_eq!(
            e,
            format!("You work in Halden: only Other's agents, which asked it, may read the ask {id}.")
        );
        let e = with(&env, &claude(), |c| {
            run("ask_answer", &json!({ "id": id, "project": "p2" }), c)
        })
        .unwrap_err();
        assert!(e.contains("You work in Halden") && e.contains("Other"), "{e}");
        assert!(
            e.contains("read") && !e.contains("change"),
            "a read is refused as a read: {e}"
        );
        let e = with(&env, &claude(), |c| {
            run("ask_cancel", &json!({ "id": id, "project": "Other" }), c)
        })
        .unwrap_err();
        assert!(e.contains("You work in Halden") && e.contains("withdraw"), "{e}");
        assert_eq!(ask_of(&env, &id).delivered, None, "nothing was read");

        // A project linked to p2 writes on its board, but its asks are p2's own agents' alone.
        env.store
            .write(|d| {
                d.settings.board_access.links.push(crate::board::BoardLink {
                    from: "p1".into(),
                    to: "p2".into(),
                });
                Ok(())
            })
            .unwrap();
        let e = with(&env, &claude(), |c| {
            run("ask_answer", &json!({ "id": id, "project": "p2" }), c)
        })
        .unwrap_err();
        assert!(e.contains("You work in Halden") && e.contains("read"), "{e}");
        let e = with(&env, &claude(), |c| {
            run("ask_cancel", &json!({ "id": id, "project": "p2" }), c)
        })
        .unwrap_err();
        assert!(e.contains("withdraw"), "{e}");
        // An agent from outside AVA neither, though outside agents may write to the boards.
        assert!(env.store.read(|d| d.settings.board_access.outside));
        let outside = Caller::default();
        let e = with(&env, &outside, |c| {
            run("ask_answer", &json!({ "id": id, "project": "Other" }), c)
        })
        .unwrap_err();
        assert!(e.contains("Other") && e.contains("read"), "{e}");
        let e = with(&env, &outside, |c| {
            run("ask_cancel", &json!({ "id": id, "project": "Other" }), c)
        })
        .unwrap_err();
        assert!(e.contains("Other") && e.contains("withdraw"), "{e}");
        assert_eq!(ask_of(&env, &id).delivered, None, "nothing was read");
        assert_eq!(ask_of(&env, &id).status, AskStatus::Answered, "nor withdrawn");

        // Its own agent reads it.
        let v = json_of(&with(&env, &theirs, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert_eq!(v["status"], "answered");
    }

    /// The user answers (or the agent withdraws) only through the caller that asked: the lead, an agent outside AVA, a
    /// project's agent asking into a linked project. Each reads its late answer and withdraws its ask with no
    /// `project` argument; the others may not.
    #[test]
    fn the_caller_that_asked_reads_and_withdraws_its_ask() {
        let env = env("asker");
        add_other(&env);
        env.store
            .write(|d| {
                d.settings.board_access.links.push(crate::board::BoardLink {
                    from: "p1".into(),
                    to: "p2".into(),
                });
                Ok(())
            })
            .unwrap();
        let lead = Caller {
            member: Some(crate::bots::LEAD.into()),
            ..Default::default()
        };
        let outside = Caller::default();
        let linked = claude();
        let into = |project: &str| {
            let mut args = questionnaire(0);
            args["project"] = json!(project);
            args
        };
        for (caller, project, who) in [
            (&lead, "Halden", "the lead"),
            (&outside, "Halden", "agents started outside AVA"),
            (&linked, "Other", "Halden's agents"),
        ] {
            // Asked, then read once the user answers.
            let v = json_of(&with(&env, caller, |c| run("ask_user", &into(project), c)).unwrap());
            assert_eq!(v["delivery"], "ask_answer", "{who}: {v}");
            let id = v["id"].as_str().unwrap().to_owned();
            answer(&env, &id, "Store credit");
            let v = json_of(&with(&env, caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
            assert_eq!(v["status"], "answered", "{who}: {v}");
            assert_eq!(ask_of(&env, &id).delivered.map(|d| d.by), Some(DeliveredBy::Tool));

            // Asked again, then withdrawn; meanwhile another caller may neither read nor withdraw it.
            let v = json_of(&with(&env, caller, |c| run("ask_user", &into(project), c)).unwrap());
            let id = v["id"].as_str().unwrap().to_owned();
            let stranger = Caller {
                project: Some("p2".into()),
                ..claude()
            };
            for other in [&lead, &outside, &linked, &stranger]
                .into_iter()
                .filter(|c| **c != *caller)
            {
                let e = with(&env, other, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap_err();
                assert!(e.contains(who) && e.contains("read"), "{who}: {e}");
                let e = with(&env, other, |c| run("ask_cancel", &json!({ "id": id }), c)).unwrap_err();
                assert!(e.contains(who) && e.contains("withdraw"), "{who}: {e}");
            }
            assert_eq!(ask_of(&env, &id).status, AskStatus::Open);
            with(&env, caller, |c| run("ask_cancel", &json!({ "id": id }), c)).unwrap();
            assert_eq!(ask_of(&env, &id).status, AskStatus::Cancelled, "{who}");
        }

        // A team member that names no project can't be known again: it may not ask.
        let nameless = Caller {
            member: Some("m1".into()),
            ..Default::default()
        };
        let e = with(&env, &nameless, |c| run("ask_user", &into("Halden"), c)).unwrap_err();
        assert!(e.contains("can't tell who you are"), "{e}");
        let e = with(&env, &nameless, |c| run("ask_answer", &json!({ "id": "ask-x" }), c)).unwrap_err();
        assert!(e.contains("can't tell who you are"), "{e}");
        // An unknown id, with or without a project.
        let e = with(&env, &lead, |c| run("ask_answer", &json!({ "id": "ask-nope" }), c)).unwrap_err();
        assert_eq!(e, "There is no ask ask-nope.");
        let e = with(&env, &lead, |c| {
            run("ask_answer", &json!({ "id": "ask-nope", "project": "Other" }), c)
        })
        .unwrap_err();
        assert_eq!(e, "There is no ask ask-nope in Other.");
    }

    /// The user answers just as the client leaves: the answer is not marked delivered to the dead call, which counts
    /// as returned, so the late path (the terminal, ask_answer) takes it.
    #[test]
    fn an_answer_to_a_client_that_left_is_not_marked_delivered() {
        let env = env("left");
        let caller = Caller {
            terminal: Some("0a1b2c3d-7".into()),
            ..claude()
        };
        let held = |env: &Env| {
            let v = json_of(&with(env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
            let id = v["id"].as_str().unwrap().to_owned();
            // Still held by its call, as when the answer comes within the wait.
            env.store
                .write(|d| {
                    d.asks.iter_mut().find(|a| a.id == id).unwrap().returned_at = None;
                    Ok(())
                })
                .unwrap();
            answer(env, &id, "Store credit");
            id
        };
        let id = held(&env);
        env.gone.store(true, Ordering::SeqCst);
        let v = json_of(&with(&env, &caller, |c| finish(c, &id, DeliveredBy::Call)).unwrap());
        assert_eq!(v["status"], "answered");
        let ask = ask_of(&env, &id);
        assert_eq!(ask.delivered, None, "nobody read it");
        assert!(ask.returned_at.is_some(), "the late path takes it");
        // Its own agent reads it later.
        env.gone.store(false, Ordering::SeqCst);
        let v = json_of(&with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert_eq!(v["status"], "answered");
        assert_eq!(ask_of(&env, &id).delivered.map(|d| d.by), Some(DeliveredBy::Tool));

        // A client still there gets it.
        let id = held(&env);
        with(&env, &caller, |c| finish(c, &id, DeliveredBy::Call)).unwrap();
        let ask = ask_of(&env, &id);
        assert_eq!(ask.delivered.map(|d| d.by), Some(DeliveredBy::Call));
        assert_eq!(ask.returned_at, None);
    }

    #[test]
    fn ask_cancel_takes_it_out_of_the_open_asks() {
        let env = env("cancel");
        let caller = claude();
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        let id = v["id"].as_str().unwrap().to_owned();
        assert_eq!(env.store.read(|d| open_in(&d.asks, "p1")), 1);
        let out = with(&env, &caller, |c| {
            run(
                "ask_cancel",
                &json!({ "id": id, "reason": "Decided: store credit." }),
                c,
            )
        })
        .unwrap();
        assert_eq!(out, vec![json!({ "type": "text", "text": "Withdrawn." })]);
        assert_eq!(env.store.read(|d| open_in(&d.asks, "p1")), 0);
        let ask = ask_of(&env, &id);
        assert_eq!(ask.status, AskStatus::Cancelled);
        assert_eq!(ask.reason.as_deref(), Some("Decided: store credit."));
        assert!(ask.settled_at.is_some());
        let v = json_of(&with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap());
        assert_eq!(v["status"], "cancelled");

        let e = with(&env, &caller, |c| run("ask_cancel", &json!({ "id": id }), c)).unwrap_err();
        assert!(e.contains("already withdrawn"), "{e}");
        // An answered ask is not withdrawn.
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &questionnaire(0), c)).unwrap());
        let answered = v["id"].as_str().unwrap().to_owned();
        answer(&env, &answered, "Store credit");
        let e = with(&env, &caller, |c| run("ask_cancel", &json!({ "id": answered }), c)).unwrap_err();
        assert!(e.contains("already answered"), "{e}");
        let e = with(&env, &caller, |c| run("ask_cancel", &json!({ "reason": "x" }), c)).unwrap_err();
        assert!(e.contains("id"), "{e}");
    }

    #[test]
    fn a_review_answer_carries_its_captures_as_images() {
        let env = env("review");
        let captures = env.main.join(".ava/design/captures");
        std::fs::create_dir_all(&captures).unwrap();
        std::fs::write(captures.join("c1.png"), png_header(120, 48)).unwrap();
        std::fs::write(captures.join("c2.png"), png_header(64, 64)).unwrap();
        let caller = claude();
        let args = json!({
            "kind": "review",
            "review": { "sections": ["Checkout"], "prompt": "Which checkout?" },
            "wait_seconds": 0,
        });
        let v = json_of(&with(&env, &caller, |c| run("ask_user", &args, c)).unwrap());
        assert_eq!(v["status"], "pending");
        let id = v["id"].as_str().unwrap().to_owned();
        let ask = ask_of(&env, &id);
        assert_eq!(ask.title, "Review Checkout");
        assert!(matches!(
            &ask.body,
            crate::asks::model::AskBody::Review { section_names, .. } if section_names == &["Checkout".to_string()]
        ));

        // The user picks B and sends both comments.
        let c = canvas(&env.main).unwrap();
        env.store
            .write(|d| {
                let ask = d.asks.iter_mut().find(|a| a.id == id).unwrap();
                let reply = Reply::Review {
                    comments: vec!["c1".into(), "c2".into()],
                    note: Some("B, tighter.".into()),
                };
                settle(ask, reply, Some(&c), &env.main, 6000)
            })
            .unwrap();
        let out = with(&env, &caller, |c| run("ask_answer", &json!({ "id": id }), c)).unwrap();
        let v = json_of(&out);
        assert_eq!(v["status"], "answered");
        assert_eq!(v["picks"][0]["frame"]["name"], "B · Steps");
        assert_eq!(v["note"], "B, tighter.");
        let images: Vec<&Value> = out.iter().filter(|b| b["type"] == "image").collect();
        assert_eq!(images.len(), 2, "{out:?}");
        assert!(images.iter().all(|b| b["mimeType"] == "image/png"));

        // A review of a section that is not on the canvas is refused, naming it.
        let bad = json!({ "kind": "review", "review": { "sections": ["Nope"] }, "wait_seconds": 0 });
        let e = with(&env, &caller, |c| run("ask_user", &bad, c)).unwrap_err();
        assert!(e.contains("Nope"), "{e}");
    }

    #[test]
    fn ask_user_follows_board_access() {
        let env = env("access");
        add_other(&env);
        env.store
            .write(|d| {
                d.projects[0].team = serde_json::from_value(json!({ "members": [
                    { "id": "m-off", "botId": "b", "createdAt": 1, "enabled": false }
                ]}))
                .unwrap();
                d.settings.board_access.outside = false;
                Ok(())
            })
            .unwrap();

        let disabled = Caller {
            member: Some("m-off".into()),
            ..claude()
        };
        let e = with(&env, &disabled, |c| run("ask_user", &questionnaire(0), c)).unwrap_err();
        assert!(e.contains("disabled"), "{e}");

        // p2's agent may not ask into p1, which is not linked to it.
        let theirs = Caller {
            project: Some("p2".into()),
            ..claude()
        };
        let mut into_p1 = questionnaire(0);
        into_p1["project"] = json!("Halden");
        let e = with(&env, &theirs, |c| run("ask_user", &into_p1, c)).unwrap_err();
        assert!(
            e.contains("You work in Other") && e.contains("asks") && e.contains("Halden"),
            "{e}"
        );

        // An agent from outside AVA, with `outside` off, may not.
        let e = with(&env, &Caller::default(), |c| run("ask_user", &into_p1, c)).unwrap_err();
        assert!(e.contains("Only agents launched from a project"), "{e}");
        assert_eq!(env.store.read(|d| d.asks.len()), 0, "a refused ask is not stored");

        // Its own project's agent may.
        assert!(with(&env, &claude(), |c| run("ask_user", &questionnaire(0), c)).is_ok());
    }

    #[test]
    fn the_open_asks_cap_names_the_project() {
        let env = env("cap");
        for _ in 0..crate::asks::model::MAX_OPEN {
            with(&env, &claude(), |c| run("ask_user", &questionnaire(0), c)).unwrap();
        }
        let e = with(&env, &claude(), |c| run("ask_user", &questionnaire(0), c)).unwrap_err();
        assert!(e.contains("20 open asks in Halden"), "{e}");
    }

    #[test]
    fn tools_are_the_three_asks_with_checked_arguments() {
        let all = tools();
        let names: Vec<&str> = all.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["ask_user", "ask_answer", "ask_cancel"]);
        assert_eq!(all[0]["inputSchema"]["required"], json!(["kind"]));
        assert_eq!(all[1]["inputSchema"]["required"], json!(["id"]));
        assert_eq!(all[2]["inputSchema"]["required"], json!(["id"]));
        assert!(
            all[0]["description"]
                .as_str()
                .unwrap()
                .starts_with("Ask the user and wait for the answer in AVA's inbox.")
        );
        let env = env("unknown");
        let e = with(&env, &claude(), |c| run("ask_nope", &json!({}), c)).unwrap_err();
        assert!(e.contains("ask_nope"), "{e}");
    }
}
