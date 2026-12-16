//! A late answer, typed into the terminal that asked: once the user settles an ask whose call already returned, AVA
//! pastes the answer into that agent's PTY when the agent is idle (the newest event of that terminal is `idle`, after
//! the call returned, and nothing was typed into it since), then presses Enter. Only that terminal (its tag), never a
//! chat, never another agent of the folder; once. An ask whose terminal is unknown or gone is read with `ask_answer`.

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use super::model::{self, Ask, AskStatus, DeliveredBy, Delivery};
use crate::events::{AgentEvent, Events};
use crate::store::Store;
use crate::terminal::Terminals;

/// The Enter after a paste follows it by this much, so the agent's prompt has taken the paste in.
const ENTER_AFTER: Duration = Duration::from_millis(150);

/// When the agent that asked went idle after its call returned: the newest event its terminal posted (its hooks send
/// the terminal's tag), if that is `idle` and came at or after `returned_at`. Events without a tag, or of another
/// terminal, say nothing about it. Claude Code's "waiting for your input" reminder, a minute into an idle, keeps it idle.
fn idle_since(ask: &Ask, events: &[AgentEvent]) -> Option<u64> {
    let returned = ask.returned_at?;
    let tag = ask.terminal.as_deref()?;
    let newest = events.iter().rev().find(|e| {
        e.terminal.as_deref() == Some(tag) && !(e.kind == "waiting" && crate::inbox::idle_reminder(e.detail.as_deref()))
    })?;
    (newest.kind == "idle" && newest.at >= returned).then_some(newest.at)
}

/// Whether the answer to `ask` is to be typed now: settled, not delivered yet, asked from a terminal whose call
/// returned, that agent idle since, and nothing typed into its terminal since (`last_input`: the user, or AVA, may have
/// started a turn its hooks don't tell, as Codex's don't).
pub fn due(ask: &Ask, events: &[AgentEvent], last_input: Option<u64>) -> bool {
    matches!(ask.status, AskStatus::Answered | AskStatus::Skipped)
        && ask.delivered.is_none()
        && idle_since(ask, events).is_some_and(|idle| last_input.is_none_or(|typed| typed < idle))
}

/// Whether an answer was already typed into `ask`'s terminal since the idle at `idle`. `last_input` covers it once the
/// paste is written; this covers two callers that read the terminal before either wrote (an answer and an idle at once),
/// as it is checked in the store's write that claims the ask.
fn idle_used(asks: &[Ask], ask: &Ask, idle: u64) -> bool {
    asks.iter().any(|a| {
        a.terminal == ask.terminal
            && a.delivered
                .as_ref()
                .is_some_and(|d| d.by == DeliveredBy::Terminal && d.at >= idle)
    })
}

/// Whether `c` may go into a paste: not a control (C0 but tab, newline and return; DEL; C1), so the text can't end the
/// paste (`ESC[201~`), interrupt the agent (Ctrl+C) or send it a sequence.
fn pasteable(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r') || !(c < ' ' || ('\u{7f}'..='\u{9f}').contains(&c))
}

/// A bracketed paste of `text`, as xterm sends one: controls out, newlines as returns, between `ESC[200~` and
/// `ESC[201~`.
pub fn paste_bytes(text: &str) -> Vec<u8> {
    let clean: String = text.chars().filter(|c| pasteable(*c)).collect();
    let body = clean.replace("\r\n", "\r").replace('\n', "\r");
    let mut out = b"\x1b[200~".to_vec();
    out.extend_from_slice(body.as_bytes());
    out.extend_from_slice(b"\x1b[201~");
    out
}

/// Types the answer to `id` when it is due: `find` gives the PTY of a terminal tag (of this run, still open) and when
/// it was last typed into, `write` types into it. The ask is marked delivered in the store before the paste (so two
/// callers never both type it) and unmarked if the paste fails; the store's lock is never held while writing. Gives the
/// PTY it typed into.
fn deliver(
    store: &Store,
    events: &[AgentEvent],
    id: &str,
    now: u64,
    find: impl Fn(&str) -> Option<(u32, Option<u64>)>,
    write: impl Fn(u32, &[u8]) -> Result<(), String>,
) -> Option<u32> {
    let ask = store.read(|d| d.asks.iter().find(|a| a.id == id).cloned())?;
    if !due(&ask, events, None) {
        return None;
    }
    let (pty, last_input) = find(ask.terminal.as_deref()?)?;
    let text = store
        .write(|d| {
            let ask = d.asks.iter().find(|a| a.id == id).ok_or("gone")?;
            let idle = idle_since(ask, events)
                .filter(|_| due(ask, events, last_input))
                .ok_or("not due")?;
            if idle_used(&d.asks, ask, idle) {
                return Err("this idle was used".into());
            }
            let ask = d.asks.iter_mut().find(|a| a.id == id).ok_or("gone")?;
            ask.delivered = Some(Delivery {
                by: DeliveredBy::Terminal,
                at: now,
            });
            Ok(model::delivery_text(ask))
        })
        .ok()?;
    if write(pty, &paste_bytes(&text)).is_err() {
        let _ = store.write(|d| {
            if let Some(ask) = d.asks.iter_mut().find(|a| a.id == id)
                && ask
                    .delivered
                    .as_ref()
                    .is_some_and(|x| x.by == DeliveredBy::Terminal && x.at == now)
            {
                ask.delivered = None;
            }
            Ok(())
        });
        return None;
    }
    Some(pty)
}

/// `deliver` through the app's terminals, then Enter 150 ms later. Says whether it typed.
fn deliver_in(app: &AppHandle, store: &Store, events: &[AgentEvent], id: &str) -> bool {
    let Some(terminals) = app.try_state::<Terminals>() else {
        return false;
    };
    let typed = deliver(
        store,
        events,
        id,
        crate::projects::now(),
        |tag| terminals.by_tag(tag).map(|pty| (pty, terminals.last_input(pty))),
        |pty, bytes| terminals.write(pty, bytes),
    );
    let Some(pty) = typed else {
        return false;
    };
    let app_for_enter = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(ENTER_AFTER);
        if let Some(terminals) = app_for_enter.try_state::<Terminals>() {
            let _ = terminals.write(pty, b"\r");
        }
    });
    let _ = app.emit("inbox-changed", ());
    true
}

/// Types the answer to `id` into the terminal that asked, if it is due and that terminal is still open; then Enter,
/// 150 ms later. Says whether it typed.
pub fn try_deliver(app: &AppHandle, id: &str) -> bool {
    let (Some(store), Some(events)) = (app.try_state::<Store>(), app.try_state::<Events>()) else {
        return false;
    };
    deliver_in(app, &store, &events.list(), id)
}

/// The settled, undelivered asks made from the terminal `tag`, oldest first.
fn waiting_for(store: &Store, tag: &str) -> Vec<String> {
    store.read(|d| {
        d.asks
            .iter()
            .filter(|a| matches!(a.status, AskStatus::Answered | AskStatus::Skipped) && a.delivered.is_none())
            .filter(|a| a.terminal.as_deref() == Some(tag))
            .map(|a| a.id.clone())
            .collect()
    })
}

/// The agent in `terminal` ended its turn: the oldest answer due to it is typed (one per idle). Says whether one was, so
/// the session's goal waits for the next idle rather than pasting into the same prompt. An agent outside AVA's
/// terminals (no tag) gets nothing typed.
pub fn on_turn_end(app: &AppHandle, terminal: Option<&str>) -> bool {
    let (Some(store), Some(events), Some(tag)) = (app.try_state::<Store>(), app.try_state::<Events>(), terminal) else {
        return false;
    };
    let ids = waiting_for(&store, tag);
    if ids.is_empty() {
        return false;
    }
    let list = events.list();
    ids.iter().any(|id| deliver_in(app, &store, &list, id))
}

/// At launch no call holds an ask: the open ones count as returned, so their answers take the late path, and they
/// forget their terminal (its tag is the last run's, no terminal of this one has it), so their answers are read with
/// `ask_answer` and the inbox says so; old settled ones are pruned.
pub fn on_start(store: &Store) {
    returned_at_start(store, crate::projects::now());
}

fn returned_at_start(store: &Store, now: u64) {
    let stale_open = |a: &Ask| a.status == AskStatus::Open && (a.returned_at.is_none() || a.terminal.is_some());
    let stale = store.read(|d| {
        let mut pruned = d.asks.clone();
        model::prune(&mut pruned, now);
        d.asks.iter().any(stale_open) || pruned.len() != d.asks.len()
    });
    if stale {
        let _ = store.write(|d| {
            model::prune(&mut d.asks, now);
            for ask in d.asks.iter_mut().filter(|a| stale_open(a)) {
                ask.returned_at.get_or_insert(now);
                ask.terminal = None;
            }
            Ok(())
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::AgentKind;
    use serde_json::json;
    use std::cell::{Cell, RefCell};
    use std::path::PathBuf;

    const FOLDER: &str = "/s/p1/x";
    /// The terminal that asked, and another agent's in the same folder.
    const A: &str = "abcdef01-3";
    const B: &str = "abcdef01-4";

    fn answered(id: &str, returned: Option<u64>) -> Ask {
        let mut v = json!({
            "id": id, "projectId": "p1", "folder": FOLDER, "at": 100, "title": "Refunds",
            "terminal": A,
            "body": { "kind": "questionnaire", "questions": [{
                "id": "q1", "text": "Where does a refund go?",
                "options": [{ "label": "Card" }, { "label": "Credit" }]
            }] },
            "status": "answered", "settledAt": 160,
            "answer": { "kind": "questionnaire", "answers": [{ "question": "Where does a refund go?", "choices": ["Card"] }] }
        });
        if let Some(at) = returned {
            v["returnedAt"] = json!(at);
        }
        serde_json::from_value(v).unwrap()
    }

    /// An event of the agent in `terminal` (`None`: an agent outside AVA's terminals), in the ask's folder.
    fn event(id: u64, at: u64, terminal: Option<&str>, kind: &str) -> AgentEvent {
        AgentEvent {
            id,
            at,
            project_id: None,
            member_id: None,
            cwd: Some(FOLDER.into()),
            runtime: Some(AgentKind::Claude),
            kind: kind.into(),
            detail: None,
            task_id: None,
            to: None,
            account: None,
            terminal: terminal.map(str::to_owned),
        }
    }

    fn store_of(name: &str, asks: &[Ask]) -> (Store, PathBuf) {
        let dir = std::env::temp_dir().join(format!("ava-deliver-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ava.json");
        std::fs::write(&path, json!({ "asks": asks }).to_string()).unwrap();
        (Store::open(path).unwrap(), dir)
    }

    fn ask_in(store: &Store, id: &str) -> Ask {
        store.read(|d| d.asks.iter().find(|a| a.id == id).cloned()).unwrap()
    }

    /// A terminal as `deliver` sees it: PTY 7 for tag A, nothing for others; it keeps what is typed and, like
    /// `Terminals`, when (the `clock`).
    struct Pty {
        clock: Cell<u64>,
        last_input: Cell<Option<u64>>,
        typed: RefCell<Vec<(u32, Vec<u8>)>>,
    }

    impl Pty {
        fn new() -> Self {
            Pty {
                clock: Cell::new(0),
                last_input: Cell::new(None),
                typed: RefCell::new(vec![]),
            }
        }

        fn find(&self) -> impl Fn(&str) -> Option<(u32, Option<u64>)> + '_ {
            |tag| (tag == A).then(|| (7, self.last_input.get()))
        }

        fn write(&self) -> impl Fn(u32, &[u8]) -> Result<(), String> + '_ {
            |pty, bytes| {
                self.typed.borrow_mut().push((pty, bytes.to_vec()));
                self.last_input.set(Some(self.clock.get()));
                Ok(())
            }
        }

        /// Delivers `id` at `now`.
        fn deliver(&self, store: &Store, events: &[AgentEvent], id: &str, now: u64) -> Option<u32> {
            self.clock.set(now);
            deliver(store, events, id, now, self.find(), self.write())
        }
    }

    #[test]
    fn due_needs_an_idle_of_its_own_terminal_after_the_call_returned() {
        let ask = answered("ask-1", Some(150));
        let mut events = vec![event(1, 100, Some(A), "idle")];
        assert!(!due(&ask, &events, None), "an idle from before the call returned");
        events.push(event(2, 200, Some(A), "idle"));
        assert!(due(&ask, &events, None));
        events.push(event(3, 250, Some(A), "editing"));
        assert!(!due(&ask, &events, None), "it works again");
        // Another agent in the same folder goes idle: not the one that asked.
        events.push(event(4, 300, Some(B), "idle"));
        assert!(
            !due(&ask, &events, None),
            "an idle in terminal B never delivers A's answer"
        );
        // An agent outside AVA's terminals: its events say nothing about A.
        events.push(event(5, 300, None, "idle"));
        assert!(
            !due(&ask, &events, None),
            "an event without a tag never makes an ask due"
        );
        events.push(event(6, 300, Some(A), "idle"));
        assert!(due(&ask, &events, None));
        // B working after A's idle doesn't stop A's answer.
        events.push(event(7, 320, Some(B), "editing"));
        assert!(due(&ask, &events, None));
        // Claude Code's idle reminder keeps A idle; a permission prompt in A does not.
        let mut reminder = event(8, 360, Some(A), "waiting");
        reminder.detail = Some("Claude is waiting for your input".into());
        events.push(reminder);
        assert!(due(&ask, &events, None));
        let mut prompt = event(9, 400, Some(A), "waiting");
        prompt.detail = Some("Claude needs your permission to use Bash".into());
        events.push(prompt);
        assert!(
            !due(&ask, &events, None),
            "a permission prompt would take the paste as its answer"
        );
    }

    #[test]
    fn due_needs_nothing_typed_since_the_idle() {
        let ask = answered("ask-1", Some(150));
        let events = vec![event(1, 200, Some(A), "idle")];
        assert!(due(&ask, &events, Some(120)), "typed before the idle");
        assert!(!due(&ask, &events, Some(200)), "typed as it went idle");
        assert!(
            !due(&ask, &events, Some(260)),
            "typed since: a turn AVA didn't see may be running"
        );
    }

    #[test]
    fn due_needs_a_settled_undelivered_ask_with_a_terminal() {
        let events = vec![event(1, 200, Some(A), "idle")];
        assert!(due(&answered("a", Some(150)), &events, None));
        let mut open = answered("a", Some(150));
        open.status = AskStatus::Open;
        open.answer = None;
        assert!(!due(&open, &events, None), "nothing to type yet");
        let mut cancelled = answered("a", Some(150));
        cancelled.status = AskStatus::Cancelled;
        assert!(!due(&cancelled, &events, None), "the agent withdrew it");
        let mut skipped = answered("a", Some(150));
        skipped.status = AskStatus::Skipped;
        skipped.answer = Some(model::Answer::Skipped { note: None });
        assert!(due(&skipped, &events, None), "a skip is told too");
        let mut delivered = answered("a", Some(150));
        delivered.delivered = Some(Delivery {
            by: DeliveredBy::Tool,
            at: 180,
        });
        assert!(!due(&delivered, &events, None), "read with ask_answer already");
        let mut chat = answered("a", Some(150));
        chat.terminal = None;
        assert!(!due(&chat, &events, None), "no terminal: never typed anywhere");
        let untagged = vec![event(1, 200, None, "idle")];
        assert!(!due(&chat, &untagged, None));
        assert!(!due(&answered("a", None), &events, None), "a call still holds it");
    }

    #[test]
    fn paste_bytes_brackets_and_turns_newlines_into_returns() {
        assert_eq!(paste_bytes("a\nb\r\nc"), b"\x1b[200~a\rb\rc\x1b[201~".to_vec());
        assert_eq!(paste_bytes(""), b"\x1b[200~\x1b[201~".to_vec());
        assert_eq!(paste_bytes("a\tb"), b"\x1b[200~a\tb\x1b[201~".to_vec(), "a tab stays");
    }

    #[test]
    fn paste_bytes_drops_controls_so_a_paste_never_ends_early() {
        // ESC can't close the paste and Ctrl+C can't interrupt the agent.
        assert_eq!(paste_bytes("a\x1b[201~b\x03"), b"\x1b[200~a[201~b\x1b[201~".to_vec());
        // DEL, the other C0 controls and C1 (U+0080 to U+009F, CSI as one character) go too; the rest of Unicode stays.
        assert_eq!(
            paste_bytes("x\u{7f}\u{0}\u{8}\u{9b}201~\u{85}\u{80}\u{9f}é\u{a0}y"),
            "\x1b[200~x201~é\u{a0}y\x1b[201~".as_bytes().to_vec()
        );
    }

    #[test]
    fn a_due_answer_is_typed_once_into_its_own_terminal() {
        let (store, dir) = store_of("once", &[answered("ask-1", Some(150))]);
        let events = vec![event(1, 200, Some(A), "idle")];
        let pty = Pty::new();
        assert_eq!(pty.deliver(&store, &events, "ask-1", 300), Some(7));
        let ask = ask_in(&store, "ask-1");
        let expected = paste_bytes(&model::delivery_text(&ask));
        assert_eq!(pty.typed.borrow().as_slice(), [(7, expected)]);
        assert!(String::from_utf8_lossy(&pty.typed.borrow()[0].1).contains("\"Where does a refund go?\": Card"));
        assert_eq!(
            ask.delivered,
            Some(Delivery {
                by: DeliveredBy::Terminal,
                at: 300
            })
        );
        // Never twice.
        assert_eq!(pty.deliver(&store, &events, "ask-1", 400), None);
        assert_eq!(pty.typed.borrow().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_idle_in_another_terminal_types_nothing() {
        let (store, dir) = store_of("other", &[answered("ask-1", Some(150))]);
        let pty = Pty::new();
        // B went idle in the same folder, A is mid-turn or at a permission prompt.
        let mut prompt = event(1, 180, Some(A), "waiting");
        prompt.detail = Some("Claude needs your permission to use Bash".into());
        let events = vec![
            event(0, 170, Some(A), "editing"),
            prompt,
            event(2, 200, Some(B), "idle"),
        ];
        assert_eq!(pty.deliver(&store, &events, "ask-1", 300), None);
        assert!(pty.typed.borrow().is_empty());
        assert_eq!(ask_in(&store, "ask-1").delivered, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_typed_when_the_user_or_ava_typed_since_the_idle() {
        let (store, dir) = store_of("typed", &[answered("ask-1", Some(150))]);
        let events = vec![event(1, 200, Some(A), "idle")];
        let pty = Pty::new();
        // The user typed a prompt into Codex after its idle (Codex says nothing when a turn starts).
        pty.last_input.set(Some(250));
        assert_eq!(pty.deliver(&store, &events, "ask-1", 300), None);
        assert!(pty.typed.borrow().is_empty());
        // The next idle: typed.
        let later = [events.clone(), vec![event(2, 400, Some(A), "idle")]].concat();
        assert_eq!(pty.deliver(&store, &later, "ask-1", 450), Some(7));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_typed_when_the_terminal_is_gone_or_the_paste_fails() {
        let (store, dir) = store_of("gone", &[answered("ask-1", Some(150))]);
        let events = vec![event(1, 200, Some(A), "idle")];
        let wrote = Cell::new(0);
        // Closed, or of an earlier run: `by_tag` finds nothing.
        let none = deliver(
            &store,
            &events,
            "ask-1",
            300,
            |_| None,
            |_, _| {
                wrote.set(wrote.get() + 1);
                Ok(())
            },
        );
        assert_eq!(none, None);
        assert_eq!(wrote.get(), 0);
        assert_eq!(ask_in(&store, "ask-1").delivered, None);
        // The PTY refuses the paste: still undelivered, so ask_answer or a later idle can deliver it.
        let failed = deliver(
            &store,
            &events,
            "ask-1",
            300,
            |_| Some((7, None)),
            |_, _| Err("This terminal has closed.".into()),
        );
        assert_eq!(failed, None);
        assert_eq!(ask_in(&store, "ask-1").delivered, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_answer_per_idle_in_a_terminal() {
        let mut other = answered("ask-b", Some(150));
        other.terminal = Some(B.into());
        let (store, dir) = store_of(
            "one",
            &[answered("ask-1", Some(150)), answered("ask-2", Some(150)), other],
        );
        let events = vec![event(1, 200, Some(A), "idle")];
        let pty = Pty::new();
        assert_eq!(waiting_for(&store, A), ["ask-1", "ask-2"]);
        assert_eq!(waiting_for(&store, B), ["ask-b"]);
        assert!(waiting_for(&store, "abcdef01-9").is_empty());
        assert_eq!(pty.deliver(&store, &events, "ask-1", 300), Some(7));
        // The same idle: AVA's own paste is input since it, so the second waits.
        assert_eq!(pty.deliver(&store, &events, "ask-2", 310), None);
        assert_eq!(pty.typed.borrow().len(), 1);
        assert_eq!(ask_in(&store, "ask-2").delivered, None);
        assert_eq!(waiting_for(&store, A), ["ask-2"]);
        // The next idle takes it.
        let later = [events.clone(), vec![event(2, 400, Some(A), "idle")]].concat();
        assert_eq!(pty.deliver(&store, &later, "ask-2", 410), Some(7));
        assert_eq!(pty.typed.borrow().len(), 2);
        // Two callers that read the terminal before either typed (an answer and an idle at once): one types.
        let (store, dir2) = store_of("race", &[answered("ask-1", Some(150)), answered("ask-2", Some(150))]);
        let before = Pty::new();
        let first = deliver(&store, &events, "ask-1", 300, before.find(), |_, _| Ok(()));
        let second = deliver(&store, &events, "ask-2", 300, before.find(), |_, _| Ok(()));
        assert_eq!((first, second), (Some(7), None));
        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(dir2).unwrap();
    }

    #[test]
    fn open_asks_survive_a_restart_as_returned() {
        let mut open = answered("ask-open", None);
        open.status = AskStatus::Open;
        open.answer = None;
        open.settled_at = None;
        let undelivered = answered("ask-answered", None);
        let (store, dir) = store_of("restart", &[open, undelivered.clone()]);
        let path = dir.join("ava.json");
        drop(store);
        let reloaded = Store::open(path).unwrap();
        returned_at_start(&reloaded, 5000);
        assert_eq!(reloaded.read(|d| d.asks.len()), 2);
        let open = ask_in(&reloaded, "ask-open");
        assert_eq!(open.status, AskStatus::Open);
        assert_eq!(open.returned_at, Some(5000));
        assert_eq!(
            open.terminal, None,
            "the last run's terminal is no terminal of this one"
        );
        assert_eq!(model::pending_json(&open)["delivery"], "ask_answer");
        assert_eq!(ask_in(&reloaded, "ask-answered"), undelivered, "untouched");
        // Saved: a second launch keeps the first time.
        drop(reloaded);
        let again = Store::open(dir.join("ava.json")).unwrap();
        returned_at_start(&again, 9000);
        assert_eq!(ask_in(&again, "ask-open").returned_at, Some(5000));
        // An open ask its call had already let go of keeps that time, and forgets its terminal too.
        let mut returned = answered("ask-returned", Some(150));
        returned.status = AskStatus::Open;
        returned.answer = None;
        returned.settled_at = None;
        let (store, dir2) = store_of("restart-returned", &[returned]);
        returned_at_start(&store, 9000);
        let ask = ask_in(&store, "ask-returned");
        assert_eq!((ask.returned_at, ask.terminal), (Some(150), None));
        std::fs::remove_dir_all(dir2).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_launch_prunes_old_settled_asks() {
        let mut old = answered("ask-old", Some(150));
        old.settled_at = Some(1000);
        let mut recent = answered("ask-recent", Some(150));
        let now = 1000 + model::KEEP_SETTLED_MS + 1;
        recent.settled_at = Some(now - 10);
        let mut open = answered("ask-open", None);
        open.status = AskStatus::Open;
        open.answer = None;
        open.settled_at = None;
        let (store, dir) = store_of("prune", &[old, recent, open]);
        returned_at_start(&store, now);
        let ids: Vec<String> = store.read(|d| d.asks.iter().map(|a| a.id.clone()).collect());
        assert_eq!(ids, ["ask-recent", "ask-open"]);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
