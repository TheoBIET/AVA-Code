//! A late answer, typed into the terminal that asked: once the user settles an ask whose call already returned, AVA
//! pastes the answer into that agent's PTY when the agent is idle (its folder's newest event is `idle`, after the call
//! returned), then presses Enter. Only that terminal (its tag), never a chat, never "some agent in the folder"; once.

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use super::model::{self, Ask, AskStatus, DeliveredBy, Delivery};
use crate::events::{AgentEvent, Events};
use crate::store::Store;
use crate::terminal::Terminals;

/// The Enter after a paste follows it by this much, so the agent's prompt has taken the paste in.
const ENTER_AFTER: Duration = Duration::from_millis(150);

/// When the agent that asked went idle after its call returned: the newest event of its folder (or a folder inside it),
/// if that is `idle` and came at or after `returned_at`. Claude Code's "waiting for your input" reminder, a minute into
/// an idle, keeps it idle.
fn idle_since(ask: &Ask, events: &[AgentEvent]) -> Option<u64> {
    let returned = ask.returned_at?;
    let newest = events.iter().rev().find(|e| {
        e.cwd
            .as_deref()
            .is_some_and(|cwd| crate::inbox::inside_of(cwd, ask.folder.trim_end_matches('/')))
            && !(e.kind == "waiting" && crate::inbox::idle_reminder(e.detail.as_deref()))
    })?;
    (newest.kind == "idle" && newest.at >= returned).then_some(newest.at)
}

/// Whether the answer to `ask` is to be typed now: settled, not delivered yet, asked from a terminal whose call
/// returned, and that agent is idle since.
pub fn due(ask: &Ask, events: &[AgentEvent]) -> bool {
    matches!(ask.status, AskStatus::Answered | AskStatus::Skipped)
        && ask.delivered.is_none()
        && ask.terminal.is_some()
        && idle_since(ask, events).is_some()
}

/// Whether an answer was already typed into `ask`'s terminal since the idle at `idle`: one paste per idle, so two
/// answers never land in one prompt (Codex says nothing when its turn starts).
fn idle_used(asks: &[Ask], ask: &Ask, idle: u64) -> bool {
    asks.iter().any(|a| {
        a.terminal == ask.terminal
            && a.delivered
                .as_ref()
                .is_some_and(|d| d.by == DeliveredBy::Terminal && d.at >= idle)
    })
}

/// A bracketed paste of `text`, as xterm sends one: newlines as returns, between `ESC[200~` and `ESC[201~`.
pub fn paste_bytes(text: &str) -> Vec<u8> {
    let body = text.replace("\r\n", "\r").replace('\n', "\r");
    let mut out = b"\x1b[200~".to_vec();
    out.extend_from_slice(body.as_bytes());
    out.extend_from_slice(b"\x1b[201~");
    out
}

/// Types the answer to `id` when it is due: `find` gives the PTY of a terminal tag (of this run, still open), `write`
/// types into it. The ask is marked delivered in the store before the paste (so two callers never both type it) and
/// unmarked if the paste fails; the store's lock is never held while writing. Gives the PTY it typed into.
fn deliver(
    store: &Store,
    events: &[AgentEvent],
    id: &str,
    now: u64,
    find: impl Fn(&str) -> Option<u32>,
    write: impl Fn(u32, &[u8]) -> Result<(), String>,
) -> Option<u32> {
    let ask = store.read(|d| d.asks.iter().find(|a| a.id == id).cloned())?;
    if !due(&ask, events) {
        return None;
    }
    let pty = find(ask.terminal.as_deref()?)?;
    let text = store
        .write(|d| {
            let ask = d.asks.iter().find(|a| a.id == id).ok_or("gone")?;
            let idle = idle_since(ask, events).filter(|_| due(ask, events)).ok_or("not due")?;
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

/// Types the answer to `id` into the terminal that asked, if it is due and that terminal is still open; then Enter,
/// 150 ms later. Says whether it typed.
pub fn try_deliver(app: &AppHandle, id: &str) -> bool {
    let (Some(store), Some(events), Some(terminals)) = (
        app.try_state::<Store>(),
        app.try_state::<Events>(),
        app.try_state::<Terminals>(),
    ) else {
        return false;
    };
    let list = events.list();
    let typed = deliver(
        &store,
        &list,
        id,
        crate::projects::now(),
        |tag| terminals.by_tag(tag),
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

/// The settled, undelivered asks of the folder `cwd` is in (or under), oldest first.
fn waiting_in(store: &Store, cwd: &str) -> Vec<String> {
    store.read(|d| {
        d.asks
            .iter()
            .filter(|a| matches!(a.status, AskStatus::Answered | AskStatus::Skipped) && a.delivered.is_none())
            .filter(|a| crate::inbox::inside_of(cwd, a.folder.trim_end_matches('/')))
            .map(|a| a.id.clone())
            .collect()
    })
}

/// An agent's turn ended in `cwd`: the oldest answer due there is typed (one per idle). Says whether one was, so the
/// session's goal waits for the next idle rather than pasting into the same prompt.
pub fn on_turn_end(app: &AppHandle, cwd: &str) -> bool {
    let Some(store) = app.try_state::<Store>() else {
        return false;
    };
    let ids = waiting_in(&store, cwd);
    ids.iter().any(|id| try_deliver(app, id))
}

/// At launch no call holds an ask: the open ones count as returned, so their answers take the late path.
pub fn on_start(store: &Store) {
    returned_at_start(store, crate::projects::now());
}

fn returned_at_start(store: &Store, now: u64) {
    let held = store.read(|d| {
        d.asks
            .iter()
            .any(|a| a.status == AskStatus::Open && a.returned_at.is_none())
    });
    if held {
        let _ = store.write(|d| {
            for ask in d
                .asks
                .iter_mut()
                .filter(|a| a.status == AskStatus::Open && a.returned_at.is_none())
            {
                ask.returned_at = Some(now);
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
    use std::cell::RefCell;
    use std::path::PathBuf;

    const FOLDER: &str = "/s/p1/x";

    fn answered(id: &str, returned: Option<u64>) -> Ask {
        let mut v = json!({
            "id": id, "projectId": "p1", "folder": FOLDER, "at": 100, "title": "Refunds",
            "terminal": "abcdef01-3",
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

    fn event(id: u64, at: u64, cwd: &str, kind: &str) -> AgentEvent {
        AgentEvent {
            id,
            at,
            project_id: None,
            member_id: None,
            cwd: Some(cwd.into()),
            runtime: Some(AgentKind::Claude),
            kind: kind.into(),
            detail: None,
            task_id: None,
            to: None,
            account: None,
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

    #[test]
    fn due_needs_an_idle_after_the_call_returned() {
        let ask = answered("ask-1", Some(150));
        let mut events = vec![event(1, 100, FOLDER, "idle")];
        assert!(!due(&ask, &events), "an idle from before the call returned");
        events.push(event(2, 200, FOLDER, "idle"));
        assert!(due(&ask, &events));
        events.push(event(3, 250, FOLDER, "editing"));
        assert!(!due(&ask, &events), "it works again");
        events.push(event(4, 300, "/s/p1/y", "idle"));
        assert!(!due(&ask, &events), "another folder's idle does not count");
        events.push(event(5, 300, "/s/p1/xy", "idle"));
        assert!(
            !due(&ask, &events),
            "a folder whose name only starts the same does not count"
        );
        events.push(event(6, 300, &format!("{FOLDER}/apps/web"), "idle"));
        assert!(due(&ask, &events), "an idle inside the folder counts");
        // Claude Code's idle reminder keeps it idle; a real question does not.
        let mut reminder = event(7, 360, FOLDER, "waiting");
        reminder.detail = Some("Claude is waiting for your input".into());
        events.push(reminder);
        assert!(due(&ask, &events));
        let mut prompt = event(8, 400, FOLDER, "waiting");
        prompt.detail = Some("Claude needs your permission to use Bash".into());
        events.push(prompt);
        assert!(
            !due(&ask, &events),
            "a permission prompt would take the paste as its answer"
        );
    }

    #[test]
    fn due_needs_a_settled_undelivered_ask_with_a_terminal() {
        let events = vec![event(1, 200, FOLDER, "idle")];
        assert!(due(&answered("a", Some(150)), &events));
        let mut open = answered("a", Some(150));
        open.status = AskStatus::Open;
        open.answer = None;
        assert!(!due(&open, &events), "nothing to type yet");
        let mut cancelled = answered("a", Some(150));
        cancelled.status = AskStatus::Cancelled;
        assert!(!due(&cancelled, &events), "the agent withdrew it");
        let mut skipped = answered("a", Some(150));
        skipped.status = AskStatus::Skipped;
        skipped.answer = Some(model::Answer::Skipped { note: None });
        assert!(due(&skipped, &events), "a skip is told too");
        let mut delivered = answered("a", Some(150));
        delivered.delivered = Some(Delivery {
            by: DeliveredBy::Tool,
            at: 180,
        });
        assert!(!due(&delivered, &events), "read with ask_answer already");
        let mut chat = answered("a", Some(150));
        chat.terminal = None;
        assert!(!due(&chat, &events), "no terminal: never typed anywhere");
        assert!(!due(&answered("a", None), &events), "a call still holds it");
    }

    #[test]
    fn paste_bytes_brackets_and_turns_newlines_into_returns() {
        assert_eq!(paste_bytes("a\nb\r\nc"), b"\x1b[200~a\rb\rc\x1b[201~".to_vec());
        assert_eq!(paste_bytes(""), b"\x1b[200~\x1b[201~".to_vec());
    }

    #[test]
    fn a_due_answer_is_typed_once_into_its_own_terminal() {
        let (store, dir) = store_of("once", &[answered("ask-1", Some(150))]);
        let events = vec![event(1, 200, FOLDER, "idle")];
        let typed = RefCell::new(Vec::<(u32, Vec<u8>)>::new());
        let asked = RefCell::new(Vec::<String>::new());
        let find = |tag: &str| {
            asked.borrow_mut().push(tag.to_owned());
            Some(7)
        };
        let write = |pty: u32, bytes: &[u8]| {
            typed.borrow_mut().push((pty, bytes.to_vec()));
            Ok(())
        };
        assert_eq!(deliver(&store, &events, "ask-1", 300, find, write), Some(7));
        assert_eq!(asked.borrow().as_slice(), ["abcdef01-3"], "the asking terminal's tag");
        let ask = ask_in(&store, "ask-1");
        let expected = paste_bytes(&model::delivery_text(&ask));
        assert_eq!(typed.borrow().as_slice(), [(7, expected)]);
        assert!(String::from_utf8_lossy(&typed.borrow()[0].1).contains("\"Where does a refund go?\": Card"));
        assert_eq!(
            ask.delivered,
            Some(Delivery {
                by: DeliveredBy::Terminal,
                at: 300
            })
        );
        // Never twice.
        assert_eq!(deliver(&store, &events, "ask-1", 400, find, write), None);
        assert_eq!(typed.borrow().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_typed_when_the_terminal_is_gone_or_the_paste_fails() {
        let (store, dir) = store_of("gone", &[answered("ask-1", Some(150))]);
        let events = vec![event(1, 200, FOLDER, "idle")];
        let wrote = RefCell::new(0);
        // Closed, or of an earlier run: `by_tag` finds nothing.
        let none = deliver(
            &store,
            &events,
            "ask-1",
            300,
            |_| None,
            |_, _| {
                *wrote.borrow_mut() += 1;
                Ok(())
            },
        );
        assert_eq!(none, None);
        assert_eq!(*wrote.borrow(), 0);
        assert_eq!(ask_in(&store, "ask-1").delivered, None);
        // The PTY refuses the paste: still undelivered, so ask_answer or a later idle can deliver it.
        let failed = deliver(
            &store,
            &events,
            "ask-1",
            300,
            |_| Some(7),
            |_, _| Err("This terminal has closed.".into()),
        );
        assert_eq!(failed, None);
        assert_eq!(ask_in(&store, "ask-1").delivered, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn one_answer_per_idle_in_a_terminal() {
        let (store, dir) = store_of("one", &[answered("ask-1", Some(150)), answered("ask-2", Some(150))]);
        let events = vec![event(1, 200, FOLDER, "idle")];
        let typed = RefCell::new(0);
        let write = |_: u32, _: &[u8]| {
            *typed.borrow_mut() += 1;
            Ok(())
        };
        assert_eq!(waiting_in(&store, &format!("{FOLDER}/apps")), ["ask-1", "ask-2"]);
        assert!(waiting_in(&store, "/s/p1/y").is_empty());
        assert_eq!(deliver(&store, &events, "ask-1", 300, |_| Some(7), write), Some(7));
        // The same idle: the second waits (Codex says nothing when it starts working on the first).
        assert_eq!(deliver(&store, &events, "ask-2", 310, |_| Some(7), write), None);
        assert_eq!(*typed.borrow(), 1);
        assert_eq!(ask_in(&store, "ask-2").delivered, None);
        assert_eq!(waiting_in(&store, FOLDER), ["ask-2"]);
        // The next idle takes it.
        let later = [events.clone(), vec![event(2, 400, FOLDER, "idle")]].concat();
        assert_eq!(deliver(&store, &later, "ask-2", 410, |_| Some(7), write), Some(7));
        assert_eq!(*typed.borrow(), 2);
        std::fs::remove_dir_all(dir).unwrap();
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
        assert_eq!(ask_in(&reloaded, "ask-answered"), undelivered, "untouched");
        // Saved: a second launch keeps the first time.
        drop(reloaded);
        let again = Store::open(dir.join("ava.json")).unwrap();
        returned_at_start(&again, 9000);
        assert_eq!(ask_in(&again, "ask-open").returned_at, Some(5000));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
