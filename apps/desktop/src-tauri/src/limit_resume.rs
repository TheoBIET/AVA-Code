//! "Resume when it resets": an agent stopped by a usage limit goes on by itself once the limit lifts. Every stop AVA
//! can pick up again is kept in `ava.json` (`limit_stops`): the terminal, the chat or the headless run it happened in,
//! its conversation, and when the limit resets (limit_reset.rs). The user's choice (or `limits.resumeAutomatically`,
//! off by default) makes it wait; one thread compares the wall clock with it every few seconds, so it survives the Mac
//! sleeping and AVA restarting, and a little after the reset sends one short prompt: typed into the same terminal, said
//! in the same chat, or, when neither is there any more, in the conversation opened again by the page
//! (`limit_take_reopens`). A headless run starts again in its folder.
//!
//! It never sends twice (a stop is claimed in the store before anything is sent), nor when the user typed or the agent
//! went on since (`moved_on`), and it waits again when the limit is still there: the quota counter says so, or the agent
//! does, in which case the same choice holds for the new reset, a few times at most.

use std::path::PathBuf;
use std::time::Duration;

use jiff::tz::TimeZone;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::chat::Chats;
use crate::events::{AgentEvent, Events};
use crate::limits::Hit;
use crate::projects::now;
use crate::runs::RunSpec;
use crate::store::{Data, Store};
use crate::terminal::Terminals;

type Result<T> = std::result::Result<T, String>;

/// The stops changed: whatever shows them reads them again.
const EVENT: &str = "limit-stops-changed";
/// A conversation is due whose terminal or chat is gone: the page takes it (`limit_take_reopens`) and opens it.
const REOPEN_EVENT: &str = "limit-reopen";
/// settings.json: every stop waits for its reset without being asked.
const AUTOMATIC_SETTING: &str = "limits.resumeAutomatically";

const MINUTE: u64 = 60_000;
const HOUR: u64 = 60 * MINUTE;
/// Sent this long after the reset: the agents' clocks and the providers' are not AVA's, and Claude Code's own
/// "continue automatically", when the user picked it there, goes first.
const MARGIN: u64 = 2 * MINUTE;
/// A limit said again this soon after the prompt, or before the reset waited for, is the same one: the choice holds.
const SAME_LIMIT: u64 = 10 * MINUTE;
/// The pause before another try when the limit is still there and gives no later time.
const AGAIN_AFTER: u64 = 5 * MINUTE;
/// Prompts sent for one limit, at most.
const MAX_TRIES: u32 = 3;
/// The same words this soon after their reset are an old line drawn again (a scroll, a resize), not a new limit: the
/// next one at that time of day is a day away.
const REDRAWN: u64 = 12 * HOUR;
/// A reset missed by this long (the Mac was off) no longer resumes by itself; a stop this old is forgotten.
const STALE: u64 = 24 * HOUR;
/// How often the clock is read while something waits.
const TICK: Duration = Duration::from_secs(10);
const IDLE: Duration = Duration::from_secs(10 * 60);

/// What the agent is told: one line, as a terminal sends it with Enter.
const PROMPT: &str = "The usage limit that stopped you has reset. Go on with what you were doing, from where it stopped; if it was already finished, just say so.";

/// Where an agent was stopped.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Seat {
    /// A terminal of AVA's, by its tag (`AVA_TERMINAL_ID`): of one launch of AVA only.
    Terminal {
        tag: String,
        /// The agent's conversation, when AVA launched it with one.
        conversation: Option<String>,
        /// When it was opened (ISO), to find a Codex conversation by.
        started: String,
        member: Option<String>,
    },
    Chat {
        chat: String,
        conversation: Option<String>,
    },
    /// A headless run: it has no conversation to go on with, so it starts again in the same folder.
    Run {
        spec: Box<RunSpec>,
        title: String,
        automation: Option<String>,
        task: Option<String>,
        branch: Option<String>,
    },
}

impl Seat {
    fn conversation(&self) -> Option<&str> {
        match self {
            Self::Terminal { conversation, .. } | Self::Chat { conversation, .. } => conversation.as_deref(),
            Self::Run { .. } => None,
        }
    }

    /// Whether both are the same agent at work: the same terminal, chat or conversation, or the same headless work.
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Terminal { tag: a, .. }, Self::Terminal { tag: b, .. }) if a == b => true,
            (Self::Chat { chat: a, .. }, Self::Chat { chat: b, .. }) if a == b => true,
            (
                Self::Run {
                    title: a,
                    automation: x,
                    ..
                },
                Self::Run {
                    title: b,
                    automation: y,
                    ..
                },
            ) => a == b && x == y,
            _ => self.conversation().is_some() && self.conversation() == other.conversation(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StopState {
    /// Stopped: AVA can resume it, nobody asked it to.
    #[default]
    Offered,
    /// It resumes when the limit resets.
    Waiting,
    /// The prompt went out.
    Sent,
}

/// An agent stopped by a usage limit.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitStop {
    pub id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    pub folder: String,
    pub agent: AgentKind,
    #[serde(default)]
    pub account: Option<String>,
    /// As the agent said it.
    pub message: String,
    pub at: u64,
    #[serde(default)]
    pub resets_at: Option<u64>,
    pub seat: Seat,
    #[serde(default)]
    pub state: StopState,
    /// When it took that state: what happened to the agent since is what counts.
    #[serde(default)]
    pub since: u64,
    /// Until when the same limit said again goes on waiting, as the user chose.
    #[serde(default)]
    pub wanted_until: Option<u64>,
    /// Not before this, whatever the reset says: the last try found the limit still there.
    #[serde(default)]
    pub not_before: Option<u64>,
    #[serde(default)]
    pub tries: u32,
}

impl LimitStop {
    fn set(&mut self, state: StopState, at: u64) {
        self.state = state;
        self.since = at;
    }

    /// Waits for the reset, when it is known.
    fn arm(&mut self, at: u64) {
        if let Some(resets) = self.resets_at {
            self.set(StopState::Waiting, at);
            self.wanted_until = Some(resets.max(at) + SAME_LIMIT);
        }
    }

    /// When the prompt goes out.
    fn due(&self) -> Option<u64> {
        Some((self.resets_at? + MARGIN).max(self.not_before.unwrap_or(0)))
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Decisions: pure, with the clock given.

/// Keeps a new stop among `stops`, in place of the same agent's last one, whose choice holds when it is the same limit.
/// False when it is an old message drawn again: nothing happened.
fn note(stops: &mut Vec<LimitStop>, mut new: LimitStop, automatic: bool, now: u64) -> bool {
    stops.retain(|s| s.state == StopState::Waiting || now < s.since.max(s.at) + STALE);
    let mut wanted = automatic;
    if let Some(i) = stops
        .iter()
        .position(|s| s.folder == new.folder && s.seat.same(&new.seat))
    {
        let last = &stops[i];
        let same_words = last.message == new.message;
        let again = last.wanted_until.is_some_and(|until| now <= until);
        if same_words && !again && last.resets_at.is_some_and(|at| at <= now && now < at + REDRAWN) {
            return false;
        }
        if last.state == StopState::Waiting && same_words {
            // Already waiting for it, and nothing was sent since. Said again in a chat, it answers what the user tried
            // meanwhile; in a terminal it may only be drawn again.
            if matches!(new.seat, Seat::Chat { .. }) {
                stops[i].since = now;
            }
            return true;
        }
        if again {
            wanted = last.tries < MAX_TRIES;
            new.tries = last.tries;
            if same_words {
                new.resets_at = last.resets_at;
            }
            if last.tries > 0 {
                new.not_before = Some(now + AGAIN_AFTER);
            }
            if new.resets_at > last.resets_at.map(|at| at + SAME_LIMIT) {
                // A later reset is another limit (the weekly one behind the 5-hour one): its tries are its own.
                new.tries = 0;
                wanted = true;
            }
        }
        stops.remove(i);
    }
    if wanted {
        new.arm(now);
        // Once the time is known (`fill`), it still waits.
        new.wanted_until.get_or_insert(now + SAME_LIMIT);
    }
    stops.push(new);
    true
}

/// What the world says of a stopped agent.
struct Seen<'a> {
    /// Its terminal or chat is still open, and when something was last typed or said in it.
    open: Option<Option<u64>>,
    events: &'a [AgentEvent],
    /// For a headless run: a later one took its place.
    replaced: bool,
}

/// Whether the agent went on, or the user took it over, since the stop took its state.
fn moved_on(stop: &LimitStop, seen: &Seen) -> bool {
    let since = stop.since;
    let after = |e: &&AgentEvent| e.at > since && e.cwd.as_deref() == Some(stop.folder.as_str());
    let Some(last_input) = seen.open else {
        // Its terminal or chat is gone: an agent started or prompted in its folder since may be this conversation.
        return match stop.seat {
            Seat::Run { .. } => seen.replaced,
            _ => seen
                .events
                .iter()
                .filter(after)
                .any(|e| matches!(e.kind.as_str(), "prompt" | "started")),
        };
    };
    let typed = last_input.is_some_and(|at| at > since);
    // What its own hooks told: anything but its turn ending and its reminder that it waits.
    let worked = match &stop.seat {
        Seat::Terminal { tag, .. } => seen.events.iter().filter(after).any(|e| {
            e.terminal.as_deref() == Some(tag) && !matches!(e.kind.as_str(), "idle" | "waiting" | "ended" | "limited")
        }),
        _ => false,
    };
    typed || worked
}

#[derive(Debug, PartialEq)]
enum Step {
    Wait,
    /// No longer AVA's to resume: back to being offered.
    Release,
    Send,
}

/// What to do with a waiting stop at `now`.
fn step(stop: &LimitStop, seen: &Seen, now: u64) -> Step {
    let Some(due) = stop.due().filter(|_| stop.state == StopState::Waiting) else {
        return Step::Wait;
    };
    if moved_on(stop, seen) || now > due + STALE {
        Step::Release
    } else if now >= due {
        Step::Send
    } else {
        Step::Wait
    }
}

/// Makes the stopped agents of `folder` wait for their reset: the last one stopped, and any other there no prompt
/// followed. Says whether one waits.
fn arm(stops: &mut [LimitStop], folder: &str, events: &[AgentEvent], now: u64) -> bool {
    let here = |s: &LimitStop| s.folder == folder && s.state != StopState::Sent;
    let newest = stops.iter().filter(|s| here(s)).map(|s| s.at).max();
    let prompted = |at: u64| {
        events
            .iter()
            .any(|e| e.at > at && e.cwd.as_deref() == Some(folder) && matches!(e.kind.as_str(), "prompt" | "started"))
    };
    for stop in stops.iter_mut().filter(|s| here(s)) {
        if Some(stop.at) == newest || !prompted(stop.at) {
            stop.tries = 0;
            stop.arm(now);
        }
    }
    stops
        .iter()
        .any(|s| s.folder == folder && s.state == StopState::Waiting)
}

/// Takes a waiting stop to send its prompt, once: false when it is no longer the one that was looked at.
fn claim(stops: &mut [LimitStop], seen: &LimitStop, now: u64) -> bool {
    let Some(stop) = stops
        .iter_mut()
        .find(|s| s.id == seen.id && s.state == StopState::Waiting && s.since == seen.since)
    else {
        return false;
    };
    stop.set(StopState::Sent, now);
    stop.tries += 1;
    stop.wanted_until = Some(now + SAME_LIMIT);
    true
}

// ---------------------------------------------------------------------------------------------------------------
// The app

fn changed(app: &AppHandle) {
    let _ = app.emit(EVENT, ());
}

fn automatic(app: &AppHandle) -> bool {
    app.try_state::<crate::user_settings::SettingsPath>()
        .and_then(|path| crate::user_settings::value(&path.0, AUTOMATIC_SETTING))
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

/// Changes the stop `id` in the store, when it is still there.
fn change(store: &Store, id: &str, f: impl FnOnce(&mut LimitStop)) {
    let _ = store.write(|d| {
        d.limit_stops.iter_mut().find(|s| s.id == id).map(f);
        Ok(())
    });
}

/// An agent was stopped by a limit: kept, waiting when that was chosen. False when it is an old message drawn again.
/// `wait` is a headless run's own choice.
pub(crate) fn stopped(app: &AppHandle, hit: &Hit, seat: Seat, wait: bool) -> bool {
    let store = app.state::<Store>();
    let at = now();
    let stop = LimitStop {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: hit.project_id.clone(),
        folder: hit.cwd.clone(),
        agent: hit.runtime,
        account: hit.account.clone(),
        message: hit.message.clone(),
        at,
        resets_at: crate::limit_reset::resets_at(&hit.message, at, &TimeZone::system()),
        seat,
        state: StopState::Offered,
        since: at,
        wanted_until: None,
        not_before: None,
        tries: 0,
    };
    let id = stop.id.clone();
    let known = stop.resets_at.is_some();
    let automatic = wait || automatic(app);
    let kept = store
        .write(|d| Ok(note(&mut d.limit_stops, stop, automatic, at)))
        .unwrap_or(true);
    changed(app);
    if kept && !known {
        // Reading the account's logs takes a while: off the thread that reads the agent's output.
        let app = app.clone();
        std::thread::spawn(move || fill(&app, &id));
    }
    kept
}

/// Finds when the stop `id` resets in the account's quota, and makes it wait if that was chosen.
fn fill(app: &AppHandle, id: &str) {
    let store = app.state::<Store>();
    let Some(stop) = store.read(|d| d.limit_stops.iter().find(|s| s.id == id).cloned()) else {
        return;
    };
    let at = now();
    let Some(resets) =
        windows(app, &stop).and_then(|windows| crate::limit_reset::from_quota(&windows, &stop.message, at))
    else {
        return;
    };
    change(&store, id, |s| {
        s.resets_at = Some(resets);
        if s.state == StopState::Offered && s.wanted_until.is_some_and(|until| at <= until) {
            s.arm(at);
        }
    });
    changed(app);
}

fn windows(app: &AppHandle, stop: &LimitStop) -> Option<Vec<crate::quota::QuotaWindow>> {
    let usage = app.try_state::<crate::usage::UsageState>()?;
    crate::agents::account_quota(&app.state::<Store>(), &usage, stop.account.as_deref()?).map(|q| q.windows)
}

/// The waiting stops whose prompt is due, the others settled on the way: released when the agent moved on, put off when
/// the account's quota still says it is full.
fn due(app: &AppHandle) -> Vec<LimitStop> {
    let store = app.state::<Store>();
    let waiting: Vec<LimitStop> = store.read(|d| {
        d.limit_stops
            .iter()
            .filter(|s| s.state == StopState::Waiting)
            .cloned()
            .collect()
    });
    if waiting.is_empty() {
        return Vec::new();
    }
    let events = app.try_state::<Events>().map(|e| e.list()).unwrap_or_default();
    let at = now();
    let mut out = Vec::new();
    for stop in waiting {
        let seen = Seen {
            open: open_seat(app, &stop.seat).map(|(_, last)| last),
            events: &events,
            replaced: store.read(|d| replaced(d, &stop)),
        };
        match step(&stop, &seen, at) {
            Step::Wait => {}
            Step::Release => {
                change(&store, &stop.id, |s| {
                    if s.since == stop.since {
                        s.set(StopState::Offered, at);
                    }
                });
                changed(app);
            }
            Step::Send => match windows(app, &stop).and_then(|w| crate::limit_reset::still_full(&w, at)) {
                Some(resets) => {
                    change(&store, &stop.id, |s| {
                        s.resets_at = Some(resets);
                        s.wanted_until = Some(resets + SAME_LIMIT);
                    });
                    changed(app);
                }
                None => out.push(stop),
            },
        }
    }
    out
}

/// The process of the stop's terminal or chat, and when it was last typed or spoken to; `None` when it is gone.
fn open_seat(app: &AppHandle, seat: &Seat) -> Option<(u32, Option<u64>)> {
    match seat {
        Seat::Terminal { tag, .. } => {
            let terminals = app.try_state::<Terminals>()?;
            terminals.by_tag(tag).map(|pty| (pty, terminals.last_input(pty)))
        }
        Seat::Chat { chat, .. } => app.try_state::<Chats>()?.by_chat(chat),
        Seat::Run { .. } => None,
    }
}

/// Whether a later headless run took the place of the stopped one: the automation ran again, or someone started one in
/// its folder.
fn replaced(data: &Data, stop: &LimitStop) -> bool {
    let Seat::Run { automation, .. } = &stop.seat else {
        return false;
    };
    data.runs.iter().any(|r| {
        r.created_at > stop.at
            && r.status != crate::runs::RunStatus::Skipped
            && (r.cwd.as_deref() == Some(stop.folder.as_str())
                || (automation.is_some() && r.automation_id == *automation))
    })
}

fn claimed(app: &AppHandle, stop: &LimitStop) -> bool {
    let ok = app
        .state::<Store>()
        .write(|d| {
            claim(&mut d.limit_stops, stop, now())
                .then_some(())
                .ok_or_else(|| "taken".to_owned())
        })
        .is_ok();
    if ok {
        changed(app);
    }
    ok
}

/// One look at the clock: what is due goes out. All of it was decided before any is sent, so one agent's prompt does
/// not read as the other's in the same folder going on.
fn tick(app: &AppHandle) {
    let mut reopen = false;
    for stop in due(app) {
        let seat = open_seat(app, &stop.seat);
        if seat.is_none() && !matches!(stop.seat, Seat::Run { .. }) {
            reopen = true;
            continue;
        }
        if !claimed(app, &stop) {
            continue;
        }
        let sent = match (&stop.seat, seat) {
            (Seat::Run { .. }, _) => run_again(app, &stop),
            (Seat::Terminal { .. }, Some((pty, _))) => app.state::<Terminals>().prompt(
                pty,
                PROMPT,
                // Claude Code leaves its "what do you want to do?" menu open over the prompt: Escape closes it.
                stop.agent == AgentKind::Claude,
            ),
            (Seat::Chat { .. }, Some((id, _))) => {
                crate::chat::chat_send(app.clone(), app.state::<Chats>(), id, PROMPT.to_owned(), None)
            }
            _ => Ok(()),
        };
        if let Err(e) = sent {
            eprintln!("ava: could not resume an agent after its usage limit: {e}");
            // Not sent: tried again in a while, a few times, then left to the user.
            let at = now();
            change(&app.state::<Store>(), &stop.id, |s| {
                s.set(
                    if s.tries < MAX_TRIES {
                        StopState::Waiting
                    } else {
                        StopState::Offered
                    },
                    at,
                );
                s.not_before = Some(at + MINUTE);
            });
            changed(app);
        }
    }
    if reopen {
        let _ = app.emit(REOPEN_EVENT, ());
    }
}

/// The headless run again, in the same folder, told what happened (as a run that falls back on another account is).
fn run_again(app: &AppHandle, stop: &LimitStop) -> Result<()> {
    let Seat::Run {
        spec,
        title,
        automation,
        task,
        branch,
    } = &stop.seat
    else {
        return Ok(());
    };
    let folder = PathBuf::from(&stop.folder);
    if !folder.is_dir() {
        return Err("its folder is gone".into());
    }
    crate::runs::start(
        app,
        crate::runs::NewRun {
            project_id: stop.project_id.clone(),
            automation_id: automation.clone(),
            task_id: task.clone(),
            title: title.clone(),
            spec: (**spec).clone(),
            folder: Some(folder),
            branch: branch.clone(),
            member_id: None,
            delegation_id: None,
            review: false,
        },
    )
    .map(|_| ())
}

/// Starts the thread that watches the clock: it reads the wall clock, so a reset that passed while the Mac slept or AVA
/// was closed is seen at once.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let store = app.state::<Store>();
        loop {
            let generation = store.generation();
            tick(&app);
            let waiting = store.read(|d| d.limit_stops.iter().any(|s| s.state == StopState::Waiting));
            if waiting {
                std::thread::sleep(TICK);
            } else {
                store.wait_change(generation, IDLE);
            }
        }
    });
}

/// A limit stopped an agent of `folder` a moment ago: its session's goal must not prompt it again right away.
pub(crate) fn just_stopped(store: &Store, folder: &str) -> bool {
    let at = now();
    store.read(|d| {
        d.limit_stops
            .iter()
            .any(|s| s.folder == folder && s.state != StopState::Sent && at < s.at + MINUTE)
    })
}

/// Nobody resumes in `folder`: the work there was handed over, or the user cancelled.
pub(crate) fn cancel(app: &AppHandle, folder: &str) -> Result<()> {
    let at = now();
    app.state::<Store>().write(|d| {
        for stop in d.limit_stops.iter_mut().filter(|s| s.folder == folder) {
            stop.wanted_until = None;
            if stop.state == StopState::Waiting {
                stop.set(StopState::Offered, at);
            }
        }
        Ok(())
    })?;
    changed(app);
    Ok(())
}

/// A stop as the page shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StopView {
    pub id: String,
    pub project_id: Option<String>,
    pub folder: String,
    pub agent: AgentKind,
    pub account: Option<String>,
    pub message: String,
    pub at: u64,
    pub resets_at: Option<u64>,
    /// It resumes when the limit resets.
    pub waiting: bool,
}

fn views(store: &Store) -> Vec<StopView> {
    store.read(|d| {
        d.limit_stops
            .iter()
            .filter(|s| s.state != StopState::Sent)
            .map(|s| StopView {
                id: s.id.clone(),
                project_id: s.project_id.clone(),
                folder: s.folder.clone(),
                agent: s.agent,
                account: s.account.clone(),
                message: s.message.clone(),
                at: s.at,
                resets_at: s.resets_at,
                waiting: s.state == StopState::Waiting,
            })
            .collect()
    })
}

/// The agents stopped by a limit that AVA can resume, oldest first.
#[tauri::command]
pub fn limit_stops(store: State<'_, Store>) -> Vec<StopView> {
    views(&store)
}

/// Resumes the agents stopped in `folder` when their limit resets. Answers the stops as they are now.
#[tauri::command]
pub async fn limit_resume(app: AppHandle, folder: String) -> Result<Vec<StopView>> {
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        // A time not found when the limit was hit may be known by now.
        let unknown: Vec<String> = store.read(|d| {
            d.limit_stops
                .iter()
                .filter(|s| s.folder == folder && s.resets_at.is_none())
                .map(|s| s.id.clone())
                .collect()
        });
        for id in unknown {
            fill(&app, &id);
        }
        let events = app.try_state::<Events>().map(|e| e.list()).unwrap_or_default();
        let waits = store.write(|d| Ok(arm(&mut d.limit_stops, &folder, &events, now())))?;
        if !waits {
            return Err("AVA can't tell when this limit resets. Prompt the agent again once it has.".into());
        }
        changed(&app);
        Ok(views(&store))
    })
    .await
}

/// Cancels it.
#[tauri::command]
pub fn limit_resume_cancel(app: AppHandle, folder: String) -> Result<Vec<StopView>> {
    cancel(&app, &folder)?;
    Ok(views(&app.state::<Store>()))
}

/// A conversation for the page to open again, with the prompt to send in it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reopen {
    pub project_id: String,
    pub folder: String,
    pub agent: AgentKind,
    pub account: Option<String>,
    pub member: Option<String>,
    pub conversation: Option<String>,
    pub started: Option<String>,
    /// It was a chat: its transcript.
    pub chat: Option<String>,
    pub prompt: String,
}

/// The conversations due now whose terminal or chat is gone, each given once: the page opens them.
#[tauri::command]
pub async fn limit_take_reopens(app: AppHandle) -> Result<Vec<Reopen>> {
    crate::github::blocking(move || {
        Ok(due(&app)
            .into_iter()
            .filter(|s| open_seat(&app, &s.seat).is_none())
            .filter_map(|stop| {
                let project_id = stop.project_id.clone()?;
                let (member, started, chat) = match &stop.seat {
                    Seat::Terminal { member, started, .. } => (member.clone(), Some(started.clone()), None),
                    Seat::Chat { chat, .. } => (None, None, Some(chat.clone())),
                    Seat::Run { .. } => return None,
                };
                claimed(&app, &stop).then(|| Reopen {
                    project_id,
                    folder: stop.folder.clone(),
                    agent: stop.agent,
                    account: stop.account.clone(),
                    member,
                    conversation: stop.seat.conversation().map(str::to_owned),
                    started,
                    chat,
                    prompt: PROMPT.to_owned(),
                })
            })
            .collect())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const FOLDER: &str = "/s/refunds";
    /// 14:00 and the 15:00 it resets at.
    const T: u64 = 1_800_000_000_000;
    const RESET: u64 = T + HOUR;

    fn terminal(tag: &str, conversation: Option<&str>) -> Seat {
        Seat::Terminal {
            tag: tag.into(),
            conversation: conversation.map(str::to_owned),
            started: "2026-12-15T12:00:00.000Z".into(),
            member: None,
        }
    }

    fn stop(seat: Seat, at: u64, resets_at: Option<u64>) -> LimitStop {
        LimitStop {
            id: format!("stop-{at}"),
            project_id: Some("p1".into()),
            folder: FOLDER.into(),
            agent: AgentKind::Claude,
            account: None,
            message: "You've hit your limit · resets 3pm".into(),
            at,
            resets_at,
            seat,
            state: StopState::Offered,
            since: at,
            wanted_until: None,
            not_before: None,
            tries: 0,
        }
    }

    fn event(at: u64, kind: &str, terminal: Option<&str>) -> AgentEvent {
        serde_json::from_value(serde_json::json!({
            "id": at, "at": at, "cwd": FOLDER, "kind": kind, "terminal": terminal
        }))
        .unwrap()
    }

    fn open(last_input: Option<u64>, events: &[AgentEvent]) -> Seen<'_> {
        Seen {
            open: Some(last_input),
            events,
            replaced: false,
        }
    }

    fn gone(events: &[AgentEvent]) -> Seen<'_> {
        Seen {
            open: None,
            events,
            replaced: false,
        }
    }

    /// A stop waiting since `T + 1000`.
    fn waiting() -> LimitStop {
        let mut s = stop(terminal("abcdef01-1", Some("c1")), T, Some(RESET));
        s.arm(T + 1000);
        s
    }

    #[test]
    fn nothing_waits_unless_asked() {
        let mut stops = Vec::new();
        assert!(note(&mut stops, stop(terminal("a-1", None), T, Some(RESET)), false, T));
        assert_eq!(stops[0].state, StopState::Offered);
        assert_eq!(step(&stops[0], &open(None, &[]), RESET + HOUR), Step::Wait);
        // Asked, or automatic.
        assert!(arm(&mut stops, FOLDER, &[], T + 5));
        assert_eq!(stops[0].state, StopState::Waiting);
        let mut stops = Vec::new();
        note(&mut stops, stop(terminal("a-1", None), T, Some(RESET)), true, T);
        assert_eq!(stops[0].state, StopState::Waiting);
        // With no time to wait for, there is nothing to ask.
        let mut stops = vec![stop(terminal("a-1", None), T, None)];
        assert!(!arm(&mut stops, FOLDER, &[], T + 5));
    }

    #[test]
    fn sends_a_little_after_the_reset_by_the_wall_clock() {
        let s = waiting();
        assert_eq!(step(&s, &open(None, &[]), RESET), Step::Wait);
        assert_eq!(step(&s, &open(None, &[]), RESET + MARGIN), Step::Send);
        // The Mac slept past it, or AVA was closed.
        assert_eq!(step(&s, &gone(&[]), RESET + 8 * HOUR), Step::Send);
        // Days late, it is no longer what the user expects.
        assert_eq!(step(&s, &gone(&[]), RESET + 3 * STALE), Step::Release);
    }

    #[test]
    fn never_sends_once_the_user_typed_or_the_agent_went_on() {
        let s = waiting();
        let at = RESET + MARGIN;
        // Typed before the choice (closing the CLI's menu) does not count; after it does, at once.
        assert_eq!(step(&s, &open(Some(T + 500), &[]), at), Step::Send);
        assert_eq!(step(&s, &open(Some(T + 2000), &[]), T + 3000), Step::Release);
        // Its own hooks: the turn's end and the reminder are not work, a prompt or a tool is.
        let quiet = [
            event(T + 2000, "idle", Some("abcdef01-1")),
            event(T + 3000, "waiting", Some("abcdef01-1")),
        ];
        assert_eq!(step(&s, &open(None, &quiet), at), Step::Send);
        for kind in ["prompt", "editing", "running"] {
            let worked = [event(T + 4000, kind, Some("abcdef01-1"))];
            assert_eq!(step(&s, &open(None, &worked), at), Step::Release, "{kind}");
        }
        // Another agent at work in the same folder is not this one.
        let other = [event(T + 4000, "prompt", Some("abcdef01-2"))];
        assert_eq!(step(&s, &open(None, &other), at), Step::Send);
        // With its terminal gone, it may be this conversation, resumed by hand.
        assert_eq!(step(&s, &gone(&other), at), Step::Release);
        assert_eq!(step(&s, &gone(&[event(T, "started", None)]), at), Step::Send);
    }

    #[test]
    fn a_stop_is_claimed_once() {
        let s = waiting();
        let mut stops = vec![s.clone()];
        assert!(claim(&mut stops, &s, RESET + MARGIN));
        assert!(!claim(&mut stops, &s, RESET + MARGIN));
        assert_eq!((stops[0].state, stops[0].tries), (StopState::Sent, 1));
        assert_eq!(step(&stops[0], &open(None, &[]), RESET + HOUR), Step::Wait);
        // Cancelled and chosen again meanwhile: what was looked at is not what is there.
        let mut stops = vec![s.clone()];
        stops[0].arm(T + 9000);
        assert!(!claim(&mut stops, &s, RESET + MARGIN));
    }

    #[test]
    fn waits_again_while_the_limit_is_still_there() {
        let mut stops = vec![waiting()];
        let mut at = RESET + MARGIN;
        for tries in 1..=MAX_TRIES {
            let s = stops[0].clone();
            assert_eq!(step(&s, &open(None, &[]), at), Step::Send);
            assert!(claim(&mut stops, &s, at));
            assert_eq!(stops[0].tries, tries);
            // The agent answers with the same limit: the same choice, a little later.
            let said = at + 3000;
            let again = stop(terminal("abcdef01-1", Some("c1")), said, Some(RESET + 24 * HOUR));
            assert!(note(&mut stops, again, false, said));
            assert_eq!(stops.len(), 1);
            at = said + AGAIN_AFTER;
        }
        // A few times, then it is the user's again.
        assert_eq!(stops[0].state, StopState::Offered);
    }

    #[test]
    fn a_later_limit_behind_the_first_is_waited_for() {
        let mut stops = vec![waiting()];
        let s = stops[0].clone();
        let at = RESET + MARGIN;
        claim(&mut stops, &s, at);
        let mut weekly = stop(terminal("abcdef01-1", Some("c1")), at + 3000, Some(T + 70 * HOUR));
        weekly.message = "You've hit your weekly limit · resets Dec 18, 9am".into();
        note(&mut stops, weekly, false, at + 3000);
        assert_eq!((stops[0].state, stops[0].tries), (StopState::Waiting, 0));
        assert_eq!(stops[0].due(), Some(T + 70 * HOUR + MARGIN));
        // Hours of work later, a new limit is a new choice.
        let s = stops[0].clone();
        let at = T + 71 * HOUR;
        claim(&mut stops, &s, at);
        let mut next = stop(terminal("abcdef01-1", Some("c1")), at + 4 * HOUR, Some(at + 5 * HOUR));
        next.message = "You've hit your limit · resets 8pm".into();
        note(&mut stops, next, false, at + 4 * HOUR);
        assert_eq!(stops[0].state, StopState::Offered);
    }

    #[test]
    fn an_old_message_drawn_again_is_no_limit() {
        let mut stops = vec![waiting()];
        let s = stops[0].clone();
        claim(&mut stops, &s, RESET + MARGIN);
        // Scrolled back to, an hour after it went on: 3pm would read as tomorrow's.
        let drawn = stop(
            terminal("abcdef01-1", Some("c1")),
            RESET + HOUR,
            Some(RESET + 24 * HOUR),
        );
        assert!(!note(&mut stops, drawn, true, RESET + HOUR));
        assert_eq!((stops.len(), stops[0].state), (1, StopState::Sent));
        // Drawn again while it waits: the same stop, its choice and its time.
        let mut stops = vec![waiting()];
        let drawn = stop(terminal("abcdef01-1", Some("c1")), T + 20 * MINUTE, Some(RESET));
        assert!(note(&mut stops, drawn, false, T + 20 * MINUTE));
        assert_eq!(stops, vec![waiting()]);
        // The next day's 3pm is a new one.
        let s = stops[0].clone();
        claim(&mut stops, &s, RESET + MARGIN);
        let at = T + 22 * HOUR;
        let next = stop(terminal("abcdef01-1", Some("c1")), at, Some(RESET + 24 * HOUR));
        assert!(note(&mut stops, next, false, at));
        assert_eq!((stops.len(), stops[0].at), (1, at));
    }

    #[test]
    fn the_choice_holds_for_the_conversation_after_a_restart() {
        // AVA restarts and resumes the conversation in a new terminal before the reset: the old one is released, and
        // the limit, said again there, still waits.
        let mut stops = vec![waiting()];
        let resumed = [event(T + 10_000, "started", None)];
        assert_eq!(step(&stops[0], &gone(&resumed), T + 11_000), Step::Release);
        stops[0].set(StopState::Offered, T + 11_000);
        let mut again = stop(terminal("12345678-1", Some("c1")), T + 15_000, Some(RESET));
        again.message = "You've hit your limit · resets 3pm (Europe/Paris)".into();
        note(&mut stops, again, false, T + 15_000);
        assert_eq!((stops.len(), stops[0].state), (1, StopState::Waiting));
        assert_eq!(stops[0].due(), Some(RESET + MARGIN));
    }

    #[test]
    fn every_agent_stopped_in_the_folder_resumes() {
        let mut stops = vec![
            stop(terminal("a-1", None), T, Some(RESET)),
            stop(terminal("a-2", None), T + 1000, Some(RESET)),
        ];
        assert!(arm(&mut stops, FOLDER, &[], T + 5000));
        assert!(stops.iter().all(|s| s.state == StopState::Waiting));
        // One prompted since its stop has gone on: only the last one stopped waits.
        let mut stops = vec![
            stop(terminal("a-1", None), T, Some(RESET)),
            stop(terminal("a-2", None), T + 1000, Some(RESET)),
        ];
        arm(&mut stops, FOLDER, &[event(T + 500, "prompt", None)], T + 5000);
        let states: Vec<StopState> = stops.iter().map(|s| s.state).collect();
        assert_eq!(states, [StopState::Offered, StopState::Waiting]);
        // Another folder's are left alone.
        assert!(!arm(&mut stops, "/s/other", &[], T + 5000));
    }

    #[test]
    fn a_headless_run_gives_way_to_a_later_one() {
        let spec: RunSpec =
            serde_json::from_value(serde_json::json!({ "agent": "codex", "prompt": "Triage" })).unwrap();
        let seat = Seat::Run {
            spec: Box::new(spec),
            title: "Triage".into(),
            automation: Some("a1".into()),
            task: None,
            branch: None,
        };
        let mut s = stop(seat, T, Some(RESET));
        s.arm(T);
        let at = RESET + MARGIN;
        // What other agents do in its folder is not its own.
        let events = [event(T + 1000, "prompt", None)];
        assert_eq!(step(&s, &gone(&events), at), Step::Send);
        let run = |created: u64, automation: &str, cwd: &str| {
            serde_json::json!({
                "id": "r", "title": "Triage", "agent": "codex", "createdAt": created,
                "automationId": automation, "cwd": cwd, "status": "done"
            })
        };
        let data =
            |runs: serde_json::Value| -> Data { serde_json::from_value(serde_json::json!({ "runs": runs })).unwrap() };
        assert!(!replaced(&data(serde_json::json!([run(T - 5, "a1", FOLDER)])), &s));
        assert!(replaced(&data(serde_json::json!([run(T + 5, "a1", "/s/new")])), &s));
        assert!(replaced(&data(serde_json::json!([run(T + 5, "a2", FOLDER)])), &s));
        assert!(!replaced(&data(serde_json::json!([run(T + 5, "a2", "/s/new")])), &s));
        let seen = Seen {
            open: None,
            events: &[],
            replaced: true,
        };
        assert_eq!(step(&s, &seen, at), Step::Release);
    }

    #[test]
    fn stops_are_kept_across_a_restart() {
        let dir = std::env::temp_dir().join(format!("ava-limit-stops-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::open(dir.join("ava.json")).unwrap();
        store
            .write(|d| {
                d.limit_stops.push(waiting());
                Ok(())
            })
            .unwrap();
        drop(store);
        let store = Store::open(dir.join("ava.json")).unwrap();
        assert_eq!(store.read(|d| d.limit_stops.clone()), vec![waiting()]);
        assert!(views(&store)[0].waiting);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
