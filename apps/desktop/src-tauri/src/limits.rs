//! Usage limits hit while an agent works, and the way on: another account of the same agent, or the other agent.
//!
//! A limit is seen where the agent says it: a terminal's output (Claude Code's "You've hit your limit · resets 3pm",
//! Codex's "You've hit your usage limit… try again at 3:45 PM"), or a headless run's final error (when it resets
//! is read by the page, `lib/limitState.ts`). It becomes a
//! `limited` event in the agent's folder (events.rs), which the inbox, the sessions list, the task cards and the
//! terminal read until the agent is prompted again. "Continue on…" lists the other accounts and agents (`fallbacks`,
//! the least used first, none at its limit) and hands the work over in the same folder with a prompt built from the
//! task and what was done (`handover_prompt`). Headless runs whose automation allows it move on by themselves
//! (runs.rs).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::agents::AgentKind;
use crate::store::Store;
use crate::usage::UsageState;

type Result<T> = std::result::Result<T, String>;

/// The event kind a limit is recorded as.
pub const EVENT_KIND: &str = "limited";
/// A terminal redraws the same message many times: one event per terminal in this window.
const QUIET: Duration = Duration::from_secs(10 * 60);
/// The text a scanner keeps of a line not ended yet.
const TAIL: usize = 4096;

/// What the agents say when a limit stops them, as the start of a line (lowercase, apostrophes straight).
const OPENINGS: &[&str] = &[
    "you've hit your limit",
    "you've hit your session limit",
    "you've hit your weekly limit",
    "you've hit your opus limit",
    "you've hit your sonnet limit",
    "you've hit your usage limit",
    "you've hit your 5-hour limit",
    "you've reached your usage limit",
    "claude usage limit reached",
    "claude ai usage limit reached",
    "5-hour limit reached",
    "weekly limit reached",
    "usage limit reached",
];

/// The limit message in a text, its line as said: `None` when no line opens with one. Lines are read after the marks
/// a terminal puts before a message (bullets, the tree's `⎿`, a box's `│`), never after code (a diff's line number, a
/// quote), so an agent editing these very words does not trip it.
pub fn detect(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let said = line
            .trim_start_matches(|c: char| c.is_whitespace() || "⎿│■●⏺•·>✗✘⚠!*-".contains(c))
            .trim_end();
        let plain = said.to_lowercase().replace(['’', '‘'], "'");
        OPENINGS
            .iter()
            .any(|opening| plain.starts_with(opening))
            .then(|| said.chars().take(240).collect())
    })
}

/// Whether a limit message gives the time it resets at.
fn says_when(message: &str) -> bool {
    let lower = message.to_lowercase();
    ["resets ", "reset at ", "try again at ", "try again in "]
        .iter()
        .any(|cue| lower.contains(cue))
}

/// The message with the rest of its sentence, when a narrow terminal wrapped it before the time: at most the next two
/// lines, and only when they bring one.
fn unwrapped(said: String, next: &[String]) -> String {
    let mut whole = said.clone();
    for line in next.iter().take(2) {
        if says_when(&whole) {
            break;
        }
        whole.push(' ');
        whole.push_str(line.trim_matches(|c: char| c.is_whitespace() || "│┃".contains(c)));
    }
    if says_when(&whole) { whole } else { said }
}

/// Reads a terminal's bytes as they come and says when a limit message shows. Colour codes are dropped; every other
/// escape (a cursor move, a title) ends a line, as the screen would show it.
#[derive(Default)]
pub struct Scanner {
    line: String,
    fired: Option<Instant>,
    pending: Vec<u8>,
}

impl Scanner {
    /// A prompt was just sent after a limit: the same message again is news (the limit is still there).
    pub fn forget(&mut self) {
        self.fired = None;
    }

    /// The limit message, once per `QUIET` window.
    pub fn feed(&mut self, bytes: &[u8]) -> Option<String> {
        self.pending.extend_from_slice(bytes);
        // Up to the last complete UTF-8 character: the rest waits for the next bytes.
        let valid = match std::str::from_utf8(&self.pending) {
            Ok(_) => self.pending.len(),
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => self.pending.len(),
        };
        let chunk: Vec<u8> = self.pending.drain(..valid).collect();
        let text = String::from_utf8_lossy(&chunk);
        let lines = plain_lines(&text, &mut self.line);
        let found = lines
            .iter()
            .enumerate()
            .find_map(|(i, line)| Some((i, detect(line)?)))
            .map(|(i, said)| unwrapped(said, &lines[i + 1..]));
        if self.line.len() > TAIL {
            let cut = self.line.len() - TAIL;
            let cut = (cut..self.line.len())
                .find(|i| self.line.is_char_boundary(*i))
                .unwrap_or(0);
            self.line.drain(..cut);
        }
        let message = found?;
        if self.fired.is_some_and(|at| at.elapsed() < QUIET) {
            return None;
        }
        self.fired = Some(Instant::now());
        Some(message)
    }
}

/// The lines a chunk of terminal output ends, with `open` the line it continues (left holding the new unfinished one).
fn plain_lines(text: &str, open: &mut String) -> Vec<String> {
    fn end(open: &mut String, lines: &mut Vec<String>) {
        if !open.trim().is_empty() {
            lines.push(std::mem::take(open));
        }
        open.clear();
    }
    let mut lines = Vec::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                Some('[') => {
                    let mut last = ' ';
                    for x in chars.by_ref() {
                        last = x;
                        if ('@'..='~').contains(&x) {
                            break;
                        }
                    }
                    // A colour keeps the line; a move starts another.
                    if last != 'm' {
                        end(open, &mut lines);
                    }
                }
                Some(']') => {
                    let mut previous = ' ';
                    for x in chars.by_ref() {
                        if x == '\u{7}' || (previous == '\u{1b}' && x == '\\') {
                            break;
                        }
                        previous = x;
                    }
                    end(open, &mut lines);
                }
                _ => end(open, &mut lines),
            },
            '\n' | '\r' => end(open, &mut lines),
            c if c.is_control() && c != '\t' => {}
            c => open.push(c),
        }
    }
    lines
}

/// A limit that stopped an agent.
pub struct Hit {
    pub project_id: Option<String>,
    pub cwd: String,
    pub runtime: AgentKind,
    pub member: Option<String>,
    /// The account id it ran on.
    pub account: Option<String>,
    /// As the agent said it.
    pub message: String,
}

/// Records a limit hit in a folder.
pub fn record(app: &AppHandle, hit: Hit) {
    crate::events::record(
        app,
        crate::events::NewEvent {
            project_id: hit.project_id,
            member_id: hit.member,
            cwd: Some(hit.cwd),
            runtime: Some(hit.runtime),
            kind: EVENT_KIND.into(),
            detail: Some(hit.message),
            account: hit.account,
            ..Default::default()
        },
    );
}

/// Records a limit hit by an agent AVA can resume when it resets (limit_resume.rs), from where it was stopped. An old
/// message drawn again is left out.
pub fn record_stop(app: &AppHandle, hit: Hit, seat: crate::limit_resume::Seat, wait: bool) {
    if crate::limit_resume::stopped(app, &hit, seat, wait) {
        record(app, hit);
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Where to go on

/// An account to continue on.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fallback {
    pub agent: AgentKind,
    pub account_id: String,
    /// "Claude Code · Work", "Codex".
    pub label: String,
    /// The fullest window of its quota, when known.
    pub used_percent: Option<f64>,
    /// The model it goes on with (OpenCode's or Kilo's default model in AVA), when one is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// The setting that lists the runtimes without accounts of their own (`opencode`, `kilo`) a usage limit may also go
/// on with: off unless the user says, since they run on whatever provider their config names.
pub const FALLBACK_AGENTS_SETTING: &str = "limits.fallbackAgents";

/// OpenCode and Kilo as fallbacks, those the setting lists and `installed` says are there: no quota known (last in
/// the order), their single account.
fn runtime_candidates(chosen: Option<&serde_json::Value>, installed: impl Fn(AgentKind) -> bool) -> Vec<Candidate> {
    let chosen: Vec<&str> = chosen
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_str)
        .collect();
    [AgentKind::Opencode, AgentKind::Kilo]
        .into_iter()
        .filter(|kind| chosen.contains(&kind.slug()) && installed(*kind))
        .map(|kind| Candidate {
            agent: kind,
            account_id: kind.default_account_id().to_owned(),
            label: kind.name().to_owned(),
            signed_in: true,
            used_percent: None,
        })
        .collect()
}

/// Every candidate: the accounts of Claude Code and Codex, then OpenCode and Kilo when the user chose them.
fn candidates(accounts: &[crate::agents::AgentAccount], data_dir: &Path, usage: &UsageState) -> Vec<Candidate> {
    let mut list = crate::agents::fallback_candidates(accounts, data_dir, usage);
    list.extend(runtime_candidates(
        crate::runs::setting(FALLBACK_AGENTS_SETTING).as_ref(),
        |kind| crate::agents::find_command(kind).is_some(),
    ));
    list
}

/// The model each OpenCode or Kilo fallback goes on with: the project's default for it, else the user's.
fn with_models(store: &Store, project_id: Option<&str>, list: Vec<Fallback>) -> Vec<Fallback> {
    let project = project_id.and_then(|id| store.read(|d| d.projects.iter().find(|p| p.id == id).cloned()));
    list.into_iter()
        .map(|f| Fallback {
            model: f
                .agent
                .opencode_family()
                .then(|| crate::bots::default_model(project.as_ref(), f.agent))
                .flatten(),
            ..f
        })
        .collect()
}

/// An account as `order` weighs it.
#[derive(Debug, Clone)]
pub struct Candidate {
    pub agent: AgentKind,
    pub account_id: String,
    pub label: String,
    pub signed_in: bool,
    pub used_percent: Option<f64>,
}

/// The accounts to go on with, best first: not the one that hit its limit, signed in, not at a limit itself; the same
/// agent's first (the conversation's habits carry over), then the other agent's; the least used first, unknown last.
pub fn order(candidates: Vec<Candidate>, from: AgentKind, from_account: &str) -> Vec<Fallback> {
    let mut list: Vec<Candidate> = candidates
        .into_iter()
        .filter(|c| !(c.agent == from && c.account_id == from_account))
        .filter(|c| c.signed_in && c.used_percent.is_none_or(|used| used < 100.0))
        .collect();
    list.sort_by(|a, b| {
        (a.agent != from)
            .cmp(&(b.agent != from))
            .then_with(|| {
                a.used_percent
                    .unwrap_or(f64::MAX)
                    .total_cmp(&b.used_percent.unwrap_or(f64::MAX))
            })
            .then_with(|| a.label.cmp(&b.label))
    });
    list.into_iter()
        .map(|c| Fallback {
            agent: c.agent,
            account_id: c.account_id,
            label: c.label,
            used_percent: c.used_percent,
            model: None,
        })
        .collect()
}

/// The other accounts and agents to continue on, best first, `from` being the agent and account that hit the limit
/// (its project's or active account when `None`).
pub fn fallbacks(
    store: &Store,
    usage: &UsageState,
    project_id: Option<&str>,
    from: AgentKind,
    from_account: Option<&str>,
) -> Vec<Fallback> {
    let from_account = crate::agents::account_id_for(store, from, from_account, project_id);
    let accounts = store.read(|d| d.settings.agent_accounts.clone());
    let list = order(candidates(&accounts, &store.dir(), usage), from, &from_account);
    with_models(store, project_id, list)
}

#[tauri::command]
pub async fn limit_fallbacks(
    store: State<'_, Store>,
    usage: State<'_, UsageState>,
    project_id: Option<String>,
    agent: AgentKind,
    account: Option<String>,
) -> Result<Vec<Fallback>> {
    let project_id = project_id.filter(|p| !p.is_empty());
    let from_account = crate::agents::account_id_for(&store, agent, account.as_deref(), project_id.as_deref());
    let accounts = store.read(|d| d.settings.agent_accounts.clone());
    let data_dir = store.dir();
    let usage = usage.inner().clone();
    let list = tauri::async_runtime::spawn_blocking(move || {
        order(candidates(&accounts, &data_dir, &usage), agent, &from_account)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(with_models(&store, project_id.as_deref(), list))
}

// ---------------------------------------------------------------------------------------------------------------
// The handover

/// The task the work is on, as the prompt says it.
pub struct TaskBrief<'a> {
    pub key: &'a str,
    pub title: &'a str,
    pub description: &'a str,
}

/// What the next agent is told: the task, that another agent stopped at its limit, what is in the folder already
/// (`git status`, the diff's stat) and the last thing the previous agent said.
pub fn handover_prompt(
    task: Option<&TaskBrief>,
    from: &str,
    status: &str,
    diff_stat: &str,
    last_message: Option<&str>,
) -> String {
    let mut out = String::new();
    match task {
        Some(task) => {
            let key = if task.key.is_empty() {
                String::new()
            } else {
                format!("{} ", task.key)
            };
            out.push_str(&format!("Continue task {key}\"{}\".", task.title));
            let description = task.description.trim();
            if !description.is_empty() {
                out.push_str(&format!("\n\n{description}"));
            }
        }
        None => out.push_str("Continue the work in this folder."),
    }
    out.push_str(&format!(
        "\n\n{from} was working on this and hit its usage limit. Its changes are in this folder; do not redo what is \
         done. Read the changes first (git status, git diff), then finish the work."
    ));
    let status = status.trim();
    let diff_stat = diff_stat.trim();
    if status.is_empty() && diff_stat.is_empty() {
        out.push_str("\n\nNo uncommitted changes: look at the branch's last commits.");
    } else {
        out.push_str("\n\nWhat changed so far:\n```\n");
        out.push_str(&cut_lines(if diff_stat.is_empty() { status } else { diff_stat }, 40));
        out.push_str("\n```");
        if !diff_stat.is_empty() {
            let untracked: Vec<&str> = status.lines().filter(|l| l.starts_with("??")).collect();
            if !untracked.is_empty() {
                out.push_str("\n\nNew files:\n```\n");
                out.push_str(&cut_lines(&untracked.join("\n"), 20));
                out.push_str("\n```");
            }
        }
    }
    if let Some(said) = last_message.map(str::trim).filter(|s| !s.is_empty()) {
        let said: String = said.chars().take(2000).collect();
        out.push_str(&format!("\n\nIts last message:\n\n> {}", said.replace('\n', "\n> ")));
    }
    out
}

/// How a run's prompt says it was handed over, so a second fallback does not say it twice.
pub const RETRY_NOTE_MARK: &str = "hit its usage limit while working on this";

/// A headless run's prompt for the account it falls back on: the same prompt, and what happened.
pub fn retry_prompt(prompt: &str, from: &str) -> String {
    format!(
        "{}\n\n---\n{from} {RETRY_NOTE_MARK}. What it changed is in this folder: read it first (git status, git diff) \
         and go on from there; do not redo what is done.",
        prompt.trim_end()
    )
}

fn cut_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= n {
        return text.to_owned();
    }
    format!("{}\n… {} more", lines[..n].join("\n"), lines.len() - n)
}

/// Claude Code's folder name for a working folder in `projects/`: every character but ASCII letters and digits
/// becomes `-` (`/Users/me/.dev/app` → `-Users-me--dev-app`).
pub fn encode_path(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// The last text the assistant wrote in a Claude Code transcript (JSON lines).
pub fn last_assistant_message(transcript: &str) -> Option<String> {
    transcript.lines().rev().find_map(|line| {
        let entry: serde_json::Value = serde_json::from_str(line).ok()?;
        if entry.get("type").and_then(serde_json::Value::as_str) != Some("assistant") {
            return None;
        }
        let text: Vec<&str> = entry
            .pointer("/message/content")?
            .as_array()?
            .iter()
            .filter(|b| b.get("type").and_then(serde_json::Value::as_str) == Some("text"))
            .filter_map(|b| b.get("text").and_then(serde_json::Value::as_str))
            .collect();
        let text = text.join("\n\n");
        // The limit message itself is no summary of the work.
        (!text.trim().is_empty() && detect(&text).is_none()).then_some(text)
    })
}

/// The newest Claude Code transcript of a folder, in any of the config folders.
pub(crate) fn claude_transcript(config_dirs: &[PathBuf], folder: &str) -> Option<PathBuf> {
    let name = encode_path(folder);
    config_dirs
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir.join("projects").join(&name)).ok())
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
        .max_by_key(|(at, _)| *at)
        .map(|(_, p)| p)
}

fn git_out(dir: &Path, args: &[&str]) -> String {
    crate::scm::git(dir, args).unwrap_or_default()
}

/// The prompt for the agent that takes over in `folder` (a session's worktree, or the project's folder).
#[tauri::command]
pub async fn limit_handover(
    store: State<'_, Store>,
    app: AppHandle,
    project_id: String,
    folder: String,
    task_id: Option<String>,
    from: AgentKind,
) -> Result<String> {
    // Another agent takes the work: the one that was stopped does not come back to it.
    crate::limit_resume::cancel(&app, &folder)?;
    let (task, key) = store
        .read(|d| {
            let project = d.projects.iter().find(|p| p.id == project_id)?;
            let session_task = crate::session_groups::places(project)
                .into_iter()
                .find(|s| s.path == folder)
                .and_then(|s| s.task_id);
            let id = task_id.clone().or(session_task)?;
            let task = project.tasks.iter().find(|t| t.id == id)?;
            let key = if task.number > 0 {
                crate::tasks::key_of(project, task)
            } else {
                String::new()
            };
            Some((task.clone(), key))
        })
        .map_or((None, String::new()), |(t, k)| (Some(t), k));
    let config_dirs = crate::agents::claude_config_dirs(&store);
    crate::github::blocking(move || {
        let dir = Path::new(&folder);
        if !dir.is_dir() {
            return Err("This folder is gone.".to_owned());
        }
        let status = git_out(dir, &["status", "--short"]);
        let diff_stat = git_out(dir, &["diff", "--stat", "HEAD"]);
        let last = (from == AgentKind::Claude)
            .then(|| claude_transcript(&config_dirs, &folder))
            .flatten()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|t| last_assistant_message(&t));
        let brief = task.as_ref().map(|t| TaskBrief {
            key: &key,
            title: &t.title,
            description: &t.description,
        });
        Ok(handover_prompt(
            brief.as_ref(),
            from.name(),
            &status,
            &diff_stat,
            last.as_deref(),
        ))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_each_agents_limit_message() {
        for line in [
            "  ⎿  You've hit your limit · resets 3pm (Europe/Paris)",
            "You’ve hit your session limit · resets 11:40pm",
            "Claude usage limit reached. Your limit will reset at 5pm.",
            "■ You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:45 PM.",
            "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage or try again in 2 hours.",
            "5-hour limit reached ∙ resets 9am",
        ] {
            let message = detect(&format!("Working…\n{line}\n> ")).unwrap_or_else(|| panic!("missed {line}"));
            assert!(line.ends_with(&message), "{line}");
        }
    }

    #[test]
    fn code_and_prose_about_limits_are_not_a_limit() {
        for line in [
            "  12 +    \"you've hit your limit\",",
            "The 5-hour limit reached 80% today.",
            "if text.contains(\"usage limit reached\") {",
            "// You've hit your limit is what Claude says",
            "Approaching usage limit · resets 3pm",
        ] {
            assert_eq!(detect(line), None, "{line}");
        }
    }

    #[test]
    fn scans_a_terminal_stream_once() {
        let mut scanner = Scanner::default();
        assert_eq!(
            scanner.feed(b"\x1b[2K\x1b[1G\x1b[38;5;246m  \xe2\x8e\xbf  You've hit your "),
            None
        );
        let hit = scanner.feed(b"limit \x1b[2m\xc2\xb7 resets 3pm\x1b[0m\r\n");
        assert_eq!(hit.as_deref(), Some("You've hit your limit · resets 3pm"));
        // Redrawn: once is enough.
        assert_eq!(
            scanner.feed(b"\x1b[3A\x1b[2KYou've hit your limit \xc2\xb7 resets 3pm\r\n"),
            None
        );
        // Prompted again by AVA: still there is news.
        scanner.forget();
        assert!(scanner.feed(b"You've hit your limit \xc2\xb7 resets 3pm\r\n").is_some());
        // A character cut between two reads is still read whole.
        let mut scanner = Scanner::default();
        assert_eq!(scanner.feed(b"You\xe2\x80"), None);
        assert!(scanner.feed(b"\x99ve hit your weekly limit\n").is_some());
    }

    #[test]
    fn a_wrapped_message_keeps_its_time() {
        let mut scanner = Scanner::default();
        let hit = scanner.feed(
            b"\xe2\x96\xa0 You've hit your usage limit. Upgrade to Pro\r\n  (https://chatgpt.com/explore/pro) or try\r\n  again at 3:45 PM.\r\n\r\n> Next",
        );
        assert_eq!(
            hit.as_deref(),
            Some(
                "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 3:45 PM."
            )
        );
        // What follows a message without a time is not part of it.
        let mut scanner = Scanner::default();
        let hit = scanner.feed(b"You've hit your weekly limit\r\n  ? for shortcuts\r\n");
        assert_eq!(hit.as_deref(), Some("You've hit your weekly limit"));
    }

    fn candidate(agent: AgentKind, id: &str, used: Option<f64>, signed_in: bool) -> Candidate {
        Candidate {
            agent,
            account_id: id.into(),
            label: id.into(),
            signed_in,
            used_percent: used,
        }
    }

    #[test]
    fn opencode_and_kilo_are_fallbacks_only_when_chosen_and_installed() {
        let none = runtime_candidates(None, |_| true);
        assert!(none.is_empty(), "off unless the user says");
        let chosen = serde_json::json!(["kilo", "opencode", "cursor"]);
        let list = runtime_candidates(Some(&chosen), |kind| kind == AgentKind::Opencode);
        let agents: Vec<AgentKind> = list.iter().map(|c| c.agent).collect();
        assert_eq!(agents, [AgentKind::Opencode]);
        // Behind the accounts whose quota is known.
        let ordered = order(
            [
                vec![candidate(AgentKind::Codex, "codex-default", Some(40.0), true)],
                list,
            ]
            .concat(),
            AgentKind::Claude,
            "claude-default",
        );
        let ids: Vec<&str> = ordered.iter().map(|f| f.account_id.as_str()).collect();
        assert_eq!(ids, ["codex-default", "opencode-default"]);
    }

    #[test]
    fn falls_back_on_the_same_agent_first_then_the_least_used() {
        let list = order(
            vec![
                candidate(AgentKind::Codex, "codex-default", Some(10.0), true),
                candidate(AgentKind::Claude, "claude-default", Some(100.0), true),
                candidate(AgentKind::Claude, "work", Some(62.0), true),
                candidate(AgentKind::Claude, "side", Some(20.0), true),
                candidate(AgentKind::Claude, "old", None, false),
                candidate(AgentKind::Claude, "full", Some(100.0), true),
                candidate(AgentKind::Codex, "codex-team", None, true),
            ],
            AgentKind::Claude,
            "claude-default",
        );
        let ids: Vec<&str> = list.iter().map(|f| f.account_id.as_str()).collect();
        assert_eq!(ids, ["side", "work", "codex-default", "codex-team"]);
    }

    #[test]
    fn hands_over_with_the_task_the_changes_and_the_last_word() {
        let task = TaskBrief {
            key: "PAY-12",
            title: "Partial refunds",
            description: "Refund part of an order from the admin.",
        };
        let prompt = handover_prompt(
            Some(&task),
            "Claude Code",
            " M src/refunds.ts\n?? src/refunds.test.ts\n",
            " src/refunds.ts | 42 ++++++++++++++++--\n 1 file changed, 38 insertions(+), 4 deletions(-)\n",
            Some("The refund form is done.\nNext: the tests."),
        );
        assert!(prompt.starts_with("Continue task PAY-12 \"Partial refunds\".\n\nRefund part of an order"));
        assert!(prompt.contains("Claude Code was working on this and hit its usage limit"));
        assert!(prompt.contains("src/refunds.ts | 42"));
        assert!(prompt.contains("New files:\n```\n?? src/refunds.test.ts"));
        assert!(prompt.ends_with("> The refund form is done.\n> Next: the tests."));
        let bare = handover_prompt(None, "Codex", "", "", None);
        assert!(bare.starts_with("Continue the work in this folder."));
        assert!(bare.contains("No uncommitted changes"));
    }

    #[test]
    fn reads_claude_codes_folder_names_and_transcripts() {
        assert_eq!(
            encode_path("/Users/me/ava/sessions/halden-pay/fix.refunds"),
            "-Users-me-ava-sessions-halden-pay-fix-refunds"
        );
        assert_eq!(encode_path("/Users/me/.orca/bots"), "-Users-me--orca-bots");
        let transcript = [
            r#"{"type":"user","message":{"content":"Do it"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Refund form done."},{"type":"tool_use","name":"Edit"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"You've hit your limit · resets 3pm"}]}}"#,
            "not json",
        ]
        .join("\n");
        assert_eq!(
            last_assistant_message(&transcript).as_deref(),
            Some("Refund form done.")
        );
    }
}
