//! Delegations: an agent (the lead) hands a bounded piece of work to a child agent on any provider (`claude`,
//! `claude:opus`, `codex`, `codex:gpt-5.5`, `opencode:<provider/model>`, `kilo`, or a team member), in a session of its own (a git worktree off the lead's
//! branch), headless (runs.rs) or in a terminal. Learned from T3 Code's "software factory": every delegation carries a
//! brief, and AVA, not the child, says whether it was met.
//!
//! The brief: OWNS (paths and globs the child may change), MUST NOT TOUCH, DONE MEANS (a shell command that must exit
//! 0) and RETURNS TO (who hears the result). AVA writes it into the child's prompt; when the child ends it lists the
//! files changed in the worktree against the commit it started from, checks them against OWNS and MUST NOT TOUCH,
//! runs DONE MEANS itself and keeps the exit code and the last lines. When that passes, an agent of the other family
//! (Claude for Codex's work, Codex for Claude's) reviews the diff, read-only; OpenCode's and Kilo's work is reviewed by
//! the same CLI on the same model, so a diff made on an internal LLM never goes to another provider. Asked for changes,
//! the child gets another round. Caps in settings.json (`team.maxReviewRounds`, `team.maxHandoffs`) stop agents handing work to each other
//! forever: past them the delegation waits in the inbox for the user. The result goes back to the lead as a team
//! message (kind `result`) and a comment on its task, and stays in `list_delegations`.
//!
//! Patterns are paths from the repository's root: `src/a.ts`, `src/lib` (the folder and all under it), `src/*.ts`,
//! `src/**/test_*.rs`. A pattern covers what it matches and everything under it. In a multi-repo session (a lead in one
//! gets a child over the same repositories) they are paths from the session's folder, `libs/core/**`, and each
//! repository is diffed against the commit it started at.

use crate::wsl::Command;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::board::{self, Caller};
use crate::bots::{self, LEAD, MessageKind, ORCHESTRATOR};
use crate::logging::LogErr;
use crate::projects::now;
use crate::runs::{self, Access, NewRun, Place, Run, RunSpec, RunStatus};
use crate::store::{Data, Store};

type Result<T> = std::result::Result<T, String>;

/// The event the page follows: a delegation, after each change.
pub const EVENT: &str = "delegations-changed";
/// settings.json: an agent of the other family reviews a child's work when its checks pass.
const CROSS_REVIEW: &str = "team.crossReview";
/// settings.json: rounds of fixes a reviewer may ask for before the user decides.
const MAX_REVIEW_ROUNDS: &str = "team.maxReviewRounds";
/// settings.json: agent-to-agent handoffs (a delegation, a delegation by a child, a fix round) without a human.
const MAX_HANDOFFS: &str = "team.maxHandoffs";
const DEFAULT_REVIEW_ROUNDS: u32 = 2;
const DEFAULT_HANDOFFS: u32 = 3;
/// How long DONE MEANS may run.
const DONE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// The last lines of DONE MEANS kept.
const TAIL_LINES: usize = 40;
/// What a diff may weigh in a reviewer's prompt.
const DIFF_CAP: usize = 150 * 1024;
/// What the child's last word may weigh in the record.
const RESULT_CAP: usize = 6 * 1024;
/// Finished delegations kept per project.
const KEPT: usize = 60;
/// How long a child runs when the lead says nothing.
const DEFAULT_TIMEOUT_MINUTES: u32 = 45;
const REVIEW_TIMEOUT_MINUTES: u32 = 20;

// ---------------------------------------------------------------------------------------------------------------
// The record

/// What the child must respect, and who hears how it went.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    /// Paths and globs the child may change.
    #[serde(default)]
    pub owns: Vec<String>,
    #[serde(default)]
    pub must_not_touch: Vec<String>,
    /// A shell command, run in the worktree, that must exit 0.
    #[serde(default)]
    pub done_means: String,
    /// `lead`, `orchestrator`, `you`, a member, or `task` (a comment on its task only).
    #[serde(default)]
    pub returns_to: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    /// A headless run (runs.rs): nobody watches it.
    #[default]
    Headless,
    /// An agent terminal in AVA, the user may look in and answer.
    Interactive,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// Its session is being made, or its run waits for its turn.
    #[default]
    Queued,
    Running,
    /// AVA checks the brief: the files changed, then DONE MEANS.
    Verifying,
    /// An agent of the other family reads the diff.
    Reviewing,
    /// The brief held (and the review, when there was one, approved).
    Passed,
    Failed,
    /// A cap was hit: the user decides (the inbox).
    NeedsYou,
    Cancelled,
}

impl Status {
    pub fn finished(self) -> bool {
        matches!(self, Self::Passed | Self::Failed | Self::Cancelled)
    }

    fn word(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Verifying => "verifying",
            Self::Reviewing => "in review",
            Self::Passed => "passed",
            Self::Failed => "failed",
            Self::NeedsYou => "waiting for the user",
            Self::Cancelled => "cancelled",
        }
    }
}

/// What AVA found when the child ended.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    /// Every file changed in the worktree since the child started, committed or not.
    #[serde(default)]
    pub changed: Vec<String>,
    /// Changed files no OWNS pattern covers.
    #[serde(default)]
    pub outside: Vec<String>,
    /// Changed files a MUST NOT TOUCH pattern covers.
    #[serde(default)]
    pub forbidden: Vec<String>,
    /// DONE MEANS's exit code; `None` when it did not run or was stopped.
    #[serde(default)]
    pub code: Option<i32>,
    /// Its last lines.
    #[serde(default)]
    pub tail: String,
    #[serde(default)]
    pub seconds: u64,
    #[serde(default)]
    pub passed: bool,
    #[serde(default)]
    pub at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Approve,
    Changes,
    /// The reviewer said neither: its words are attached, nothing is decided on them.
    Unclear,
}

/// A review of the child's work by an agent of the other family.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub agent: AgentKind,
    pub run_id: String,
    /// `None` while it runs.
    #[serde(default)]
    pub verdict: Option<Verdict>,
    #[serde(default)]
    pub summary: String,
    /// 1 for the first.
    pub round: u32,
    pub at: u64,
}

/// Another live delegation of the project whose OWNS meets this one's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overlap {
    pub delegation_id: String,
    pub title: String,
    /// `src/lib/** ↔ src/lib/api.ts`.
    pub pairs: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Delegation {
    pub id: String,
    pub project_id: String,
    pub title: String,
    /// What the child must do, Markdown, as the lead wrote it.
    pub prompt: String,
    pub brief: Brief,
    /// Who delegated: `lead`, `orchestrator`, a member's id, or `agent`.
    pub lead: String,
    /// The lead as people read it: "Lead", a bot's name, "Claude Code".
    pub lead_name: String,
    #[serde(default)]
    pub lead_agent: Option<AgentKind>,
    /// The branch the lead works on, when it said: its children nest under its session.
    #[serde(default)]
    pub lead_branch: Option<String>,
    /// The delegation whose child delegated this one.
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    /// As asked: `codex:gpt-5.5`, `Developer`.
    pub target: String,
    pub agent: AgentKind,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub member_id: Option<String>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub access: Access,
    /// The branch its session starts from; `None`, the project folder's.
    #[serde(default)]
    pub base: Option<String>,
    /// The commit its session started at: the checks diff against it.
    #[serde(default)]
    pub base_commit: Option<String>,
    /// In a multi-repo session, the commit each repository started at, by its folder in the session: the checks diff
    /// each against its own, and OWNS and MUST NOT TOUCH are paths from the session's folder (`libs/core/**`).
    #[serde(default)]
    pub base_commits: Vec<MemberBase>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    /// The child's runs, oldest first: the first, then a fix round each.
    #[serde(default)]
    pub run_ids: Vec<String>,
    #[serde(default)]
    pub status: Status,
    /// Why it failed, why it waits for the user, or a note on how it passed.
    #[serde(default)]
    pub reason: Option<String>,
    pub created_at: u64,
    #[serde(default)]
    pub started_at: Option<u64>,
    #[serde(default)]
    pub ended_at: Option<u64>,
    /// When it last started waiting for the user.
    #[serde(default)]
    pub paused_at: Option<u64>,
    #[serde(default)]
    pub check: Option<Check>,
    #[serde(default)]
    pub reviews: Vec<Review>,
    /// Agent-to-agent handoffs so far: 1 for a delegation, its parent's and one more for a child's, one more per fix
    /// round. Reset when the user lets it go on.
    #[serde(default)]
    pub handoffs: u32,
    /// Fix rounds after a review.
    #[serde(default)]
    pub rounds: u32,
    #[serde(default)]
    pub overlaps: Vec<Overlap>,
    /// The child's last word.
    #[serde(default)]
    pub result: Option<String>,
    #[serde(default)]
    pub timeout_minutes: Option<u32>,
}

impl Delegation {
    fn short(&self) -> &str {
        self.id.get(..8).unwrap_or(&self.id)
    }

    /// Where the checks diff: each repository's folder below the session's (empty for one repository), its worktree
    /// and the commit it started at.
    fn bases(&self) -> Vec<(String, PathBuf, String)> {
        let Some(path) = self.path.as_deref() else {
            return Vec::new();
        };
        if self.base_commits.is_empty() {
            let base = self.base_commit.clone().unwrap_or_else(|| "HEAD".into());
            return vec![(String::new(), PathBuf::from(path), base)];
        }
        self.base_commits
            .iter()
            .map(|m| (m.folder.clone(), Path::new(path).join(&m.folder), m.commit.clone()))
            .collect()
    }
}

/// A repository of a multi-repo delegation's session: its folder there and the commit it started at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberBase {
    pub folder: String,
    pub commit: String,
}

// ---------------------------------------------------------------------------------------------------------------
// Briefs

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Field {
    Owns,
    MustNot,
    Done,
    Returns,
}

/// `OWNS: …`, `- **MUST NOT TOUCH**: …`, `## Done means:`: the field a line opens, and what follows its colon.
fn heading(line: &str) -> Option<(Field, &str)> {
    let trimmed = line.trim().trim_start_matches(['-', '*', '#', '>', ' ']).trim();
    let (head, rest) = trimmed.split_once(':')?;
    let head = head
        .trim()
        .trim_matches('*')
        .trim()
        .to_ascii_uppercase()
        .replace(['_', '-'], " ");
    let field = match head.as_str() {
        "OWNS" | "OWN" | "OWNED" | "OWNED PATHS" => Field::Owns,
        "MUST NOT TOUCH" | "DO NOT TOUCH" | "DON'T TOUCH" | "DONT TOUCH" | "NOT TOUCH" => Field::MustNot,
        "DONE MEANS" | "DONE" | "DEFINITION OF DONE" => Field::Done,
        "RETURNS TO" | "RETURN TO" | "REPORTS TO" | "REPORT TO" => Field::Returns,
        _ => return None,
    };
    Some((field, rest.trim()))
}

/// A value without the backticks or quotes around it.
fn unquote(value: &str) -> &str {
    let value = value.trim();
    for (open, close) in [("`", "`"), ("\"", "\""), ("'", "'")] {
        if value.len() >= 2 && value.starts_with(open) && value.ends_with(close) {
            return value[open.len()..value.len() - close.len()].trim();
        }
    }
    value
}

/// The paths of a list item: split on commas and spaces, "none" and dashes dropped.
fn paths_of(value: &str) -> Vec<String> {
    value
        .split([',', ' ', '\t'])
        .map(unquote)
        .map(normalize)
        .filter(|p| !p.is_empty() && !matches!(p.to_ascii_lowercase().as_str(), "none" | "nothing" | "-" | "—" | "n/a"))
        .collect()
}

fn add(brief: &mut Brief, field: Field, value: &str) {
    let value = unquote(value);
    if value.is_empty() || value.starts_with("```") {
        return;
    }
    match field {
        Field::Owns => brief.owns.extend(paths_of(value)),
        Field::MustNot => brief.must_not_touch.extend(paths_of(value)),
        Field::Done if brief.done_means.is_empty() => value.clone_into(&mut brief.done_means),
        Field::Returns if brief.returns_to.is_empty() => value.clone_into(&mut brief.returns_to),
        Field::Done | Field::Returns => {}
    }
}

/// A brief written as text: a field per line (`OWNS: src/a, src/b/**`), lists on the line or as bullets under it, the
/// command of DONE MEANS on its line or the next (a code block's included). Anything else is left out.
pub(crate) fn parse_brief(text: &str) -> Brief {
    let mut brief = Brief::default();
    let mut current: Option<Field> = None;
    for line in text.lines() {
        if let Some((field, rest)) = heading(line) {
            current = Some(field);
            add(&mut brief, field, rest);
            continue;
        }
        let item = line.trim();
        if item.is_empty() || item.starts_with("```") {
            continue;
        }
        let bullet = item.starts_with(['-', '*', '•']);
        match current {
            Some(field @ (Field::Owns | Field::MustNot)) if bullet => {
                add(&mut brief, field, item.trim_start_matches(['-', '*', '•']));
            }
            Some(field @ (Field::Done | Field::Returns)) => {
                add(&mut brief, field, item.trim_start_matches(['-', '*', '•']))
            }
            // Prose under a list ends it.
            _ => current = None,
        }
    }
    brief
}

/// The brief of a `delegate_task` call: its text (`brief`), then each field given on its own, which wins.
pub(crate) fn brief_of(args: &Value) -> Result<Brief> {
    let mut brief = args
        .get("brief")
        .and_then(Value::as_str)
        .map(parse_brief)
        .unwrap_or_default();
    let list = |key: &str| -> Option<Vec<String>> {
        match args.get(key)? {
            Value::String(s) => Some(paths_of(s)),
            Value::Array(items) => Some(items.iter().filter_map(Value::as_str).flat_map(paths_of).collect()),
            _ => None,
        }
    };
    if let Some(owns) = list("owns") {
        brief.owns = owns;
    }
    if let Some(not) = list("must_not_touch") {
        brief.must_not_touch = not;
    }
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(unquote)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    if let Some(done) = text("done_means") {
        brief.done_means = done;
    }
    if let Some(to) = text("returns_to") {
        brief.returns_to = to;
    }
    brief.owns.dedup();
    brief.must_not_touch.dedup();
    if brief.owns.is_empty() {
        return Err(
            "A brief needs OWNS: the paths or globs the child may change (`owns`, e.g. [\"src/checkout/**\"]).".into(),
        );
    }
    if brief.done_means.trim().is_empty() {
        return Err(
            "A brief needs DONE MEANS: a shell command that must exit 0 in the child's worktree (`done_means`, e.g. \
             \"pnpm test checkout\")."
                .into(),
        );
    }
    Ok(brief)
}

// ---------------------------------------------------------------------------------------------------------------
// Paths and globs

/// A pattern or a path from the repository's root: no `./`, no leading or trailing `/`; `.` alone is everything.
pub(crate) fn normalize(pattern: &str) -> String {
    let mut p = pattern.trim().trim_matches('`').trim();
    while let Some(rest) = p.strip_prefix("./") {
        p = rest;
    }
    let p = p.trim_matches('/');
    if p.is_empty() || p == "." {
        return if pattern.trim().is_empty() {
            String::new()
        } else {
            "**".into()
        };
    }
    p.to_owned()
}

fn segments(path: &str) -> Vec<&str> {
    path.split('/').filter(|s| !s.is_empty() && *s != ".").collect()
}

fn wild(segment: &str) -> bool {
    segment.contains(['*', '?'])
}

/// One path segment against a pattern segment with `*` and `?`.
fn segment_matches(pattern: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pattern.chars().collect(), text.chars().collect());
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some((pi, ti));
            pi += 1;
        } else if let Some((s, mark)) = star {
            pi = s + 1;
            ti = mark + 1;
            star = Some((s, mark + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|c| *c == '*')
}

fn covers_segments(pattern: &[&str], path: &[&str]) -> bool {
    match pattern.split_first() {
        // The pattern matched a folder the path is in, or the path itself.
        None => true,
        Some((&"**", rest)) => (0..=path.len()).any(|i| covers_segments(rest, &path[i..])),
        Some((segment, rest)) => path
            .split_first()
            .is_some_and(|(first, tail)| segment_matches(segment, first) && covers_segments(rest, tail)),
    }
}

/// Whether `pattern` covers `path`: it matches it, or a folder it is in.
pub(crate) fn covers(pattern: &str, path: &str) -> bool {
    let (pattern, path) = (normalize(pattern), normalize(path));
    !pattern.is_empty() && covers_segments(&segments(&pattern), &segments(&path))
}

/// Whether some path could be covered by both patterns. When both segments are wildcards it says yes: two children
/// had better not guess.
pub(crate) fn overlap(a: &str, b: &str) -> bool {
    let (a, b) = (normalize(a), normalize(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let (a, b) = (segments(&a), segments(&b));
    for i in 0.. {
        let (Some(x), Some(y)) = (a.get(i), b.get(i)) else {
            // One is a folder the other is in.
            return true;
        };
        if *x == "**" || *y == "**" {
            return true;
        }
        let fits = match (wild(x), wild(y)) {
            (false, false) => x == y,
            (true, false) => segment_matches(x, y),
            (false, true) => segment_matches(y, x),
            (true, true) => true,
        };
        if !fits {
            return false;
        }
    }
    unreachable!("the loop returns")
}

/// The pairs of patterns of `a` and `b` that overlap, as `a ↔ b`.
pub(crate) fn overlapping(a: &[String], b: &[String]) -> Vec<String> {
    a.iter()
        .flat_map(|x| b.iter().filter(|y| overlap(x, y)).map(move |y| format!("{x} ↔ {y}")))
        .collect()
}

/// The changed files outside OWNS, and the ones in MUST NOT TOUCH.
pub(crate) fn verify_paths(changed: &[String], brief: &Brief) -> (Vec<String>, Vec<String>) {
    let outside = changed
        .iter()
        .filter(|path| !brief.owns.iter().any(|p| covers(p, path)))
        .cloned()
        .collect();
    let forbidden = changed
        .iter()
        .filter(|path| brief.must_not_touch.iter().any(|p| covers(p, path)))
        .cloned()
        .collect();
    (outside, forbidden)
}

// ---------------------------------------------------------------------------------------------------------------
// Who runs it

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Target {
    Agent {
        kind: AgentKind,
        model: Option<String>,
    },
    /// A team member or a bot, by name or id.
    Member(String),
}

/// `claude`, `claude:opus`, `codex`, `codex:gpt-5.5`, `opencode:internal/llm-1`, `kilo:kilo/kilo-auto/free`, or
/// anything else a member's name. The model is everything after the first colon (Kilo's ids may hold one too).
pub(crate) fn parse_target(text: &str) -> Target {
    let text = text.trim();
    let (head, model) = match text.split_once(':') {
        Some((head, model)) => (head.trim(), Some(model.trim())),
        None => (text, None),
    };
    let kind = match head.to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude code" => Some(AgentKind::Claude),
        "codex" => Some(AgentKind::Codex),
        "opencode" => Some(AgentKind::Opencode),
        "kilo" | "kilocode" | "kilo-code" | "kilo code" => Some(AgentKind::Kilo),
        _ => None,
    };
    match kind {
        Some(kind) => Target::Agent {
            kind,
            model: model.filter(|m| !m.is_empty()).map(str::to_owned),
        },
        None => Target::Member(text.to_owned()),
    }
}

/// The family that reviews another's work: Claude's by Codex, Codex's (and the rest's) by Claude. OpenCode and Kilo
/// review their own: their provider may be one of the user's own (an internal LLM), where the code must stay.
pub(crate) fn reviewer_for(kind: AgentKind) -> AgentKind {
    match kind {
        AgentKind::Claude => AgentKind::Codex,
        kind if kind.opencode_family() => kind,
        _ => AgentKind::Claude,
    }
}

/// The model a review runs on: the child's own when the reviewer is its CLI (OpenCode's `provider/model`), else the
/// reviewer's default.
fn reviewer_model(d: &Delegation) -> Option<String> {
    (reviewer_for(d.agent) == d.agent).then(|| d.model.clone()).flatten()
}

/// The verdict a review ends on: its last `VERDICT:` line.
pub(crate) fn parse_verdict(text: &str) -> Verdict {
    let Some(line) = text.lines().rev().find(|l| l.to_ascii_uppercase().contains("VERDICT")) else {
        return Verdict::Unclear;
    };
    let said = line
        .to_ascii_lowercase()
        .split_once("verdict")
        .map(|(_, rest)| rest.to_owned())
        .unwrap_or_default();
    if said.contains("change") || said.contains("reject") || said.contains("fix") {
        Verdict::Changes
    } else if said.contains("approve") || said.contains("lgtm") || said.contains("pass") {
        Verdict::Approve
    } else {
        Verdict::Unclear
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Caps

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Caps {
    pub cross_review: bool,
    pub max_rounds: u32,
    pub max_handoffs: u32,
}

impl Default for Caps {
    fn default() -> Self {
        Self {
            cross_review: true,
            max_rounds: DEFAULT_REVIEW_ROUNDS,
            max_handoffs: DEFAULT_HANDOFFS,
        }
    }
}

impl Caps {
    pub(crate) fn from_settings(values: &serde_json::Map<String, Value>) -> Self {
        let number = |key: &str, default: u32| {
            values
                .get(key)
                .and_then(Value::as_u64)
                .map_or(default, |n| u32::try_from(n.min(20)).unwrap_or(default))
        };
        Self {
            cross_review: values.get(CROSS_REVIEW).and_then(Value::as_bool).unwrap_or(true),
            max_rounds: number(MAX_REVIEW_ROUNDS, DEFAULT_REVIEW_ROUNDS),
            max_handoffs: number(MAX_HANDOFFS, DEFAULT_HANDOFFS).max(1),
        }
    }

    /// Why a delegation `handoffs` deep may not start without the user, if it may not.
    pub(crate) fn handoff_stop(&self, handoffs: u32) -> Option<String> {
        (handoffs > self.max_handoffs).then(|| {
            format!(
                "{handoffs} agent-to-agent handoffs without you, past the cap of {} (Settings › Sessions › \
                 Delegations): start it if it should go on.",
                self.max_handoffs
            )
        })
    }
}

fn caps(app: &AppHandle) -> Caps {
    app.try_state::<crate::user_settings::SettingsPath>()
        .map(|path| Caps::from_settings(&crate::user_settings::values(&path.0)))
        .unwrap_or_default()
}

/// What follows a review.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Next {
    Finish,
    /// Another round for the child, with the reviewer's findings.
    Fix,
    NeedsYou(String),
}

pub(crate) fn after_review(caps: &Caps, rounds: u32, handoffs: u32, verdict: Verdict) -> Next {
    match verdict {
        Verdict::Approve | Verdict::Unclear => Next::Finish,
        Verdict::Changes if rounds >= caps.max_rounds => Next::NeedsYou(format!(
            "The reviewer still asks for changes after {rounds} round{} of fixes, the cap: read its review and \
             decide.",
            if rounds == 1 { "" } else { "s" }
        )),
        Verdict::Changes => caps.handoff_stop(handoffs + 1).map_or(Next::Fix, Next::NeedsYou),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Stats

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total: usize,
    /// Queued, running, verifying or in review.
    pub live: usize,
    pub passed: usize,
    pub failed: usize,
    pub needs_you: usize,
    /// Passed out of passed and failed.
    pub done_rate: Option<f64>,
    /// From start to end, of the finished ones.
    pub median_seconds: Option<u64>,
}

pub(crate) fn stats(list: &[Delegation]) -> Stats {
    let count = |s: Status| list.iter().filter(|d| d.status == s).count();
    let (passed, failed) = (count(Status::Passed), count(Status::Failed));
    let mut times: Vec<u64> = list
        .iter()
        .filter(|d| matches!(d.status, Status::Passed | Status::Failed))
        .filter_map(|d| {
            let end = d.ended_at?;
            Some(end.saturating_sub(d.started_at.unwrap_or(d.created_at)) / 1000)
        })
        .collect();
    times.sort_unstable();
    let median = match times.len() {
        0 => None,
        n if n % 2 == 1 => Some(times[n / 2]),
        n => Some(times[n / 2 - 1].midpoint(times[n / 2])),
    };
    Stats {
        total: list.len(),
        live: list
            .iter()
            .filter(|d| !d.status.finished() && d.status != Status::NeedsYou)
            .count(),
        passed,
        failed,
        needs_you: count(Status::NeedsYou),
        done_rate: (passed + failed > 0).then(|| passed as f64 / (passed + failed) as f64),
        median_seconds: median,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Prompts

fn list_or(items: &[String], none: &str) -> String {
    if items.is_empty() {
        none.to_owned()
    } else {
        items.iter().map(|i| format!("`{i}`")).collect::<Vec<_>>().join(", ")
    }
}

fn brief_lines(d: &Delegation) -> String {
    format!(
        "- **OWNS**, the only paths you may change: {}\n- **MUST NOT TOUCH**: {}\n- **DONE MEANS**: `{}` exits 0 in \
         this worktree.\n- **RETURNS TO**: {}",
        list_or(&d.brief.owns, "nothing"),
        list_or(&d.brief.must_not_touch, "nothing besides what is outside OWNS"),
        d.brief.done_means,
        d.brief.returns_to,
    )
}

/// The child's prompt: the lead's words, then the brief and how AVA checks it.
pub(crate) fn child_prompt(d: &Delegation, task_key: Option<&str>) -> String {
    let base = d.base.as_deref().unwrap_or("the project's branch");
    let mut task = task_key
        .map(|key| format!("\n\nThis is for task {key} on the board: read it there (list_tasks) if you need more."))
        .unwrap_or_default();
    if !d.base_commits.is_empty() {
        let folders: Vec<String> = d.base_commits.iter().map(|m| format!("`{}`", m.folder)).collect();
        task.push_str(&format!(
            "\n\nThis is a multi-repo session: its folder holds one git worktree per repository ({}), all on the same \
             branch. OWNS and MUST NOT TOUCH are paths from this folder; commit in each repository you change.",
            folders.join(", ")
        ));
    }
    format!(
        "{}{task}\n\n---\n\nYou are a child agent AVA Code started for {}, in a session of your own: a git worktree on \
         branch `{}`, made from `{base}`. Work only in it.\n\n## Your brief\n\n{}\n\nWhen you stop, AVA checks with \
         git that every file you changed is inside OWNS and outside MUST NOT TOUCH, then runs DONE MEANS itself; an \
         agent of another model family may review your diff. Run DONE MEANS yourself before you stop. Commit your work \
         on this branch; do not push, open a pull request or touch another worktree. If the work needs a file outside \
         OWNS, stop and say so rather than working around it. End with a short summary: what you changed, what you \
         tested, what is left. AVA sends it to {}.",
        d.prompt.trim(),
        d.lead_name,
        d.branch.as_deref().unwrap_or("its own"),
        brief_lines(d),
        d.brief.returns_to,
    )
}

/// The child's prompt for a fix round: the reviewer's findings.
pub(crate) fn fix_prompt(d: &Delegation) -> String {
    let review = d.reviews.last();
    let short = |c: &str| c.get(..12).unwrap_or(c).to_owned();
    // A multi-repo session: each repository's changes, in its own folder.
    let diff = if d.base_commits.is_empty() {
        format!(
            "git diff {}",
            d.base_commit.as_deref().map_or_else(|| "HEAD".to_owned(), short)
        )
    } else {
        d.base_commits
            .iter()
            .map(|m| format!("git diff {} in `{}`", short(&m.commit), m.folder))
            .collect::<Vec<_>>()
            .join(", ")
    };
    format!(
        "You worked on this in this worktree already; your changes are here ({diff}).\n\n## The task\n\n{}\n\n## \
         Your brief\n\n{}\n\n## What the reviewer ({}) asks\n\n{}\n\nFix what it found, within OWNS, run DONE MEANS, \
         commit, and end with a short summary of what you changed.",
        d.prompt.trim(),
        brief_lines(d),
        review.map_or("another agent", |r| r.agent.name()),
        review.map_or("", |r| r.summary.trim()),
    )
}

/// The reviewer's prompt: the task, the brief, what AVA found, and the diff.
pub(crate) fn review_prompt(d: &Delegation, diff: &str) -> String {
    let check = d.check.as_ref();
    format!(
        "You review another agent's work in AVA Code, as a second pair of eyes from another model family. Change no \
         file.\n\n## The task it was given\n\n{}\n\n## Its brief\n\n{}\n\nAVA checked: {} files changed, all inside \
         OWNS; DONE MEANS passed.\n\n## Its changes (git diff against where it started)\n\n```diff\n{diff}\n```\n\n\
         Look for bugs, requirements missed, risky changes and missing tests; read the files in this folder when the \
         diff is not enough. List your findings, most important first, each with its file and line, briefly. End \
         with one last line, exactly `VERDICT: approve` when it can go to the user as it is, or `VERDICT: changes` \
         when the author must fix something first.",
        d.prompt.trim(),
        brief_lines(d),
        check.map_or(0, |c| c.changed.len()),
    )
}

/// What the lead hears when a delegation ends.
pub(crate) fn report_body(d: &Delegation) -> String {
    let mut out = format!(
        "Delegation “{}” {} ({}, branch `{}`).",
        d.title,
        d.status.word(),
        d.target,
        d.branch.as_deref().unwrap_or("none")
    );
    if let Some(check) = &d.check {
        let files = match check.changed.len() {
            1 => "1 file".to_owned(),
            n => format!("{n} files"),
        };
        out.push_str(&format!("\n\n- Files: {files} changed"));
        if check.outside.is_empty() && check.forbidden.is_empty() {
            out.push_str(", all inside OWNS.");
        } else {
            if !check.outside.is_empty() {
                out.push_str(&format!("; outside OWNS: {}", list_or(&check.outside, "")));
            }
            if !check.forbidden.is_empty() {
                out.push_str(&format!("; in MUST NOT TOUCH: {}", list_or(&check.forbidden, "")));
            }
            out.push('.');
        }
        let verdict = match check.code {
            Some(0) => format!("passed in {} s", check.seconds),
            Some(code) => format!("failed, exit code {code}"),
            None => "did not finish".into(),
        };
        out.push_str(&format!("\n- DONE MEANS `{}`: {verdict}.", d.brief.done_means));
        if check.code != Some(0) && !check.tail.trim().is_empty() {
            let tail: Vec<&str> = check.tail.lines().collect();
            let last = tail[tail.len().saturating_sub(15)..].join("\n");
            out.push_str(&format!("\n\n```\n{last}\n```"));
        }
    }
    if let Some(review) = d.reviews.last().filter(|r| r.verdict.is_some()) {
        let verdict = match review.verdict {
            Some(Verdict::Approve) => "approves",
            Some(Verdict::Changes) => "asks for changes",
            _ => "gave no clear verdict",
        };
        let first = review
            .summary
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.to_ascii_uppercase().starts_with("VERDICT"))
            .unwrap_or_default();
        out.push_str(&format!("\n- Review by {}: {verdict}. {first}", review.agent.name()));
    }
    if let Some(reason) = &d.reason {
        out.push_str(&format!("\n- {reason}"));
    }
    if let Some(result) = d.result.as_deref().filter(|r| !r.trim().is_empty()) {
        let said: String = result.chars().take(1500).collect();
        let quoted: Vec<String> = said.lines().map(|l| format!("> {l}")).collect();
        out.push_str(&format!("\n\nIts last word:\n\n{}", quoted.join("\n")));
    }
    if let Some(path) = &d.path {
        out.push_str(&format!("\n\nIts worktree: `{path}`."));
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// Git and DONE MEANS

/// The files changed in `dir` since `base`, committed or not, untracked ones included.
fn changed_files(dir: &Path, base: &str) -> Result<Vec<String>> {
    let tracked = crate::sessions::git(dir, &["diff", "--name-only", "--no-renames", base])?;
    let untracked = crate::sessions::git(dir, &["ls-files", "--others", "--exclude-standard"])?;
    let mut all: Vec<String> = tracked
        .lines()
        .chain(untracked.lines())
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect();
    all.sort();
    all.dedup();
    Ok(all)
}

/// `file` below `folder`, a repository's folder in a multi-repo session (none for one repository).
fn below(folder: &str, file: &str) -> String {
    if folder.is_empty() {
        file.to_owned()
    } else {
        format!("{folder}/{file}")
    }
}

/// The diffs of every repository of the delegation's session, each under its folder's name in a multi-repo one.
fn diffs(d: &Delegation) -> String {
    let bases = d.bases();
    if let [(folder, tree, base)] = bases.as_slice()
        && folder.is_empty()
    {
        return diff_text(tree, base);
    }
    bases
        .iter()
        .map(|(folder, tree, base)| format!("# {folder}\n\n{}", diff_text(tree, base)))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The diff a reviewer reads: tracked changes, then new files whole, capped.
fn diff_text(dir: &Path, base: &str) -> String {
    let mut out = crate::sessions::git(dir, &["diff", base]).unwrap_or_default();
    let untracked = crate::sessions::git(dir, &["ls-files", "--others", "--exclude-standard"]).unwrap_or_default();
    for file in untracked.lines().filter(|l| !l.trim().is_empty()) {
        if out.len() > DIFF_CAP {
            break;
        }
        let text = std::fs::read_to_string(dir.join(file)).unwrap_or_else(|_| "(binary or unreadable)".into());
        out.push_str(&format!("\n--- /dev/null\n+++ b/{file} (new file)\n"));
        for line in text.lines() {
            out.push('+');
            out.push_str(line);
            out.push('\n');
        }
    }
    if out.len() > DIFF_CAP {
        let cut = (0..=DIFF_CAP).rev().find(|&i| out.is_char_boundary(i)).unwrap_or(0);
        out.truncate(cut);
        out.push_str("\n… (cut: read the rest in the files)");
    }
    out
}

/// The last `n` lines of a text.
pub(crate) fn tail(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Runs DONE MEANS in `dir`: its exit code (`None` when stopped at the timeout), its last lines, its seconds.
fn run_done(dir: &Path, command: &str, timeout: Duration) -> (Option<i32>, String, u64) {
    let started = Instant::now();
    let mut process = Command::new("/bin/sh");
    process
        .arg("-c")
        .arg(format!("exec 2>&1\n{command}"))
        .current_dir(dir)
        .env("PATH", crate::agents::program_path())
        .env("CI", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut process, 0);
    let mut child = match process.spawn() {
        Ok(child) => child,
        Err(e) => return (None, format!("The command did not start: {e}"), 0),
    };
    let lines = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let reader = child.stdout.take().map(|out| {
        let lines = lines.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(std::result::Result::ok) {
                let mut lines = lines.lock().unwrap_or_else(|e| e.into_inner());
                if lines.len() == TAIL_LINES {
                    lines.pop_front();
                }
                lines.push_back(line);
            }
        })
    });
    let timed_out = AtomicBool::new(false);
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if started.elapsed() > timeout => {
                timed_out.store(true, Ordering::Relaxed);
                #[cfg(unix)]
                if let Ok(pid) = i32::try_from(child.id()) {
                    // SAFETY: signals the process group DONE MEANS leads (made with `process_group(0)`).
                    unsafe { libc::kill(-pid, libc::SIGKILL) };
                }
                #[cfg(windows)]
                crate::wsl::kill_tree(child.id());
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => break None,
        }
    };
    if let Some(reader) = reader {
        let _ = reader.join();
    }
    let mut text: Vec<String> = lines
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .cloned()
        .collect();
    if timed_out.load(Ordering::Relaxed) {
        text.push(format!("(stopped after {} minutes)", timeout.as_secs() / 60));
    }
    (code, text.join("\n"), started.elapsed().as_secs())
}

/// The brief checked in the child's worktree.
fn check_now(d: &Delegation) -> Check {
    let Some(dir) = d.path.as_deref().map(PathBuf::from) else {
        return Check {
            tail: "The child has no worktree.".into(),
            at: now(),
            ..Check::default()
        };
    };
    // Each repository's changes, from the session's folder.
    let mut changed = Vec::new();
    for (folder, tree, base) in d.bases() {
        match changed_files(&tree, &base) {
            Ok(files) => changed.extend(files.into_iter().map(|f| below(&folder, &f))),
            Err(e) => {
                return Check {
                    tail: format!("git could not list the changes: {e}"),
                    at: now(),
                    ..Check::default()
                };
            }
        }
    }
    let (outside, forbidden) = verify_paths(&changed, &d.brief);
    let (code, tail, seconds) = run_done(&dir, &d.brief.done_means, DONE_TIMEOUT);
    Check {
        passed: outside.is_empty() && forbidden.is_empty() && code == Some(0),
        changed,
        outside,
        forbidden,
        code,
        tail,
        seconds,
        at: now(),
    }
}

/// Why a check failed, in a line.
fn check_reason(check: &Check) -> String {
    let mut why = Vec::new();
    if !check.outside.is_empty() {
        why.push(format!("{} file(s) changed outside OWNS", check.outside.len()));
    }
    if !check.forbidden.is_empty() {
        why.push(format!("{} file(s) in MUST NOT TOUCH changed", check.forbidden.len()));
    }
    match check.code {
        Some(0) => {}
        Some(code) => why.push(format!("DONE MEANS exited {code}")),
        None => why.push("DONE MEANS did not finish".into()),
    }
    if why.is_empty() {
        "The checks failed.".into()
    } else {
        let mut line = why.join("; ");
        if let Some(first) = line.get(..1) {
            line = first.to_ascii_uppercase() + &line[1..];
        }
        format!("{line}.")
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Doing it

/// Asks the UI to open a delegation's child in a terminal, or to close it (`stop`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Open {
    pub id: String,
    pub workspace: String,
    pub agent: AgentKind,
    pub model: Option<String>,
    pub access: Access,
    pub prompt: String,
    pub title: String,
}

fn get(store: &Store, id: &str) -> Option<Delegation> {
    store.read(|d| d.delegations.iter().find(|x| x.id == id).cloned())
}

/// Applies `change` to the delegation and tells the page.
fn update(app: &AppHandle, id: &str, change: impl FnOnce(&mut Delegation)) -> Option<Delegation> {
    let store = app.state::<Store>();
    let saved = store
        .write(|d| {
            let found = d
                .delegations
                .iter_mut()
                .find(|x| x.id == id)
                .ok_or("This delegation is gone.")?;
            change(found);
            Ok(found.clone())
        })
        .map_err(|e| eprintln!("ava: could not save a delegation: {e}"))
        .ok()?;
    let _ = app.emit(EVENT, &saved);
    Some(saved)
}

/// The finished delegations past the newest `KEPT` of their project: their ids.
fn overflow(list: &[Delegation]) -> Vec<String> {
    let mut seen: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut out = Vec::new();
    for d in list.iter().rev().filter(|d| d.status.finished()) {
        let count = seen.entry(d.project_id.as_str()).or_default();
        *count += 1;
        if *count > KEPT {
            out.push(d.id.clone());
        }
    }
    out
}

/// The live delegation whose child works on `branch` in the project: the caller is that child.
fn child_on<'a>(data: &'a Data, project_id: &str, branch: Option<&str>) -> Option<&'a Delegation> {
    let branch = branch?;
    data.delegations
        .iter()
        .find(|d| d.project_id == project_id && d.branch.as_deref() == Some(branch) && !d.status.finished())
}

/// The delegation whose child's worktree holds `cwd`: a question it asks is the lead's too.
pub(crate) fn child_at<'a>(data: &'a Data, cwd: &str) -> Option<&'a Delegation> {
    data.delegations.iter().filter(|d| !d.status.finished()).find(|d| {
        d.path
            .as_deref()
            .is_some_and(|p| cwd == p || cwd.strip_prefix(p).is_some_and(|rest| rest.starts_with('/')))
    })
}

/// The name a delegator goes by.
fn lead_name(data: &Data, caller: &Caller, project: &crate::store::Project) -> String {
    if caller.lead() {
        return "Lead".into();
    }
    if caller.orchestrator() {
        return "Orchestrator".into();
    }
    if let Some(member) = caller.member_id() {
        return bots::display_name(data, project, member);
    }
    caller
        .agent
        .as_deref()
        .and_then(|a| serde_json::from_value::<AgentKind>(Value::String(a.to_owned())).ok())
        .map_or_else(|| "An agent".into(), |k| k.name().to_owned())
}

/// A word when the caller hands work to a member that is not under it on the team's chart (one of its reports, or
/// theirs), while it has reports: a hint, never a refusal.
fn not_a_report(d: &Data, caller: &Caller, delegation: &Delegation) -> Option<String> {
    let member = delegation.member_id.as_deref()?;
    let p = d.projects.iter().find(|p| p.id == delegation.project_id)?;
    let me = crate::org_chart::caller_node(caller);
    let reports = p.team.chart.reports_of(&me);
    if reports.is_empty() || p.team.chart.under(&me).contains(&member) {
        return None;
    }
    let names: Vec<String> = reports.iter().map(|r| crate::org_chart::node_name(d, p, r)).collect();
    Some(format!(
        " Note: on the team's chart, {} is not under you; your reports are {}.",
        crate::org_chart::node_name(d, p, member),
        names.join(", ")
    ))
}

/// `delegate_task`.
fn delegate(app: &AppHandle, caller: &Caller, args: &Value) -> Result<String> {
    let store = app.state::<Store>();
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    let mut brief = brief_of(args)?;
    let prompt = text("prompt").ok_or("Say what the child must do (`prompt`).")?;
    let title: String = text("title")
        .unwrap_or_else(|| {
            prompt
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("Delegation")
                .to_owned()
        })
        .trim_start_matches('#')
        .trim()
        .chars()
        .take(90)
        .collect();
    let target_text = text("agent").unwrap_or_else(|| caller.agent.clone().unwrap_or_else(|| "claude".into()));
    let target = parse_target(&target_text);
    let mode = match text("mode").as_deref() {
        Some("interactive" | "terminal") => Mode::Interactive,
        None | Some("headless") => Mode::Headless,
        Some(other) => return Err(format!("No mode is called {other}: headless or interactive.")),
    };
    let caps = caps(app);
    let delegation = store.write(|d| {
        let key = text("project")
            .or_else(|| caller.project.clone())
            .ok_or("Say which project (list_projects).")?;
        let index = board::position(&d.projects, &key)?;
        board::check_member(d, caller)?;
        if caller.member_id().is_some() {
            return Err("Team members do not start child agents: ask the lead (send_message).".into());
        }
        let p = &d.projects[index];
        if !board::may_write(d, caller, &p.id) {
            return Err(format!("The user does not let you start agents in {}.", p.name));
        }
        if p.path.is_none() {
            return Err(format!(
                "{} has no folder on this Mac: the user chooses one in AVA first.",
                p.name
            ));
        }
        let (agent, model, member_id, access) = match &target {
            Target::Agent { kind, model } => (*kind, model.clone(), None, Access::Full),
            Target::Member(key) => {
                let member = bots::find_member(d, p, key).ok_or_else(|| {
                    format!(
                        "{key} is neither claude, codex, opencode, kilo (with :model) nor a member of {}'s team: see list_team.",
                        p.name
                    )
                })?;
                if !member.enabled {
                    return Err(format!("{key} is disabled in this team."));
                }
                let bot = bots::bot(d, p, &member.bot_id);
                let access = match member.autonomy {
                    bots::Autonomy::Full => Access::Full,
                    _ => Access::Edit,
                };
                let runtime = bots::runtime(p, member, bot);
                (
                    runtime,
                    bots::model(p, member, bot, runtime),
                    Some(member.id.clone()),
                    access,
                )
            }
        };
        if !agent.headless() {
            return Err(format!(
                "{} cannot be delegated to: pick claude, codex, opencode or kilo.",
                agent.name()
            ));
        }
        let access = match text("access").as_deref() {
            Some("edit") => Access::Edit,
            Some("full") => Access::Full,
            _ => access,
        };
        let task_id = match text("task_id") {
            Some(given) => Some(crate::tasks::task_id(p, &given).ok_or("No task has this id or key.")?),
            None => None,
        };
        let lead = crate::workforce::sender(caller);
        if brief.returns_to.trim().is_empty() {
            brief.returns_to = if caller.orchestrator() { ORCHESTRATOR } else { LEAD }.to_owned();
        }
        if brief.returns_to != "task" {
            brief.returns_to = bots::recipient(d, p, &brief.returns_to)?;
        } else if task_id.is_none() {
            return Err("RETURNS TO task needs a task (`task_id`).".into());
        }
        let parent = child_on(d, &p.id, caller.branch.as_deref());
        let handoffs = parent.map_or(1, |x| x.handoffs + 1);
        let overlaps: Vec<Overlap> = d
            .delegations
            .iter()
            .filter(|x| x.project_id == p.id && !x.status.finished())
            .filter_map(|x| {
                let pairs = overlapping(&brief.owns, &x.brief.owns);
                (!pairs.is_empty()).then(|| Overlap {
                    delegation_id: x.id.clone(),
                    title: x.title.clone(),
                    pairs,
                })
            })
            .collect();
        let stop = caps.handoff_stop(handoffs);
        let at = now();
        let delegation = Delegation {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: p.id.clone(),
            title,
            prompt,
            brief,
            lead,
            lead_name: lead_name(d, caller, p),
            lead_agent: caller
                .agent
                .as_deref()
                .and_then(|a| serde_json::from_value(Value::String(a.to_owned())).ok()),
            lead_branch: caller.branch.clone(),
            parent_id: parent.map(|x| x.id.clone()),
            task_id,
            target: target_text.clone(),
            agent,
            model,
            member_id,
            mode,
            access,
            base: text("base").or_else(|| caller.branch.clone()),
            base_commit: None,
            base_commits: Vec::new(),
            branch: None,
            path: None,
            run_ids: Vec::new(),
            status: if stop.is_some() {
                Status::NeedsYou
            } else {
                Status::Queued
            },
            reason: stop,
            created_at: at,
            started_at: None,
            ended_at: None,
            paused_at: None,
            check: None,
            reviews: Vec::new(),
            handoffs,
            rounds: 0,
            overlaps,
            result: None,
            timeout_minutes: args
                .get("timeout_minutes")
                .and_then(Value::as_u64)
                .and_then(|m| u32::try_from(m.clamp(1, 240)).ok()),
        };
        let mut delegation = delegation;
        if delegation.status == Status::NeedsYou {
            delegation.paused_at = Some(at);
        }
        d.delegations.push(delegation.clone());
        let dropped = overflow(&d.delegations);
        d.delegations.retain(|x| !dropped.contains(&x.id));
        Ok(delegation)
    })?;
    let _ = app.emit(EVENT, &delegation);
    let mut out = format!(
        "Delegation {} “{}”: {} on {}, {}, in a new session off `{}`.",
        delegation.short(),
        delegation.title,
        delegation.target,
        delegation.agent.name(),
        match delegation.mode {
            Mode::Headless => "headless",
            Mode::Interactive => "in a terminal in AVA",
        },
        delegation.base.as_deref().unwrap_or("the project's branch"),
    );
    if let Some(note) = store.read(|d| not_a_report(d, caller, &delegation)) {
        out.push_str(&note);
    }
    if let Some(reason) = &delegation.reason {
        out.push_str(&format!(" Not started: {reason} It is in the user's inbox."));
    } else {
        launch(app, &delegation.id);
        out.push_str(&format!(
            " It runs on its own. When it ends, AVA checks the files it changed against OWNS and MUST NOT TOUCH, runs \
             `{}`{}, and sends the result to {} (a message of kind result{}). Follow it with list_delegations.",
            delegation.brief.done_means,
            if caps.cross_review {
                format!(", has {} review the diff", reviewer_for(delegation.agent).name())
            } else {
                String::new()
            },
            delegation.brief.returns_to,
            if delegation.task_id.is_some() {
                ", and a comment on its task"
            } else {
                ""
            },
        ));
    }
    for o in &delegation.overlaps {
        out.push_str(&format!(
            "\n\nWarning: its OWNS overlaps live delegation {} “{}”: {}. Two children may change the same files: \
             narrow one, or cancel_delegation.",
            o.delegation_id.get(..8).unwrap_or(&o.delegation_id),
            o.title,
            o.pairs.join(", ")
        ));
    }
    Ok(out)
}

/// Makes the child's session (once) and starts its run, in a thread: git and the agent take time.
fn launch(app: &AppHandle, id: &str) {
    let (app, id) = (app.clone(), id.to_owned());
    std::thread::spawn(move || {
        if let Err(error) = launch_now(&app, &id) {
            finish(&app, &id, Status::Failed, Some(error));
        }
    });
}

fn launch_now(app: &AppHandle, id: &str) -> Result<()> {
    let store = app.state::<Store>();
    let d = get(&store, id).ok_or("This delegation is gone.")?;
    if d.status.finished() {
        return Ok(());
    }
    let (path, branch) = match (&d.path, &d.branch) {
        (Some(path), Some(branch)) => (path.clone(), branch.clone()),
        _ => {
            let session = crate::sessions::session_for_delegation(
                &store,
                &d.project_id,
                &d.title,
                d.task_id.as_deref(),
                d.agent,
                d.base.clone(),
                d.member_id.clone(),
            )?;
            let head =
                |dir: &str| crate::sessions::git(Path::new(dir), &["rev-parse", "HEAD"]).map(|c| c.trim().to_owned());
            // A multi-repo session: the commit each repository started at.
            let (commit, commits) = if session.members.is_empty() {
                (Some(head(&session.path)?), Vec::new())
            } else {
                let mut commits = Vec::new();
                for (folder, tree) in &session.members {
                    commits.push(MemberBase {
                        folder: folder.clone(),
                        commit: head(tree)?,
                    });
                }
                (None, commits)
            };
            update(app, id, |x| {
                x.path = Some(session.path.clone());
                x.branch = Some(session.branch.clone());
                x.base = Some(session.base.clone());
                x.base_commit = commit;
                x.base_commits = commits;
            });
            (session.path, session.branch)
        }
    };
    let d = get(&store, id).ok_or("This delegation is gone.")?;
    if d.status.finished() {
        return Ok(());
    }
    let task_key = store.read(|data| {
        let p = data.projects.iter().find(|p| p.id == d.project_id)?;
        let t = p.tasks.iter().find(|t| Some(&t.id) == d.task_id.as_ref())?;
        Some(crate::tasks::key_of(p, t))
    });
    let prompt = if d.rounds == 0 {
        child_prompt(&d, task_key.as_deref())
    } else {
        fix_prompt(&d)
    };
    match d.mode {
        Mode::Interactive => {
            let open = Open {
                id: d.id.clone(),
                workspace: path,
                agent: d.agent,
                model: d.model.clone(),
                access: d.access,
                prompt,
                title: d.title.clone(),
            };
            emit_terminal(app, &d, crate::workforce::RunAction::Start, open);
            update(app, id, |x| {
                x.status = Status::Running;
                x.started_at.get_or_insert_with(now);
            });
        }
        Mode::Headless => {
            let run = runs::start(
                app,
                NewRun {
                    project_id: Some(d.project_id.clone()),
                    automation_id: None,
                    task_id: d.task_id.clone(),
                    title: if d.rounds == 0 {
                        d.title.clone()
                    } else {
                        format!("{} (fix {})", d.title, d.rounds)
                    },
                    spec: RunSpec {
                        agent: d.agent,
                        account: None,
                        model: d.model.clone(),
                        effort: None,
                        place: Place::Session,
                        fallback: false,
                        resume_on_reset: false,
                        access: d.access,
                        prompt,
                        timeout_minutes: Some(d.timeout_minutes.unwrap_or(DEFAULT_TIMEOUT_MINUTES)),
                        retries: 0,
                        max_turns: None,
                        max_budget_usd: None,
                    },
                    folder: Some(PathBuf::from(&path)),
                    branch: Some(branch),
                    member_id: d.member_id.clone(),
                    delegation_id: Some(d.id.clone()),
                    review: false,
                },
            )?;
            update(app, id, |x| {
                x.run_ids.push(run.id);
                x.status = Status::Running;
                x.started_at.get_or_insert_with(now);
            });
        }
    }
    Ok(())
}

fn emit_terminal(app: &AppHandle, d: &Delegation, action: crate::workforce::RunAction, open: Open) {
    let _ = app.emit(
        crate::workforce::MEMBER_RUN_EVENT,
        crate::workforce::MemberRun {
            project_id: d.project_id.clone(),
            member_id: d.member_id.clone().unwrap_or_default(),
            task_id: None,
            action,
            by: d.lead_name.clone(),
            unless_running: false,
            delegation: Some(open),
        },
    );
}

/// A run ended (runs.rs): the child's, or its review.
pub(crate) fn run_finished(app: &AppHandle, run: &Run) {
    let Some(id) = run.delegation_id.clone() else {
        return;
    };
    let (app, run) = (app.clone(), run.clone());
    std::thread::spawn(move || {
        if run.review {
            reviewed(&app, &id, &run);
        } else {
            child_ended(&app, &id, Some(&run));
        }
    });
}

/// An agent ended in a folder (events.rs): an interactive child's terminal closed.
pub(crate) fn agent_ended(app: &AppHandle, cwd: &str) {
    let store = app.state::<Store>();
    let found = store.read(|d| {
        child_at(d, cwd)
            .filter(|x| x.mode == Mode::Interactive && x.status == Status::Running)
            .map(|x| x.id.clone())
    });
    if let Some(id) = found {
        let app = app.clone();
        std::thread::spawn(move || child_ended(&app, &id, None));
    }
}

/// The child stopped: AVA checks the brief, then has the work reviewed.
fn child_ended(app: &AppHandle, id: &str, run: Option<&Run>) {
    let store = app.state::<Store>();
    let Some(d) = get(&store, id) else { return };
    if d.status.finished() || d.status == Status::NeedsYou {
        return;
    }
    if let Some(run) = run {
        if run.status == RunStatus::Cancelled {
            finish(app, id, Status::Cancelled, Some("Its run was cancelled.".into()));
            return;
        }
        let said = run
            .result
            .as_deref()
            .map(|r| r.chars().take(RESULT_CAP).collect::<String>());
        update(app, id, |x| x.result = said);
    }
    let Some(d) = update(app, id, |x| x.status = Status::Verifying) else {
        return;
    };
    let check = check_now(&d);
    let Some(d) = update(app, id, |x| x.check = Some(check.clone())) else {
        return;
    };
    if d.status.finished() {
        return;
    }
    if let Some(run) = run.filter(|r| r.status != RunStatus::Done) {
        let why = run
            .error
            .clone()
            .unwrap_or_else(|| format!("Its run ended {}.", run_word(run.status)));
        finish(app, id, Status::Failed, Some(why));
        return;
    }
    if !check.passed {
        finish(app, id, Status::Failed, Some(check_reason(&check)));
        return;
    }
    if !caps(app).cross_review {
        finish(app, id, Status::Passed, None);
        return;
    }
    start_review(app, &d);
}

fn run_word(status: RunStatus) -> &'static str {
    match status {
        RunStatus::TimedOut => "at its timeout",
        RunStatus::Failed => "failed",
        RunStatus::Cancelled => "cancelled",
        _ => "early",
    }
}

fn start_review(app: &AppHandle, d: &Delegation) {
    let reviewer = reviewer_for(d.agent);
    if crate::agents::find_command(reviewer).is_none() {
        let note = format!("Not reviewed: {} is not installed on this Mac.", reviewer.name());
        finish(app, &d.id, Status::Passed, Some(note));
        return;
    }
    let Some(path) = d
        .path
        .as_deref()
        .filter(|_| d.base_commit.is_some() || !d.base_commits.is_empty())
    else {
        finish(app, &d.id, Status::Passed, Some("Not reviewed: no worktree.".into()));
        return;
    };
    let diff = diffs(d);
    let started = runs::start(
        app,
        NewRun {
            project_id: Some(d.project_id.clone()),
            automation_id: None,
            task_id: d.task_id.clone(),
            title: format!("Review: {}", d.title),
            spec: RunSpec {
                agent: reviewer,
                account: None,
                model: reviewer_model(d),
                effort: None,
                place: Place::Session,
                fallback: false,
                resume_on_reset: false,
                access: Access::ReadOnly,
                prompt: review_prompt(d, &diff),
                timeout_minutes: Some(REVIEW_TIMEOUT_MINUTES),
                retries: 0,
                max_turns: None,
                max_budget_usd: None,
            },
            folder: Some(PathBuf::from(path)),
            branch: d.branch.clone(),
            member_id: None,
            delegation_id: Some(d.id.clone()),
            review: true,
        },
    );
    match started {
        Ok(run) => {
            let round = d.reviews.len() as u32 + 1;
            update(app, &d.id, |x| {
                x.status = Status::Reviewing;
                x.reviews.push(Review {
                    agent: reviewer,
                    run_id: run.id,
                    verdict: None,
                    summary: String::new(),
                    round,
                    at: now(),
                });
            });
        }
        Err(e) => finish(app, &d.id, Status::Passed, Some(format!("Not reviewed: {e}"))),
    }
}

/// The review ended: its verdict decides what follows.
fn reviewed(app: &AppHandle, id: &str, run: &Run) {
    let store = app.state::<Store>();
    let Some(d) = get(&store, id) else { return };
    if d.status != Status::Reviewing {
        return;
    }
    let verdict = match run.status {
        RunStatus::Done => parse_verdict(run.result.as_deref().unwrap_or_default()),
        _ => Verdict::Unclear,
    };
    let summary = run.result.clone().or_else(|| run.error.clone()).unwrap_or_default();
    let Some(d) = update(app, id, |x| {
        if let Some(review) = x.reviews.iter_mut().rev().find(|r| r.run_id == run.id) {
            review.verdict = Some(verdict);
            review.summary = summary.chars().take(RESULT_CAP).collect();
        }
    }) else {
        return;
    };
    match after_review(&caps(app), d.rounds, d.handoffs, verdict) {
        Next::Finish => {
            let note = (verdict == Verdict::Unclear).then(|| match run.status {
                RunStatus::Done => "The review gave no clear verdict: read it.".to_owned(),
                _ => format!("The review {}: not reviewed.", run_word(run.status)),
            });
            finish(app, id, Status::Passed, note);
        }
        Next::Fix => {
            update(app, id, |x| {
                x.rounds += 1;
                x.handoffs += 1;
                x.status = Status::Queued;
            });
            launch(app, id);
        }
        Next::NeedsYou(reason) => needs_you(app, id, reason),
    }
}

/// A cap was hit: the delegation waits in the inbox, and its lead hears why.
fn needs_you(app: &AppHandle, id: &str, reason: String) {
    let Some(d) = update(app, id, |x| {
        x.status = Status::NeedsYou;
        x.reason = Some(reason.clone());
        x.paused_at = Some(now());
    }) else {
        return;
    };
    tell(
        app,
        &d,
        MessageKind::Message,
        &format!("Delegation “{}” waits for the user: {reason}", d.title),
    );
}

/// The end: recorded, and the result sent where the brief says.
fn finish(app: &AppHandle, id: &str, status: Status, note: Option<String>) {
    let mut done = false;
    let Some(d) = update(app, id, |x| {
        if x.status.finished() {
            return;
        }
        done = true;
        x.status = status;
        x.ended_at = Some(now());
        if note.is_some() {
            x.reason = note;
        }
    }) else {
        return;
    };
    if !done {
        return;
    }
    tell(app, &d, MessageKind::Result, &report_body(&d));
}

/// A message to whom the brief returns to, from the child, and a comment on its task.
fn tell(app: &AppHandle, d: &Delegation, kind: MessageKind, body: &str) {
    let store = app.state::<Store>();
    let from = d.member_id.clone().unwrap_or_else(|| crate::tasks::AGENT.to_owned());
    let author = format!("{}/{}", crate::tasks::AGENT, d.agent.slug());
    let posted = store.write(|data| {
        let message = if d.brief.returns_to == "task" {
            None
        } else {
            Some(bots::post(
                data,
                &d.project_id,
                &from,
                &d.brief.returns_to,
                kind,
                d.task_id.clone(),
                body,
            )?)
        };
        let project = match (&d.task_id, kind) {
            (Some(task_id), MessageKind::Result) => {
                let p = crate::projects::find(data, &d.project_id)?;
                crate::tasks::comment(p, task_id, body, &author)?;
                Some(p.clone())
            }
            _ => None,
        };
        Ok((message, project))
    });
    match posted {
        Ok((message, project)) => {
            if let Some(message) = message {
                bots::told(app, &message);
            }
            if let Some(project) = project {
                let _ = app.emit("project-changed", &project);
            }
        }
        Err(e) => eprintln!("ava: could not report delegation {}: {e}", d.id),
    }
}

/// Cancels a delegation, its runs and terminal, and its own children's.
pub(crate) fn cancel(app: &AppHandle, id: &str, why: &str) {
    let Some(d) = get(&app.state::<Store>(), id) else {
        return;
    };
    if d.status.finished() {
        return;
    }
    finish(app, id, Status::Cancelled, Some(why.to_owned()));
    for run in d.run_ids.iter().chain(d.reviews.iter().map(|r| &r.run_id)) {
        let _ = runs::cancel_run(app.clone(), run.clone());
    }
    if d.mode == Mode::Interactive
        && let Some(path) = &d.path
    {
        let open = Open {
            id: d.id.clone(),
            workspace: path.clone(),
            agent: d.agent,
            model: None,
            access: d.access,
            prompt: String::new(),
            title: d.title.clone(),
        };
        emit_terminal(app, &d, crate::workforce::RunAction::Stop, open);
    }
    let children: Vec<String> = app.state::<Store>().read(|data| {
        data.delegations
            .iter()
            .filter(|x| x.parent_id.as_deref() == Some(id) && !x.status.finished())
            .map(|x| x.id.clone())
            .collect()
    });
    for child in children {
        cancel(app, &child, "Its lead was stopped.");
    }
}

/// Cancels the live delegations `lead` started in the project: stopping a lead stops its children.
pub(crate) fn cancel_led_by(app: &AppHandle, project_id: &str, lead: &str, why: &str) {
    let ids: Vec<String> = app.state::<Store>().read(|d| {
        d.delegations
            .iter()
            .filter(|x| x.project_id == project_id && x.lead == lead && !x.status.finished())
            .map(|x| x.id.clone())
            .collect()
    });
    for id in ids {
        cancel(app, &id, why);
    }
}

/// Delegations AVA was carrying out when it quit: nothing follows them anymore.
pub(crate) fn recover(store: &Store) {
    let stale = store.read(|d| {
        d.delegations
            .iter()
            .any(|x| !x.status.finished() && x.status != Status::NeedsYou)
    });
    if stale {
        store
            .write(|d| {
                for x in d
                    .delegations
                    .iter_mut()
                    .filter(|x| !x.status.finished() && x.status != Status::NeedsYou)
                {
                    x.status = Status::Failed;
                    x.ended_at = Some(now());
                    x.reason = Some("AVA quit while it ran.".into());
                }
                Ok(())
            })
            .log_err("could not end the delegations left from before");
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The boards' MCP tools

pub fn tools() -> Vec<Value> {
    let project = json!({ "type": "string", "description": "The project's id or name; yours when left out." });
    let paths = |what: &str| {
        json!({
            "type": "array",
            "items": { "type": "string" },
            "description": what,
        })
    };
    vec![
        json!({
            "name": "delegate_task",
            "description": "Starts a child agent on a bounded piece of code, now, in a session of its own (a git \
                worktree on a new branch off yours, or `base`), and returns at once with its delegation id. The child \
                runs headless (or in a terminal in AVA, `mode: interactive`) on `agent`: `claude`, `claude:opus`, \
                `codex`, `codex:gpt-5.5`, or a team member's name: your reports on the team's org chart first (whoami \
                `reports`, list_team `yourReport`). Every delegation carries a brief: OWNS (`owns`, \
                the paths and globs it may change, from the repository's root: `src/checkout/**`, `src/lib/api.ts`), \
                MUST NOT TOUCH (`must_not_touch`), DONE MEANS (`done_means`, a shell command that must exit 0 in its \
                worktree, such as `pnpm test checkout`) and RETURNS TO (`returns_to`: lead, orchestrator, you, a \
                member, or task; the lead by default, the orchestrator for an orchestrator). When the child ends, AVA checks with git that every changed file is \
                inside OWNS and outside MUST NOT TOUCH, runs DONE MEANS itself, has an agent of the other family \
                (Claude for Codex, Codex for Claude) review the diff when the user leaves that on, and sends you the \
                result as a message of kind result (get_messages), a comment on its task, and in list_delegations. \
                Give each child one clear outcome and paths no other live child owns: AVA warns about overlaps. Past \
                the user's caps (review rounds, handoffs between agents) it waits in the user's inbox.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "prompt": { "type": "string", "description": "Markdown: what the child must do and why, with what it needs to know. It starts with nothing else." },
                    "title": { "type": "string", "description": "A few words; the prompt's first line when left out." },
                    "agent": { "type": "string", "description": "claude, claude:<model>, codex, codex:<model>, opencode:<provider/model>, kilo:<provider/model>, or a team member's name (your reports first); your own agent when left out." },
                    "owns": paths("OWNS: the paths and globs the child may change."),
                    "must_not_touch": paths("MUST NOT TOUCH: paths and globs it must leave alone, even inside OWNS."),
                    "done_means": { "type": "string", "description": "DONE MEANS: a shell command, run in the child's worktree, that must exit 0." },
                    "returns_to": { "type": "string", "description": "RETURNS TO: lead, orchestrator, you, a member, or task (a comment on task_id only)." },
                    "brief": { "type": "string", "description": "The brief as text instead, a field per line: `OWNS: a, b` / `MUST NOT TOUCH: c` / `DONE MEANS: cmd` / `RETURNS TO: lead`. Fields given on their own win." },
                    "task_id": { "type": "string", "description": "The task it works on (id or key): the result is commented there." },
                    "base": { "type": "string", "description": "The branch its worktree starts from; yours (or the project folder's) when left out." },
                    "mode": { "type": "string", "enum": ["headless", "interactive"], "description": "headless by default." },
                    "access": { "type": "string", "enum": ["edit", "full"], "description": "full (runs commands without asking, in its worktree) by default; a member's autonomy otherwise." },
                    "timeout_minutes": { "type": "integer", "description": "45 by default." },
                },
                "required": ["prompt"],
            },
        }),
        json!({
            "name": "list_delegations",
            "description": "Your delegations and how they went: status (queued, running, verifying, reviewing, \
                passed, failed, needsYou, cancelled), the brief, AVA's checks (files changed, outside OWNS, in MUST \
                NOT TOUCH, DONE MEANS's exit code and last lines), the review's verdict, the child's last word, its \
                branch and worktree, and overlaps with other children. Newest first.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "all": { "type": "boolean", "description": "Everyone's delegations in the project, not only yours." },
                    "live": { "type": "boolean", "description": "Only the ones not finished." },
                },
            },
        }),
        json!({
            "name": "cancel_delegation",
            "description": "Stops a delegation: its child's run or terminal, its review, and the delegations its \
                child started. Its worktree stays.",
            "inputSchema": {
                "type": "object",
                "properties": { "delegation_id": { "type": "string", "description": "Its id, or the first 8 characters of it." } },
                "required": ["delegation_id"],
            },
        }),
    ]
}

/// One of the delegations' tools; `None` when `name` is not one.
pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Option<Result<String>> {
    Some(match name {
        "delegate_task" => delegate(app, caller, args),
        "list_delegations" => list_for(app, caller, args),
        "cancel_delegation" => {
            let key = args
                .get("delegation_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let store = app.state::<Store>();
            let found = store.read(|d| -> Result<String> {
                let x = d
                    .delegations
                    .iter()
                    .find(|x| !key.is_empty() && (x.id == key || x.id.starts_with(&key)))
                    .ok_or("No delegation has this id: see list_delegations.")?;
                board::check_member(d, caller)?;
                if caller.member_id().is_some() || !board::may_write(d, caller, &x.project_id) {
                    return Err("You may not stop this delegation.".into());
                }
                Ok(x.id.clone())
            });
            found.map(|id| {
                cancel(app, &id, "Cancelled by its lead.");
                "Cancelled; its worktree stays.".to_owned()
            })
        }
        _ => return None,
    })
}

fn list_for(app: &AppHandle, caller: &Caller, args: &Value) -> Result<String> {
    let store = app.state::<Store>();
    let all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
    let live = args.get("live").and_then(Value::as_bool).unwrap_or(false);
    let me = crate::workforce::sender(caller);
    store.read(|d| {
        let project = match args
            .get("project")
            .and_then(Value::as_str)
            .filter(|p| !p.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| caller.project.clone())
        {
            Some(key) => Some(d.projects[board::position(&d.projects, &key)?].id.clone()),
            None => None,
        };
        let list: Vec<Value> = d
            .delegations
            .iter()
            .rev()
            .filter(|x| project.as_ref().is_none_or(|p| &x.project_id == p))
            .filter(|x| all || x.lead == me)
            .filter(|x| !live || !x.status.finished())
            .map(summary)
            .collect();
        Ok(json!(list).to_string())
    })
}

/// A delegation as an agent reads it.
fn summary(d: &Delegation) -> Value {
    json!({
        "id": d.id,
        "title": d.title,
        "agent": d.target,
        "status": d.status,
        "reason": d.reason,
        "brief": d.brief,
        "task_id": d.task_id,
        "branch": d.branch,
        "worktree": d.path,
        "base": d.base,
        "check": d.check.as_ref().map(|c| json!({
            "passed": c.passed,
            "changed": c.changed,
            "outside_owns": c.outside,
            "in_must_not_touch": c.forbidden,
            "done_means_exit": c.code,
            "done_means_tail": tail(&c.tail, 15),
            "seconds": c.seconds,
        })),
        "review": d.reviews.last().map(|r| json!({
            "by": r.agent.name(),
            "verdict": r.verdict,
            "summary": r.summary.chars().take(2000).collect::<String>(),
            "round": r.round,
        })),
        "result": d.result.as_deref().map(|r| r.chars().take(2000).collect::<String>()),
        "overlaps": d.overlaps,
        "handoffs": d.handoffs,
        "created_at": d.created_at,
        "ended_at": d.ended_at,
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationsView {
    /// Newest first.
    pub delegations: Vec<Delegation>,
    pub stats: Stats,
}

/// A project's delegations (every one's for `None`) and their numbers.
#[tauri::command]
pub fn list_delegations(store: State<'_, Store>, project_id: Option<String>) -> DelegationsView {
    let delegations: Vec<Delegation> = store.read(|d| {
        d.delegations
            .iter()
            .rev()
            .filter(|x| project_id.as_ref().is_none_or(|p| &x.project_id == p))
            .cloned()
            .collect()
    });
    DelegationsView {
        stats: stats(&delegations),
        delegations,
    }
}

#[tauri::command]
pub fn cancel_delegation(app: AppHandle, id: String) -> Result<()> {
    let live = get(&app.state::<Store>(), &id).ok_or("This delegation is gone.")?;
    if live.status.finished() {
        return Err("This delegation has ended already.".into());
    }
    cancel(&app, &id, "Cancelled by you.");
    Ok(())
}

/// Checks an interactive child's work now, without waiting for its terminal to close.
#[tauri::command]
pub fn verify_delegation(app: AppHandle, id: String) -> Result<()> {
    let d = get(&app.state::<Store>(), &id).ok_or("This delegation is gone.")?;
    if d.status != Status::Running || d.mode != Mode::Interactive {
        return Err("Only a child working in a terminal is checked by hand.".into());
    }
    std::thread::spawn(move || child_ended(&app, &id, None));
    Ok(())
}

/// The user lets a delegation that hit a cap go on: one not started starts, the counter of handoffs back at zero; one
/// whose reviewer still asks for changes is accepted as it is.
#[tauri::command]
pub fn approve_delegation(app: AppHandle, id: String) -> Result<()> {
    let d = get(&app.state::<Store>(), &id).ok_or("This delegation is gone.")?;
    if d.status != Status::NeedsYou {
        return Err("This delegation does not wait for you.".into());
    }
    let started = !d.run_ids.is_empty() || (d.mode == Mode::Interactive && d.started_at.is_some());
    if started && d.reviews.last().is_some_and(|r| r.verdict == Some(Verdict::Changes)) {
        finish(
            &app,
            &id,
            Status::Passed,
            Some("Accepted by you after its review.".into()),
        );
        return Ok(());
    }
    update(&app, &id, |x| {
        x.status = Status::Queued;
        x.handoffs = 0;
        x.reason = None;
        x.paused_at = None;
        if started {
            x.rounds += 1;
        }
    });
    launch(&app, &id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_brief_written_as_text() {
        let brief = parse_brief(
            "Some context first.\n\n**OWNS**: `src/checkout/**`, src/lib/api.ts\n- tests/checkout\n\
             MUST NOT TOUCH: src-tauri/**\nDONE MEANS:\n```\npnpm test checkout\n```\nRETURNS TO: lead\n\nThanks!",
        );
        assert_eq!(brief.owns, ["src/checkout/**", "src/lib/api.ts", "tests/checkout"]);
        assert_eq!(brief.must_not_touch, ["src-tauri/**"]);
        assert_eq!(brief.done_means, "pnpm test checkout");
        assert_eq!(brief.returns_to, "lead");
        let one_line =
            parse_brief("- OWNS: ./docs/, README.md\n- DONE MEANS: `pnpm format:check`\n- MUST NOT TOUCH: none");
        assert_eq!(one_line.owns, ["docs", "README.md"]);
        assert!(one_line.must_not_touch.is_empty());
        assert_eq!(one_line.done_means, "pnpm format:check", "a colon in the command stays");
        // Prose after a list is not a path.
        let prose = parse_brief("OWNS: src/a\nThe rest is explained below.\n- not a path");
        assert_eq!(prose.owns, ["src/a"]);
    }

    #[test]
    fn fields_given_on_their_own_win_and_a_brief_needs_owns_and_done_means() {
        let brief = brief_of(&json!({
            "brief": "OWNS: src/a\nDONE MEANS: make test",
            "owns": ["src/b/**", "src/c.ts"],
            "returns_to": "you",
        }))
        .unwrap();
        assert_eq!(brief.owns, ["src/b/**", "src/c.ts"]);
        assert_eq!(brief.done_means, "make test");
        assert_eq!(brief.returns_to, "you");
        assert!(brief_of(&json!({ "done_means": "true" })).unwrap_err().contains("OWNS"));
        assert!(brief_of(&json!({ "owns": "src" })).unwrap_err().contains("DONE MEANS"));
    }

    #[test]
    fn patterns_cover_paths_and_what_is_under_them() {
        assert!(covers("src/lib", "src/lib/api.ts"));
        assert!(covers("src/lib/", "src/lib"));
        assert!(!covers("src/lib", "src/library.ts"));
        assert!(covers("src/*.ts", "src/a.ts"));
        assert!(!covers("src/*.ts", "src/a.tsx"));
        assert!(
            covers("src/*", "src/deep/er/x.rs"),
            "a folder a star matches covers what is in it"
        );
        assert!(covers("src/**/test_*.rs", "src/a/b/test_one.rs"));
        assert!(covers("src/**/test_*.rs", "src/test_root.rs"));
        assert!(!covers("src/**/test_*.rs", "src/a/one.rs"));
        assert!(covers("**", "anything/at/all"));
        assert!(covers(".", "README.md"));
        assert!(covers("src/?.ts", "src/a.ts") && !covers("src/?.ts", "src/ab.ts"));
        assert!(!covers("*.md", "docs/a.md"), "patterns start at the root");
        assert!(covers("**/*.md", "docs/a.md"));
    }

    #[test]
    fn finds_overlapping_ownership() {
        assert!(overlap("src/lib", "src/lib/api.ts"));
        assert!(overlap("src/lib/api.ts", "src/lib/**"));
        assert!(!overlap("src/lib", "src/components"));
        assert!(overlap("src/*.ts", "src/a.ts"));
        assert!(!overlap("src/*.ts", "src/a.rs"));
        assert!(overlap("src/**", "src/x/y.ts"));
        assert!(!overlap("src/**", "docs/x"));
        assert!(!overlap("apps/web/**", "apps/api/**"));
        assert!(overlap("apps/*/src", "apps/web/src/main.ts"));
        assert!(overlap("**/*.test.ts", "src/a.ts"), "both wild: said to overlap");
        let pairs = overlapping(
            &["src/checkout/**".into(), "docs".into()],
            &["src/checkout/Pay.tsx".into(), "src/cart".into()],
        );
        assert_eq!(pairs, ["src/checkout/** ↔ src/checkout/Pay.tsx"]);
    }

    #[test]
    fn checks_the_diff_against_the_brief() {
        let brief = Brief {
            owns: vec!["src/checkout/**".into(), "tests/checkout".into()],
            must_not_touch: vec!["src/checkout/legacy".into()],
            done_means: "true".into(),
            returns_to: "lead".into(),
        };
        let changed: Vec<String> = [
            "src/checkout/Pay.tsx",
            "tests/checkout/pay.test.ts",
            "src/checkout/legacy/old.ts",
            "package.json",
        ]
        .map(String::from)
        .to_vec();
        let (outside, forbidden) = verify_paths(&changed, &brief);
        assert_eq!(outside, ["package.json"]);
        assert_eq!(forbidden, ["src/checkout/legacy/old.ts"]);
        let (outside, forbidden) = verify_paths(&changed[..2], &brief);
        assert!(outside.is_empty() && forbidden.is_empty());
    }

    #[test]
    fn reads_targets_and_pairs_families() {
        assert_eq!(
            parse_target("claude"),
            Target::Agent {
                kind: AgentKind::Claude,
                model: None
            }
        );
        assert_eq!(
            parse_target("codex:gpt-5.5"),
            Target::Agent {
                kind: AgentKind::Codex,
                model: Some("gpt-5.5".into())
            }
        );
        assert_eq!(
            parse_target(" Claude:opus "),
            Target::Agent {
                kind: AgentKind::Claude,
                model: Some("opus".into())
            }
        );
        assert_eq!(parse_target("Developer"), Target::Member("Developer".into()));
        assert_eq!(reviewer_for(AgentKind::Claude), AgentKind::Codex);
        assert_eq!(reviewer_for(AgentKind::Codex), AgentKind::Claude);
        // An internal LLM's work stays with it.
        assert_eq!(reviewer_for(AgentKind::Opencode), AgentKind::Opencode);
        assert_eq!(reviewer_for(AgentKind::Kilo), AgentKind::Kilo);
        assert_eq!(
            parse_target("opencode:internal/llm-1"),
            Target::Agent {
                kind: AgentKind::Opencode,
                model: Some("internal/llm-1".into())
            }
        );
        assert_eq!(
            parse_target("kilo:kilo/~deepseek/deepseek-flash-latest:tee"),
            Target::Agent {
                kind: AgentKind::Kilo,
                model: Some("kilo/~deepseek/deepseek-flash-latest:tee".into())
            }
        );
        assert_eq!(parse_verdict("- a bug\n\nVERDICT: approve"), Verdict::Approve);
        assert_eq!(parse_verdict("**Verdict:** changes"), Verdict::Changes);
        assert_eq!(parse_verdict("Looks fine to me."), Verdict::Unclear);
    }

    #[test]
    fn caps_stop_endless_rounds_and_handoffs() {
        let caps = Caps::default();
        assert_eq!(caps, Caps::from_settings(&serde_json::Map::new()));
        assert_eq!(after_review(&caps, 0, 1, Verdict::Approve), Next::Finish);
        assert_eq!(after_review(&caps, 0, 1, Verdict::Unclear), Next::Finish);
        assert_eq!(after_review(&caps, 0, 1, Verdict::Changes), Next::Fix);
        assert!(matches!(after_review(&caps, 2, 2, Verdict::Changes), Next::NeedsYou(r) if r.contains("2 rounds")));
        // A third handoff is allowed, a fourth is not.
        assert_eq!(after_review(&caps, 1, 2, Verdict::Changes), Next::Fix);
        assert!(matches!(after_review(&caps, 1, 3, Verdict::Changes), Next::NeedsYou(r) if r.contains("handoffs")));
        assert!(caps.handoff_stop(3).is_none() && caps.handoff_stop(4).is_some());
        let values = json!({ "team.crossReview": false, "team.maxReviewRounds": 0, "team.maxHandoffs": 0 });
        let strict = Caps::from_settings(values.as_object().unwrap());
        assert!(!strict.cross_review);
        assert_eq!(
            strict.max_handoffs, 1,
            "one handoff is the least: the delegation itself"
        );
        assert!(matches!(
            after_review(&strict, 0, 1, Verdict::Changes),
            Next::NeedsYou(_)
        ));
    }

    fn delegation(id: &str, status: Status, started: u64, ended: Option<u64>) -> Delegation {
        Delegation {
            id: id.into(),
            project_id: "p".into(),
            title: id.into(),
            prompt: "Do it.".into(),
            brief: Brief {
                owns: vec!["src".into()],
                must_not_touch: Vec::new(),
                done_means: "true".into(),
                returns_to: "lead".into(),
            },
            lead: LEAD.into(),
            lead_name: "Lead".into(),
            lead_agent: None,
            lead_branch: None,
            parent_id: None,
            task_id: None,
            target: "codex".into(),
            agent: AgentKind::Codex,
            model: None,
            member_id: None,
            mode: Mode::Headless,
            access: Access::Full,
            base: Some("main".into()),
            base_commit: Some("abc".into()),
            base_commits: Vec::new(),
            branch: Some(id.into()),
            path: Some(format!("/s/{id}")),
            run_ids: Vec::new(),
            status,
            reason: None,
            created_at: started,
            started_at: Some(started),
            ended_at: ended,
            paused_at: None,
            check: None,
            reviews: Vec::new(),
            handoffs: 1,
            rounds: 0,
            overlaps: Vec::new(),
            result: None,
            timeout_minutes: None,
        }
    }

    #[test]
    fn delegating_outside_one_s_line_on_the_chart_only_adds_a_note() {
        let mut d = Data::default();
        let mut p: crate::store::Project = serde_json::from_value(json!({
            "id": "p", "name": "p", "createdAt": 0, "services": [],
            "team": { "bots": [], "members": [], "chart": { "links": [
                { "report": "orchestrator", "manager": "you" },
                { "report": "dev", "manager": "orchestrator" },
                { "report": "pay", "manager": "dev" },
                { "report": "qa", "manager": "orchestrator" }
            ] } }
        }))
        .unwrap();
        p.id = "p".into();
        d.projects.push(p);
        let to = |member: &str| Delegation {
            member_id: Some(member.into()),
            ..delegation("a", Status::Running, 0, None)
        };
        let caller = |member: &str| Caller {
            project: Some("p".into()),
            member: Some(member.into()),
            ..Default::default()
        };
        // Anyone under the caller, however deep: no note. You are above everyone.
        assert!(not_a_report(&d, &caller(ORCHESTRATOR), &to("pay")).is_none());
        assert!(not_a_report(&d, &Caller::default(), &to("qa")).is_none());
        // Outside its line: a note, and the delegation still goes.
        let note = not_a_report(&d, &caller("dev"), &to("qa")).unwrap();
        assert!(note.contains("is not under you"), "{note}");
        // No reports at all: nothing to say.
        assert!(not_a_report(&d, &caller("qa"), &to("dev")).is_none());
    }

    #[test]
    fn counts_the_done_rate_and_the_median_time() {
        let list = vec![
            delegation("a", Status::Passed, 0, Some(60_000)),
            delegation("b", Status::Passed, 0, Some(180_000)),
            delegation("c", Status::Failed, 0, Some(600_000)),
            delegation("d", Status::Running, 0, None),
            delegation("e", Status::NeedsYou, 0, None),
            delegation("f", Status::Cancelled, 0, Some(1_000)),
        ];
        let s = stats(&list);
        assert_eq!((s.total, s.live, s.passed, s.failed, s.needs_you), (6, 1, 2, 1, 1));
        assert!((s.done_rate.unwrap() - 2.0 / 3.0).abs() < 1e-9);
        assert_eq!(s.median_seconds, Some(180));
        assert_eq!(stats(&[]).done_rate, None);
    }

    #[test]
    fn the_child_is_told_its_brief_and_the_lead_its_result() {
        let mut d = delegation("abcdef0123", Status::Failed, 0, Some(1));
        d.lead_name = "Lead".into();
        let prompt = child_prompt(&d, Some("STO-4"));
        assert!(prompt.starts_with("Do it."));
        assert!(prompt.contains("STO-4") && prompt.contains("`src`") && prompt.contains("`true` exits 0"));
        d.check = Some(Check {
            changed: vec!["src/a.ts".into(), "package.json".into()],
            outside: vec!["package.json".into()],
            code: Some(1),
            tail: "FAIL src/a.test.ts\n1 failed".into(),
            ..Check::default()
        });
        let body = report_body(&d);
        assert!(body.contains("failed") && body.contains("outside OWNS: `package.json`"));
        assert!(body.contains("exit code 1") && body.contains("1 failed"));
        assert_eq!(tail("a\nb\nc", 2), "b\nc");
        assert_eq!(
            check_reason(d.check.as_ref().unwrap()),
            "1 file(s) changed outside OWNS; DONE MEANS exited 1."
        );
    }

    #[test]
    fn runs_done_means_and_keeps_its_last_lines() {
        let dir = std::env::temp_dir();
        let (code, tail, _) = run_done(&dir, "echo one; echo two >&2; exit 3", Duration::from_secs(10));
        assert_eq!(code, Some(3));
        assert_eq!(tail, "one\ntwo");
        let (code, _, _) = run_done(&dir, "true", Duration::from_secs(10));
        assert_eq!(code, Some(0));
        let (code, tail, _) = run_done(&dir, "sleep 5", Duration::from_millis(300));
        assert_eq!(code, None);
        assert!(tail.contains("stopped"));
    }

    #[test]
    fn checks_a_multi_repo_child_from_its_folder() {
        let sample = crate::session_groups::tests::Sample::new();
        let made = crate::session_groups::make(
            &sample.parent(),
            Some(sample.work().as_path()),
            "Split",
            &sample.picks(&["core", "api"]),
            "g",
        )
        .unwrap();
        let mut d = delegation("d", Status::Running, 1, None);
        d.path = Some(made.path.to_string_lossy().into_owned());
        d.base_commit = None;
        d.base_commits = made
            .members
            .iter()
            .map(|m| MemberBase {
                folder: m.name.clone(),
                commit: crate::sessions::git(Path::new(&m.path), &["rev-parse", "HEAD"])
                    .unwrap()
                    .trim()
                    .to_owned(),
            })
            .collect();
        d.brief = Brief {
            owns: vec!["libs/core/**".into()],
            must_not_touch: Vec::new(),
            done_means: "true".into(),
            returns_to: "lead".into(),
        };
        std::fs::write(Path::new(&made.members[0].path).join("auth.ts"), "x").unwrap();
        let check = check_now(&d);
        assert_eq!(check.changed, ["libs/core/auth.ts"]);
        assert!(check.passed, "{check:?}");
        std::fs::write(Path::new(&made.members[1].path).join("main.py"), "x").unwrap();
        let check = check_now(&d);
        assert_eq!(check.outside, ["api/main.py"]);
        assert!(!check.passed);
        let diff = diffs(&d);
        assert!(diff.contains("# libs/core") && diff.contains("# api") && diff.contains("auth.ts"));
        assert!(child_prompt(&d, None).contains("multi-repo session"));
        assert!(fix_prompt(&d).contains("in `libs/core`"), "{}", fix_prompt(&d));
    }

    #[test]
    fn lists_changes_in_a_worktree_against_where_it_started() {
        let dir = std::env::temp_dir().join(format!("ava-delegation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let git = |args: &[&str]| crate::sessions::git(&dir, args).unwrap();
        git(&["init", "-q"]);
        git(&["config", "user.email", "t@t"]);
        git(&["config", "user.name", "t"]);
        std::fs::write(dir.join("src/a.ts"), "a").unwrap();
        std::fs::write(dir.join("README.md"), "r").unwrap();
        git(&["add", "."]);
        git(&["commit", "-qm", "one"]);
        let base = git(&["rev-parse", "HEAD"]).trim().to_owned();
        std::fs::write(dir.join("src/a.ts"), "b").unwrap();
        git(&["commit", "-qam", "two"]);
        std::fs::write(dir.join("README.md"), "changed, not committed").unwrap();
        std::fs::write(dir.join("src/new.ts"), "new").unwrap();
        let changed = changed_files(&dir, &base).unwrap();
        assert_eq!(changed, ["README.md", "src/a.ts", "src/new.ts"]);
        let brief = Brief {
            owns: vec!["src".into()],
            ..Brief::default()
        };
        assert_eq!(verify_paths(&changed, &brief).0, ["README.md"]);
        let diff = diff_text(&dir, &base);
        assert!(diff.contains("+b") && diff.contains("+++ b/src/new.ts (new file)"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
