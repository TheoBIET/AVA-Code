//! Asks: typed questions an agent puts to the user, from the model to the inbox.

use std::path::Path;

use tauri::{AppHandle, Emitter, State};

use crate::design::canvas::Canvas;
use crate::design::open::Canvases;
use crate::events::Events;
use crate::inbox::Inbox;
use crate::store::Store;
use model::{AskStatus, Reply};
use wait::AskWaits;

pub mod deliver;
pub mod mcp;
pub mod model;
pub mod wait;

type Result<T> = std::result::Result<T, String>;

/// Where an agent AVA launches runs: what it is told about asking depends on how an answer reaches it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seat {
    /// An agent terminal: a late answer is typed into it.
    Terminal,
    /// A chat: nothing is typed into it, the agent reads a late answer with `ask_answer`.
    Chat,
    /// A headless run: no one watches it, and it ends with its turn.
    Run,
}

/// What an agent in a terminal is told, with the placement rule (`sessions::agent_rules`).
pub const ASK_RULE: &str = "When you would ask the user to choose (brainstorming, grilling, a plan's open questions, which \
                            variant to build), call ask_user on the ava-boards MCP server instead of asking in chat or \
                            with your own question tool: the user answers from AVA's inbox, wherever they are. Give 2–4 \
                            options per question; they can always write their own. If it answers status pending, end \
                            your turn: AVA types the answer into this terminal when it comes.";

/// What an agent in a chat is told: nothing is typed into a chat.
pub const ASK_RULE_CHAT: &str = "When you would ask the user to choose (brainstorming, grilling, a plan's open questions, \
                                 which variant to build), use ask_user on the ava-boards MCP server for multiple-choice \
                                 questions, not your own question tool: the user answers from AVA's inbox. Give 2–4 \
                                 options per question; they can always write their own. A pending answer is read with \
                                 ask_answer and the ask's id.";

/// What a headless run is told: no one is at hand, and the run ends with its turn.
pub const ASK_RULE_RUN: &str = "You run without the user at hand. Ask only when you cannot go on without the user's \
                                choice: call ask_user on the ava-boards MCP server, with 2–4 options per question. If \
                                the answer is pending, end with a summary that names the ask id; AVA shows the answer \
                                in the inbox.";

/// The ask rule for an agent in `seat`.
pub fn ask_rule(seat: Seat) -> &'static str {
    match seat {
        Seat::Terminal => ASK_RULE,
        Seat::Chat => ASK_RULE_CHAT,
        Seat::Run => ASK_RULE_RUN,
    }
}

/// The open ask `id`'s folder and whether it is a review (its canvas is read before the store is written).
fn review_folder(store: &Store, id: &str) -> Result<Option<String>> {
    store.read(|d| {
        let ask = d.asks.iter().find(|a| a.id == id).ok_or_else(|| gone(id))?;
        Ok(matches!(ask.body, model::AskBody::Review { .. }).then(|| ask.folder.clone()))
    })
}

fn gone(id: &str) -> String {
    format!("The ask {id} is gone: the agent may have withdrawn it.")
}

/// Settles the ask `id` with the user's reply, in one write. Says whether no call holds it anymore (its answer is then
/// typed into its terminal, or read with `ask_answer`).
pub(crate) fn reply_in(
    store: &Store,
    id: &str,
    reply: Reply,
    canvas: &dyn Fn(&Path) -> Result<Canvas>,
    now: u64,
) -> Result<bool> {
    let read = review_folder(store, id)?.map(|folder| canvas(Path::new(&folder)));
    store.write(|d| {
        let ask = d.asks.iter_mut().find(|a| a.id == id).ok_or_else(|| gone(id))?;
        let folder = ask.folder.clone();
        let canvas = match &read {
            Some(Ok(canvas)) => Some(canvas),
            // Unread, an open review can't be settled; a settled one says so below.
            Some(Err(e)) if ask.status == AskStatus::Open => return Err(e.clone()),
            _ => None,
        };
        model::settle(ask, reply, canvas, Path::new(&folder), now)?;
        Ok(ask.returned_at.is_some())
    })
}

/// Skips the ask `id`, with an optional note, in one write. Says whether no call holds it anymore.
pub(crate) fn skip_in(store: &Store, id: &str, note: Option<String>, now: u64) -> Result<bool> {
    store.write(|d| {
        let ask = d.asks.iter_mut().find(|a| a.id == id).ok_or_else(|| gone(id))?;
        model::skip(ask, note, now)?;
        Ok(ask.returned_at.is_some())
    })
}

/// After a settle: the waiting call wakes, every view reads the inbox again, a late answer goes to its terminal.
fn settled(app: &AppHandle, store: &Store, events: &Events, waits: &AskWaits, id: &str, returned: bool) -> Inbox {
    waits.notify();
    let _ = app.emit("inbox-changed", ());
    if returned {
        deliver::try_deliver(app, id);
    }
    crate::inbox::read(store, events)
}

/// The user answers an open ask from the inbox (a questionnaire) or the review bar (a review).
#[tauri::command]
pub fn asks_reply(
    app: AppHandle,
    store: State<'_, Store>,
    events: State<'_, Events>,
    canvases: State<'_, Canvases>,
    waits: State<'_, AskWaits>,
    id: String,
    reply: Reply,
) -> Result<Inbox> {
    let canvas = |root: &Path| canvases.open(root).map(|state| state.canvas);
    let returned = reply_in(&store, &id, reply, &canvas, crate::projects::now())?;
    Ok(settled(&app, &store, &events, &waits, &id, returned))
}

/// The user declines an open ask: the agent decides itself, with the note if any.
#[tauri::command]
pub fn asks_skip(
    app: AppHandle,
    store: State<'_, Store>,
    events: State<'_, Events>,
    waits: State<'_, AskWaits>,
    id: String,
    note: Option<String>,
) -> Result<Inbox> {
    let returned = skip_in(&store, &id, note, crate::projects::now())?;
    Ok(settled(&app, &store, &events, &waits, &id, returned))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asks::model::{Answer, Ask, QuestionAnswer};

    fn store_with(name: &str, asks: serde_json::Value) -> (Store, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("ava-asks-cmd-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("ava.json");
        std::fs::write(&path, serde_json::json!({ "asks": asks }).to_string()).unwrap();
        (Store::open(path).unwrap(), dir)
    }

    fn open_ask(id: &str, returned: Option<u64>) -> serde_json::Value {
        let mut v = serde_json::json!({
            "id": id, "projectId": "p1", "folder": "/s/p1/x", "at": 100, "title": "Refunds",
            "terminal": "abcdef01-3",
            "body": { "kind": "questionnaire", "questions": [{
                "id": "q1", "text": "Where does a refund go?",
                "options": [{ "label": "Card" }, { "label": "Credit" }]
            }] },
            "status": "open"
        });
        if let Some(at) = returned {
            v["returnedAt"] = serde_json::json!(at);
        }
        v
    }

    fn ask(store: &Store, id: &str) -> Ask {
        store.read(|d| d.asks.iter().find(|a| a.id == id).cloned()).unwrap()
    }

    fn no_canvas(_: &Path) -> Result<Canvas> {
        Err("no canvas here".into())
    }

    #[test]
    fn each_seat_gets_its_own_ask_rule() {
        assert_eq!(ask_rule(Seat::Terminal), ASK_RULE);
        assert!(ASK_RULE.contains("AVA types the answer into this terminal"));
        let chat = ask_rule(Seat::Chat);
        assert!(chat.contains("ask_user") && chat.contains("multiple-choice"), "{chat}");
        assert!(chat.contains("A pending answer is read with ask_answer"), "{chat}");
        assert!(!chat.contains("terminal"), "nothing is typed into a chat: {chat}");
        let run = ask_rule(Seat::Run);
        assert!(
            run.contains("Ask only when you cannot go on without the user's choice"),
            "{run}"
        );
        assert!(run.contains("end with a summary that names the ask id"), "{run}");
        assert!(run.contains("AVA shows the answer in the inbox"), "{run}");
        assert!(!run.contains("terminal"), "{run}");
        // Three different texts.
        assert_ne!(chat, ASK_RULE);
        assert_ne!(run, ASK_RULE);
        assert_ne!(run, chat);
    }

    #[test]
    fn a_reply_settles_the_ask_and_says_whether_a_call_still_holds_it() {
        let (store, dir) = store_with(
            "reply",
            serde_json::json!([open_ask("ask-1", None), open_ask("ask-2", Some(150))]),
        );
        let reply = |label: &str| Reply::Questionnaire {
            answers: vec![QuestionAnswer {
                question: "q1".into(),
                choices: vec![label.into()],
                other: None,
            }],
            note: None,
        };
        // A call holds ask-1: no late delivery.
        assert_eq!(reply_in(&store, "ask-1", reply("Card"), &no_canvas, 500), Ok(false));
        let a = ask(&store, "ask-1");
        assert_eq!(a.status, AskStatus::Answered);
        assert_eq!(a.settled_at, Some(500));
        assert!(matches!(a.answer, Some(Answer::Questionnaire { ref answers, .. }) if answers[0].choices == ["Card"]));
        // ask-2's call returned: the late path takes over.
        assert_eq!(reply_in(&store, "ask-2", reply("Credit"), &no_canvas, 600), Ok(true));
        // Answered twice: refused, the first answer stays.
        assert_eq!(
            reply_in(&store, "ask-1", reply("Credit"), &no_canvas, 700),
            Err("This ask was already answered.".into())
        );
        assert!(
            matches!(ask(&store, "ask-1").answer, Some(Answer::Questionnaire { ref answers, .. }) if answers[0].choices == ["Card"])
        );
        assert_eq!(
            reply_in(&store, "ask-9", reply("Card"), &no_canvas, 700),
            Err("The ask ask-9 is gone: the agent may have withdrawn it.".into())
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_skip_settles_the_ask_with_its_note() {
        let (store, dir) = store_with("skip", serde_json::json!([open_ask("ask-1", Some(150))]));
        assert_eq!(skip_in(&store, "ask-1", Some("Your call".into()), 500), Ok(true));
        let a = ask(&store, "ask-1");
        assert_eq!(a.status, AskStatus::Skipped);
        assert_eq!(
            a.answer,
            Some(Answer::Skipped {
                note: Some("Your call".into())
            })
        );
        assert_eq!(
            skip_in(&store, "ask-1", None, 600),
            Err("This ask was already skipped.".into())
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_review_reply_reads_the_asks_canvas() {
        let mut review = open_ask("ask-r", Some(150));
        review["body"] = serde_json::json!({ "kind": "review", "page": "pg", "sections": ["sec-a"] });
        let (store, dir) = store_with("review", serde_json::json!([review]));
        let reply = Reply::Review {
            comments: vec![],
            note: None,
        };
        // The canvas can't be read: refused, still open.
        assert_eq!(
            reply_in(&store, "ask-r", reply.clone(), &no_canvas, 500),
            Err("no canvas here".into())
        );
        assert_eq!(ask(&store, "ask-r").status, AskStatus::Open);
        let read_at = std::cell::RefCell::new(None);
        let canvas = |root: &Path| -> Result<Canvas> {
            *read_at.borrow_mut() = Some(root.to_path_buf());
            serde_json::from_value(serde_json::json!({
                "pages": [{ "id": "pg", "name": "Checkout",
                    "sections": [{ "id": "sec-a", "name": "Checkout" }],
                    "frames": [{ "id": "f-b", "name": "B · Steps", "url": "/b", "section": "sec-a" }] }],
                "picks": { "sec-a": "f-b" }
            }))
            .map_err(|e| e.to_string())
        };
        assert_eq!(reply_in(&store, "ask-r", reply, &canvas, 500), Ok(true));
        assert_eq!(
            read_at.borrow().as_deref(),
            Some(Path::new("/s/p1/x")),
            "the asking folder's canvas"
        );
        match ask(&store, "ask-r").answer {
            Some(Answer::Review { picks, .. }) => {
                assert_eq!(picks[0].frame.as_ref().map(|f| f.name.as_str()), Some("B · Steps"));
            }
            other => panic!("a review answer, not {other:?}"),
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
