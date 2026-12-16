//! The CI loop: the checks of the pull requests agents work on, and what happens when they fail.
//!
//! What is watched: the GitHub pull request linked to a task at work (in progress, in testing, in review, waiting for
//! merge), and the open pull request of a live session's branch (an agent reported from its folder in the last day, or
//! its task is at work). One `gh pr view` per pull request gives its head and its checks (GitHub Actions and the other
//! statuses); `gh` signs in by itself, AVA keeps no token. A GitLab merge request linked to a task is read through
//! `glab api` (the merge request, then its head pipeline's jobs).
//!
//! A failing check is read once (its annotations on GitHub, its `failure_reason` on GitLab) to tell the code failing
//! from the CI that could not run (billing, spending limit, account locked, no runner, cancelled): a pull request red
//! only for those (`PullCi::infra`) starts no automation and is never sent to an agent to fix.
//!
//! Polled cheaply: pending checks every 30 seconds, settled ones from 2 minutes doubling to 15 while nothing changes, a
//! branch without a pull request every 10 minutes. While AVA is not in front, only the projects with a "When CI fails"
//! automation are polled, every 5 minutes at least.
//!
//! Kept in `Data::ci` (this Mac's, not the shared board's), written only when something changed. Checks turning red on
//! a head commit become an inbox item (inbox.rs) and start the "When CI fails" automations, at most
//! `MAX_FIXES_PER_HEAD` times per commit and `MAX_FIXES_IN_A_ROW` times until the checks pass, so an agent that cannot
//! fix it does not loop. Fix it sends the failing step's log to the agent: its terminal when one is open (the UI's), else
//! a headless run on the pull request's branch.

use crate::wsl::Command;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agents::AgentKind;
use crate::logging::LogErr;
use crate::projects::now;
use crate::runs::{self, Access, NewRun, Place, RunSpec};
use crate::store::{Data, Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The event the page follows when checks change.
pub const EVENT: &str = "ci-changed";
/// Automatic fixes of one head commit.
pub const MAX_FIXES_PER_HEAD: usize = 3;
/// Automatic fixes of a pull request until its checks pass.
pub const MAX_FIXES_IN_A_ROW: usize = 5;
/// The lines of a failing step's log the agent gets.
pub const LOG_LINES: usize = 150;
/// The failing checks whose logs are read, at most.
const LOGS_READ: usize = 2;

const PENDING_EVERY: Duration = Duration::from_secs(30);
const SETTLED_FIRST: Duration = Duration::from_secs(2 * 60);
const SETTLED_LONGEST: Duration = Duration::from_secs(15 * 60);
const NO_PULL_EVERY: Duration = Duration::from_secs(10 * 60);
const ERROR_EVERY: Duration = Duration::from_secs(15 * 60);
const BACKGROUND_SHORTEST: Duration = Duration::from_secs(5 * 60);
/// How often the poller looks at what is due.
const TICK: Duration = Duration::from_secs(10);
/// A session an agent reported from within this is live.
const LIVE_WINDOW: u64 = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------
// What is kept

/// A check's state, or a pull request's (`None` when it has no check yet; never `Skipped`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    #[default]
    None,
    Pending,
    Passing,
    Failing,
    /// Neutral, skipped, cancelled or stale: it counts neither way.
    Skipped,
}

/// One check of a pull request: a GitHub Actions job, or a commit status (Vercel, Netlify…).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    /// The workflow of a GitHub Actions job.
    #[serde(default)]
    pub workflow: Option<String>,
    pub state: CheckState,
    /// GitHub's word once it ended: `failure`, `timed_out`, `success`…
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
    /// What was read of it once it failed: its annotation (GitHub) or its failure reason (GitLab). `None` until read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diagnosis: Option<Diagnosis>,
}

/// Why a check failed when it is not the code's fault: the CI itself could not run it. No agent can fix that.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Infra {
    /// Billing, a spending limit, CI minutes used up, the account locked or blocked.
    Billing,
    /// No runner took the job, or it lost its runner.
    Runner,
    /// The run was cancelled under it.
    Cancelled,
}

impl Infra {
    /// In words, for the inbox.
    pub fn label(self) -> &'static str {
        match self {
            Infra::Billing => "Billing or spending limit",
            Infra::Runner => "No runner",
            Infra::Cancelled => "Cancelled",
        }
    }
}

/// What a failing check's provider says of it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnosis {
    /// Set when it is not the code's fault.
    #[serde(default)]
    pub infra: Option<Infra>,
    /// The annotation or the failure reason, in one line.
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PullState {
    #[default]
    Open,
    Merged,
    Closed,
}

/// A fix sent to an agent: by hand (Fix it), or by an automation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fix {
    /// The head commit it was asked to fix.
    pub sha: String,
    pub at: u64,
    pub auto: bool,
}

/// A watched pull request and its checks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullCi {
    /// `https://github.com/owner/repo/pull/12`.
    pub url: String,
    pub project_id: String,
    #[serde(default)]
    pub task_id: Option<String>,
    pub number: u64,
    #[serde(default)]
    pub title: String,
    /// Its head branch.
    #[serde(default)]
    pub branch: String,
    #[serde(default)]
    pub head_sha: String,
    #[serde(default)]
    pub pull_state: PullState,
    #[serde(default)]
    pub state: CheckState,
    #[serde(default)]
    pub checks: Vec<Check>,
    /// When it last changed, in milliseconds.
    #[serde(default)]
    pub changed_at: u64,
    /// When its checks turned red on this head: the inbox item's time.
    #[serde(default)]
    pub failed_at: Option<u64>,
    /// The fixes asked since the checks last passed.
    #[serde(default)]
    pub fixes: Vec<Fix>,
}

impl PullCi {
    /// Why its checks are red when none of the failures is the code's: every failing check was read and the CI could
    /// not run it (billing first, then runners, then cancellations). `None` while one failure may be the code's.
    pub(crate) fn infra(&self) -> Option<Infra> {
        if self.state != CheckState::Failing {
            return None;
        }
        let causes: Option<Vec<Infra>> = self
            .checks
            .iter()
            .filter(|c| c.state == CheckState::Failing)
            .map(|c| c.diagnosis.as_ref().and_then(|d| d.infra))
            .collect();
        causes?.into_iter().min()
    }
}

/// Every pull request watched, in `ava.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CiState {
    #[serde(default)]
    pub pulls: Vec<PullCi>,
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub's answers

/// `https://github.com/owner/repo/pull/12` as `(owner, repo, 12)`.
pub(crate) fn pull_parts(url: &str) -> Option<(String, String, u64)> {
    let rest = url.trim().strip_prefix("https://github.com/")?;
    let mut parts = rest.split('/');
    let (owner, repo, kind, number) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let safe = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let number = number.split(['#', '?']).next()?.parse().ok()?;
    (kind == "pull" && safe(owner) && safe(repo)).then(|| (owner.to_owned(), repo.to_owned(), number))
}

/// The same pull request (a GitHub pull request, or a GitLab merge request) whatever the link's tail (`/files`,
/// `#discussion`), or `None` for another link.
pub(crate) fn canonical(url: &str) -> Option<String> {
    if let Some((owner, repo, number)) = pull_parts(url) {
        return Some(format!("https://github.com/{owner}/{repo}/pull/{number}"));
    }
    let (host, path, iid) = merge_request_parts(url)?;
    Some(format!("https://{host}/{path}/-/merge_requests/{iid}"))
}

/// A GitHub Actions job's state from its status and conclusion.
fn run_state(status: &str, conclusion: &str) -> CheckState {
    if !status.eq_ignore_ascii_case("completed") {
        return CheckState::Pending;
    }
    match conclusion.to_ascii_uppercase().as_str() {
        "SUCCESS" => CheckState::Passing,
        "NEUTRAL" | "SKIPPED" | "CANCELLED" | "STALE" => CheckState::Skipped,
        "" => CheckState::Pending,
        // FAILURE, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE.
        _ => CheckState::Failing,
    }
}

/// A commit status's state.
fn status_state(state: &str) -> CheckState {
    match state.to_ascii_uppercase().as_str() {
        "SUCCESS" => CheckState::Passing,
        "FAILURE" | "ERROR" => CheckState::Failing,
        _ => CheckState::Pending,
    }
}

/// The pull request's state from its checks: red when one fails, pending while one runs, green when one passed and
/// the rest were skipped, none without checks.
pub(crate) fn aggregate(checks: &[Check]) -> CheckState {
    let has = |state: CheckState| checks.iter().any(|c| c.state == state);
    if has(CheckState::Failing) {
        CheckState::Failing
    } else if has(CheckState::Pending) {
        CheckState::Pending
    } else if has(CheckState::Passing) {
        CheckState::Passing
    } else {
        CheckState::None
    }
}

/// What `gh pr view --json` says of a pull request.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Fetched {
    pub url: String,
    pub number: u64,
    pub title: String,
    pub branch: String,
    pub head_sha: String,
    pub pull_state: PullState,
    pub checks: Vec<Check>,
}

const FIELDS: &str = "url,number,title,state,headRefName,headRefOid,statusCheckRollup";

/// The checks of `statusCheckRollup`: the latest run of each (a re-run replaces the run before it).
fn checks_of(rollup: &Value) -> Vec<Check> {
    let text = |v: &Value, key: &str| v[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let mut latest: HashMap<(Option<String>, String), Check> = HashMap::new();
    let mut order = Vec::new();
    for item in rollup.as_array().into_iter().flatten() {
        let check = if item["__typename"] == "StatusContext" {
            Check {
                name: text(item, "context").unwrap_or_else(|| "Status".into()),
                workflow: None,
                state: status_state(item["state"].as_str().unwrap_or_default()),
                conclusion: text(item, "state").map(|s| s.to_ascii_lowercase()),
                url: text(item, "targetUrl"),
                started_at: text(item, "startedAt"),
                completed_at: None,
                diagnosis: None,
            }
        } else {
            let conclusion = item["conclusion"].as_str().unwrap_or_default();
            Check {
                name: text(item, "name").unwrap_or_else(|| "Check".into()),
                workflow: text(item, "workflowName"),
                state: run_state(item["status"].as_str().unwrap_or_default(), conclusion),
                conclusion: Some(conclusion.to_ascii_lowercase()).filter(|c| !c.is_empty()),
                url: text(item, "detailsUrl"),
                started_at: text(item, "startedAt"),
                completed_at: text(item, "completedAt"),
                diagnosis: None,
            }
        };
        let key = (check.workflow.clone(), check.name.clone());
        match latest.get(&key) {
            Some(seen) if seen.started_at >= check.started_at => {}
            Some(_) => {
                latest.insert(key, check);
            }
            None => {
                order.push(key.clone());
                latest.insert(key, check);
            }
        }
    }
    order.into_iter().filter_map(|key| latest.remove(&key)).collect()
}

pub(crate) fn parse_view(view: &Value) -> Option<Fetched> {
    let url = canonical(view["url"].as_str()?)?;
    let pull_state = match view["state"].as_str().unwrap_or_default().to_ascii_uppercase().as_str() {
        "MERGED" => PullState::Merged,
        "CLOSED" => PullState::Closed,
        _ => PullState::Open,
    };
    Some(Fetched {
        number: view["number"].as_u64().or_else(|| pull_parts(&url).map(|p| p.2))?,
        url,
        title: view["title"].as_str().unwrap_or_default().to_owned(),
        branch: view["headRefName"].as_str().unwrap_or_default().to_owned(),
        head_sha: view["headRefOid"].as_str().unwrap_or_default().to_owned(),
        pull_state,
        checks: checks_of(&view["statusCheckRollup"]),
    })
}

/// The run and job of a GitHub Actions job's page: `…/actions/runs/<run>/job/<job>`.
pub(crate) fn job_of(url: &str) -> Option<(u64, u64)> {
    let (_, rest) = url.split_once("/actions/runs/")?;
    let mut parts = rest.split(['/', '?', '#']);
    let run = parts.next()?.parse().ok()?;
    (parts.next()? == "job").then_some(())?;
    let job = parts.next()?.parse().ok()?;
    Some((run, job))
}

// ---------------------------------------------------------------------------------------------------------------
// Failures that are not the code's

/// Sentences GitHub writes in a job's annotations when it could not run the job, by cause. Whole sentences, not words:
/// a project's own failures (a test of its billing, an ESLint message) are annotations too, and stay the code's.
const GITHUB_PHRASES: &[(Infra, &[&str])] = &[
    (
        Infra::Billing,
        &[
            "account payments have failed",
            "spending limit needs to be increased",
            "account is locked due to a billing issue",
            "check the 'billing & plans' section",
        ],
    ),
    (
        Infra::Runner,
        &[
            "was not acquired by runner",
            "lost communication with the server",
            "runner has received a shutdown signal",
            "hosted runner encountered an error",
        ],
    ),
    (
        Infra::Cancelled,
        &[
            "the operation was canceled",
            "the operation was cancelled",
            "the run was canceled",
            "the run was cancelled",
        ],
    ),
];

/// GitLab's `failure_reason`s when the CI could not run the job (the others, `script_failure` first, are the code's).
const GITLAB_REASONS: &[(Infra, &[&str])] = &[
    (Infra::Billing, &["ci_quota_exceeded", "user_blocked"]),
    (
        Infra::Runner,
        &[
            "no_matching_runner",
            "runner_system_failure",
            "runner_unsupported",
            "stuck_or_timeout_failure",
            "scheduler_failure",
            "api_failure",
            "data_integrity_failure",
        ],
    ),
];

/// What GitHub says when a job's own steps ran and failed: then it is the code's, whatever else was said.
const CODE_RAN: &str = "process completed with exit code";

/// The cause a provider's message names when the CI could not run a job (a GitHub annotation's sentence, or a GitLab
/// `failure_reason` as it is); `None` when it reads as the code's fault.
pub(crate) fn infra_of(text: &str) -> Option<Infra> {
    let lower = text.trim().to_ascii_lowercase();
    if let Some((cause, _)) = GITLAB_REASONS
        .iter()
        .find(|(_, reasons)| reasons.contains(&lower.as_str()))
    {
        return Some(*cause);
    }
    GITHUB_PHRASES
        .iter()
        .find(|(_, phrases)| phrases.iter().any(|p| lower.contains(p)))
        .map(|(cause, _)| *cause)
}

/// What a check run's annotations say (`gh api …/check-runs/<id>/annotations`). Not the code's fault when GitHub could
/// not start or keep the job (billing, runner), or when it was only cancelled; the code's as soon as a step ran and
/// failed, or a failure names nothing of the CI (a timeout, a test). The message: the cause's, else the first failure.
pub(crate) fn diagnosis_of(annotations: &Value) -> Diagnosis {
    let messages: Vec<&str> = annotations
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["annotation_level"].as_str().is_none_or(|l| l == "failure"))
        .filter_map(|a| a["message"].as_str().map(str::trim).filter(|m| !m.is_empty()))
        .collect();
    let ran = messages.iter().any(|m| m.to_ascii_lowercase().contains(CODE_RAN));
    let causes: Vec<Option<Infra>> = messages.iter().map(|m| infra_of(m)).collect();
    // Billing or runner: the job never ran. Cancelled: only when nothing else failed (a timeout cancels too).
    let infra = if ran {
        None
    } else if let Some(cause) = causes.iter().flatten().copied().find(|c| *c != Infra::Cancelled) {
        Some(cause)
    } else if !causes.is_empty() && causes.iter().all(|c| *c == Some(Infra::Cancelled)) {
        Some(Infra::Cancelled)
    } else {
        None
    };
    let message = infra
        .and_then(|cause| {
            messages
                .iter()
                .zip(&causes)
                .find(|(_, c)| **c == Some(cause))
                .map(|(m, _)| *m)
        })
        .or_else(|| messages.first().copied());
    Diagnosis {
        infra,
        message: message.map(|m| m.lines().next().unwrap_or(m).chars().take(240).collect()),
    }
}

/// Keeps what was read of the checks before (same job, same link) on a new look, so each failure is read once.
pub(crate) fn carry_diagnoses(kept: Option<&PullCi>, checks: &mut [Check]) {
    let Some(kept) = kept else { return };
    for check in checks.iter_mut().filter(|c| c.diagnosis.is_none()) {
        check.diagnosis = kept
            .checks
            .iter()
            .find(|k| {
                k.name == check.name
                    && k.workflow == check.workflow
                    && k.url == check.url
                    && k.started_at == check.started_at
            })
            .and_then(|k| k.diagnosis.clone());
    }
}

// ---------------------------------------------------------------------------------------------------------------
// GitLab's answers

/// `https://gitlab.example.com/group/sub/repo/-/merge_requests/12` as `(host, group/sub/repo, 12)`.
pub(crate) fn merge_request_parts(url: &str) -> Option<(String, String, u64)> {
    let rest = url.trim().strip_prefix("https://")?;
    let (host, rest) = rest.split_once('/')?;
    let (path, tail) = rest.split_once("/-/merge_requests/")?;
    let number = tail.split(['/', '#', '?']).next()?.parse().ok()?;
    let safe = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let host_ok = safe(host) && host != "github.com";
    (host_ok && path.split('/').all(safe)).then(|| (host.to_ascii_lowercase(), path.to_owned(), number))
}

/// A GitLab job's state: a failure allowed to fail counts neither way, as a cancelled or manual one.
fn job_state(status: &str, allow_failure: bool) -> CheckState {
    match status {
        "success" => CheckState::Passing,
        "failed" if allow_failure => CheckState::Skipped,
        "failed" => CheckState::Failing,
        "canceled" | "canceling" | "skipped" | "manual" => CheckState::Skipped,
        _ => CheckState::Pending,
    }
}

/// A merge request (`GET projects/:id/merge_requests/:iid`) and its head pipeline's jobs, as the loop keeps a pull
/// request. A failed job's `failure_reason` says whether the code failed (`script_failure`) or the CI could not run it.
pub(crate) fn parse_merge_request(url: &str, mr: &Value, jobs: &Value) -> Option<Fetched> {
    let (host, path, iid) = merge_request_parts(url)?;
    let text = |v: &Value, key: &str| v[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let pull_state = match mr["state"].as_str().unwrap_or_default() {
        "merged" => PullState::Merged,
        "closed" | "locked" => PullState::Closed,
        _ => PullState::Open,
    };
    let mut latest: HashMap<String, Check> = HashMap::new();
    let mut order = Vec::new();
    for job in jobs.as_array().into_iter().flatten() {
        let status = job["status"].as_str().unwrap_or_default();
        let state = job_state(status, job["allow_failure"].as_bool().unwrap_or(false));
        let reason = text(job, "failure_reason");
        let check = Check {
            name: text(job, "name").unwrap_or_else(|| "Job".into()),
            workflow: text(job, "stage"),
            state,
            conclusion: reason
                .clone()
                .or_else(|| Some(status.to_owned()).filter(|s| !s.is_empty())),
            url: text(job, "web_url"),
            started_at: text(job, "started_at"),
            completed_at: text(job, "finished_at"),
            diagnosis: (state == CheckState::Failing).then(|| Diagnosis {
                infra: reason.as_deref().and_then(infra_of),
                message: reason.map(|r| r.replace('_', " ")),
            }),
        };
        let key = check.name.clone();
        match latest.get(&key) {
            Some(seen) if seen.started_at >= check.started_at => {}
            Some(_) => {
                latest.insert(key, check);
            }
            None => {
                order.push(key.clone());
                latest.insert(key, check);
            }
        }
    }
    Some(Fetched {
        url: format!("https://{host}/{path}/-/merge_requests/{iid}"),
        number: mr["iid"].as_u64().unwrap_or(iid),
        title: mr["title"].as_str().unwrap_or_default().to_owned(),
        branch: mr["source_branch"].as_str().unwrap_or_default().to_owned(),
        head_sha: mr["sha"].as_str().unwrap_or_default().to_owned(),
        pull_state,
        checks: order.into_iter().filter_map(|key| latest.remove(&key)).collect(),
    })
}

/// A log line without its timestamp, colours and GitHub's markers.
fn clean(line: &str) -> Option<String> {
    let mut text = line;
    // `2026-12-12T10:03:41.1234567Z text`.
    if let Some((stamp, rest)) = text.split_once(' ')
        && stamp.len() >= 20
        && stamp.ends_with('Z')
        && stamp.as_bytes().get(4) == Some(&b'-')
        && stamp.as_bytes().get(10) == Some(&b'T')
    {
        text = rest;
    }
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // An ANSI sequence: ESC [ … letter.
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    let out = out.trim_end();
    if out.starts_with("##[endgroup]") {
        return None;
    }
    let out = out
        .strip_prefix("##[group]")
        .or_else(|| out.strip_prefix("##[error]").map(|e| e.trim_start()))
        .map_or_else(
            || out.to_owned(),
            |rest| {
                if out.starts_with("##[error]") {
                    format!("Error: {rest}")
                } else {
                    rest.to_owned()
                }
            },
        );
    Some(out)
}

/// The failing step's last `max` lines from `gh run view --log-failed` (`job<TAB>step<TAB>time text` per line): the
/// last step it lists, which is where the job failed, cleaned of timestamps, colours and markers.
pub(crate) fn excerpt(log: &str, max: usize) -> String {
    let lines: Vec<(&str, String)> = log
        .lines()
        .filter_map(|raw| {
            let mut parts = raw.splitn(3, '\t');
            let (step, text) = match (parts.next(), parts.next(), parts.next()) {
                (Some(_job), Some(step), Some(text)) => (step, text),
                _ => ("", raw),
            };
            clean(text).map(|t| (step, t))
        })
        .collect();
    let Some(step) = lines.iter().rev().find(|(_, t)| !t.trim().is_empty()).map(|(s, _)| *s) else {
        return String::new();
    };
    let mut kept: Vec<&str> = lines
        .iter()
        .filter(|(s, _)| *s == step)
        .map(|(_, t)| t.as_str())
        .collect();
    while kept.last().is_some_and(|t| t.trim().is_empty()) {
        kept.pop();
    }
    let cut = kept.len().saturating_sub(max);
    let mut out = String::new();
    if cut > 0 {
        out.push_str(&format!("… {cut} earlier lines cut\n"));
    }
    out.push_str(&kept[cut..].join("\n"));
    out
}

/// A check as the prompt names it: `CI / test`.
fn check_name(check: &Check) -> String {
    match &check.workflow {
        Some(workflow) => format!("{workflow} / {}", check.name),
        None => check.name.clone(),
    }
}

/// What the agent is told: the pull request, its failing checks, the logs read, and what to do.
pub(crate) fn fix_prompt(pull: &PullCi, task_key: Option<&str>, logs: &[(String, String)]) -> String {
    let short: String = pull.head_sha.chars().take(7).collect();
    let mut out = format!(
        "CI failed on {} (#{} “{}”, branch `{}`, commit {short}).\n\nFailing checks:\n",
        pull.url, pull.number, pull.title, pull.branch
    );
    for check in pull.checks.iter().filter(|c| c.state == CheckState::Failing) {
        match &check.url {
            Some(url) => out.push_str(&format!("- {}: {url}\n", check_name(check))),
            None => out.push_str(&format!("- {}\n", check_name(check))),
        }
    }
    for (name, log) in logs {
        out.push_str(&format!(
            "\nThe log of `{name}`, its failing step's last lines:\n\n```text\n{log}\n```\n"
        ));
    }
    if logs.is_empty() {
        out.push_str("\nNo log could be read: open the checks above, or run them locally.\n");
    }
    match task_key {
        Some(key) => out.push_str(&format!(
            "\nFix it, push, and report on the task {key} (a comment through the boards' MCP server)."
        )),
        None => out.push_str("\nFix it, push, and say what was wrong."),
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// The guard against loops

/// Whether an automation may ask for one more fix: not past `MAX_FIXES_PER_HEAD` on this head commit, nor past
/// `MAX_FIXES_IN_A_ROW` since the checks last passed.
pub(crate) fn may_fix_automatically(pull: &PullCi) -> bool {
    let auto: Vec<&Fix> = pull.fixes.iter().filter(|f| f.auto).collect();
    let on_head = auto.iter().filter(|f| f.sha == pull.head_sha).count();
    on_head < MAX_FIXES_PER_HEAD && auto.len() < MAX_FIXES_IN_A_ROW
}

// ---------------------------------------------------------------------------------------------------------------
// Applying what GitHub says

/// What changed in a pull request on a new look.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Change {
    /// Anything the page shows.
    pub changed: bool,
    /// The checks turned red on this head now: an inbox item, and the automations.
    pub failed_now: bool,
}

/// Takes GitHub's answer into the kept pull request (`None`: seen for the first time).
pub(crate) fn apply(
    kept: Option<&PullCi>,
    fetched: Fetched,
    project_id: &str,
    task_id: Option<String>,
    at: u64,
) -> (PullCi, Change) {
    let state = aggregate(&fetched.checks);
    let mut pull = kept.cloned().unwrap_or_else(|| PullCi {
        url: fetched.url.clone(),
        project_id: project_id.to_owned(),
        task_id: None,
        number: fetched.number,
        title: String::new(),
        branch: String::new(),
        head_sha: String::new(),
        pull_state: PullState::Open,
        state: CheckState::None,
        checks: Vec::new(),
        changed_at: at,
        failed_at: None,
        fixes: Vec::new(),
    });
    let before = pull.clone();
    let red_before = before.state == CheckState::Failing && before.head_sha == fetched.head_sha;
    pull.project_id = project_id.to_owned();
    if task_id.is_some() {
        pull.task_id = task_id;
    }
    pull.number = fetched.number;
    pull.title = fetched.title;
    pull.branch = fetched.branch;
    pull.head_sha = fetched.head_sha;
    pull.pull_state = fetched.pull_state;
    pull.checks = fetched.checks;
    pull.state = state;
    let failed_now = state == CheckState::Failing && pull.pull_state == PullState::Open && !red_before;
    if failed_now {
        pull.failed_at = Some(at);
    } else if state != CheckState::Failing {
        pull.failed_at = None;
    }
    if state == CheckState::Passing {
        // Fixed: the guard counts again from here.
        pull.fixes.clear();
    }
    let changed = pull != before;
    if changed {
        pull.changed_at = at;
    }
    (pull, Change { changed, failed_now })
}

// ---------------------------------------------------------------------------------------------------------------
// What is watched

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Target {
    /// A pull request's link.
    Url(String),
    /// The open pull request of a session's branch, looked up from its folder.
    Branch { branch: String, dir: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Watch {
    /// The schedule's key: the pull request's link, or `branch:<project>:<branch>`.
    pub key: String,
    pub project_id: String,
    pub task_id: Option<String>,
    pub target: Target,
    /// Its project has a "When CI fails" automation on: watched in the background too.
    pub automated: bool,
}

fn inside_of(path: &str, folder: &str) -> bool {
    path == folder || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))
}

/// The pull requests to watch: the tasks' at work, and the live sessions' branches. `live` holds the folders agents
/// reported from lately.
pub(crate) fn watched(data: &Data, live: &HashSet<String>) -> Vec<Watch> {
    let mut out: Vec<Watch> = Vec::new();
    let mut keys = HashSet::new();
    let kept = |url: &str| data.ci.pulls.iter().find(|p| p.url == url);
    for project in &data.projects {
        let automated = data.automations.iter().any(|a| {
            a.enabled
                && a.project_id.as_deref() == Some(project.id.as_str())
                && a.trigger == crate::automations::Trigger::CiFailed
        });
        let mut push = |watch: Watch| {
            if keys.insert(watch.key.clone()) {
                out.push(watch);
            }
        };
        for task in project
            .tasks
            .iter()
            .filter(|t| !t.archived && crate::workflow::at_work(project, &t.status))
        {
            // Every pull request of the task: a multi-repo session opens one per repository.
            for url in task.pulls().iter().filter_map(|u| canonical(u)) {
                if kept(&url).is_some_and(|p| p.pull_state != PullState::Open) {
                    continue;
                }
                push(Watch {
                    key: url.clone(),
                    project_id: project.id.clone(),
                    task_id: Some(task.id.clone()),
                    target: Target::Url(url),
                    automated,
                });
            }
        }
        for session in &project.sessions {
            // A member of a multi-repo session: its group's task, and agents at the group's folder.
            let group = session
                .group_id
                .as_deref()
                .and_then(|id| project.session_groups.iter().find(|g| g.id == id));
            let task_id = group.map_or(session.task_id.as_deref(), |g| g.task_id.as_deref());
            let task = task_id.and_then(|id| project.tasks.iter().find(|t| t.id == id && !t.archived));
            let folder = group.map_or(session.path.as_str(), |g| g.path.as_str());
            let is_live = live.iter().any(|f| inside_of(f, folder))
                || task.is_some_and(|t| crate::workflow::at_work(project, &t.status));
            if !is_live || session.branch.is_empty() {
                continue;
            }
            // One branch across a group's repositories: its pull request is the one of this member's repository.
            let repo = group.and_then(|_| {
                let id = session.service_id.as_deref()?;
                let service = project.services.iter().find(|s| s.id == id)?;
                Some(service.repo.as_ref()?.path.to_ascii_lowercase())
            });
            let same_repo = |url: &str| {
                repo.as_deref()
                    .is_none_or(|r| repo_of(url).is_some_and(|u| u.eq_ignore_ascii_case(r)))
            };
            let on_branch = data
                .ci
                .pulls
                .iter()
                .find(|p| p.project_id == project.id && p.branch == session.branch && same_repo(&p.url));
            match on_branch {
                Some(pull) if pull.pull_state == PullState::Open => push(Watch {
                    key: pull.url.clone(),
                    project_id: project.id.clone(),
                    task_id: pull.task_id.clone().or_else(|| task.map(|t| t.id.clone())),
                    target: Target::Url(pull.url.clone()),
                    automated,
                }),
                // Merged or closed: a new pull request on the same branch is rare, its task's link brings it.
                Some(_) => {}
                None => push(Watch {
                    key: match group {
                        Some(_) => format!("branch:{}:{}:{}", project.id, session.path, session.branch),
                        None => format!("branch:{}:{}", project.id, session.branch),
                    },
                    project_id: project.id.clone(),
                    task_id: task.map(|t| t.id.clone()),
                    target: Target::Branch {
                        branch: session.branch.clone(),
                        dir: session.path.clone(),
                    },
                    automated,
                }),
            }
        }
    }
    out
}

/// The task whose pull request link is `url`, in the project.
fn task_with(project: &Project, url: &str) -> Option<String> {
    project
        .tasks
        .iter()
        .find(|t| !t.archived && t.pulls().iter().any(|u| canonical(u).as_deref() == Some(url)))
        .map(|t| t.id.clone())
}

/// How long until the next look: pending checks soon, settled ones less often each time nothing changed.
pub(crate) fn next_wait(previous: Option<Duration>, state: CheckState, changed: bool) -> Duration {
    if state == CheckState::Pending {
        return PENDING_EVERY;
    }
    match previous {
        Some(wait) if !changed && wait >= SETTLED_FIRST => (wait * 2).min(SETTLED_LONGEST),
        _ => SETTLED_FIRST,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// gh

fn gh() -> Result<&'static Path> {
    static GH: OnceLock<Option<PathBuf>> = OnceLock::new();
    GH.get_or_init(crate::github::gh_path)
        .as_deref()
        .ok_or_else(|| "The GitHub CLI (gh) is not installed.".to_owned())
}

pub(crate) fn run_gh(args: &[&str], dir: Option<&Path>) -> Result<String> {
    let mut command = Command::new(gh()?);
    command.args(args).env("GH_PROMPT_DISABLED", "1").env("NO_COLOR", "1");
    if let Some(dir) = dir {
        command.current_dir(dir);
    }
    let output = command.output().map_err(|e| format!("gh did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

/// `glab api` on a GitLab host: glab signs in by itself, as gh does.
fn run_glab_api(host: &str, endpoint: &str) -> Result<Value> {
    static GLAB: OnceLock<Option<PathBuf>> = OnceLock::new();
    let glab = GLAB
        .get_or_init(crate::gitlab::glab_path)
        .as_deref()
        .ok_or_else(|| "The GitLab CLI (glab) is missing: merge requests' pipelines are not read.".to_owned())?;
    let output = Command::new(glab)
        .args(["api", "--hostname", host, endpoint])
        .env("NO_COLOR", "1")
        .output()
        .map_err(|e| format!("glab did not run: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("glab answered something else: {e}"))
}

/// A GitLab merge request and the jobs of its head pipeline.
fn fetch_merge_request(url: &str) -> Result<Option<Fetched>> {
    let Some((host, path, iid)) = merge_request_parts(url) else {
        return Ok(None);
    };
    // A link on a shared board may name any host: only gitlab.com and the hosts glab is signed in to are asked.
    if !crate::repo::is_known_gitlab(&host) {
        return Ok(None);
    }
    let project = format!("projects/{}", crate::gitlab::encode(&path));
    let mr = run_glab_api(&host, &format!("{project}/merge_requests/{iid}"))?;
    let jobs = match mr["head_pipeline"]["id"].as_u64() {
        Some(pipeline) => run_glab_api(&host, &format!("{project}/pipelines/{pipeline}/jobs?per_page=100"))?,
        None => Value::Array(Vec::new()),
    };
    Ok(parse_merge_request(url, &mr, &jobs))
}

/// The pull request a target names; `None` for a branch without one.
fn fetch(target: &Target) -> Result<Option<Fetched>> {
    let answer = match target {
        Target::Url(url) if merge_request_parts(url).is_some() => return fetch_merge_request(url),
        Target::Url(url) => run_gh(&["pr", "view", url, "--json", FIELDS], None),
        Target::Branch { branch, dir } => {
            if !Path::new(dir).is_dir() {
                return Ok(None);
            }
            run_gh(&["pr", "view", branch, "--json", FIELDS], Some(Path::new(dir)))
        }
    };
    let text = match answer {
        Ok(text) => text,
        Err(e) if e.to_ascii_lowercase().contains("no pull requests found") => return Ok(None),
        Err(e) => return Err(e),
    };
    let view: Value = serde_json::from_str(&text).map_err(|e| format!("gh answered something else: {e}"))?;
    Ok(parse_view(&view))
}

/// The failing checks' logs, the first `LOGS_READ` that GitHub Actions ran: `(check, excerpt)`.
fn failing_logs(pull: &PullCi) -> Vec<(String, String)> {
    let Some((owner, repo, _)) = pull_parts(&pull.url) else {
        return Vec::new();
    };
    let repo = format!("{owner}/{repo}");
    pull.checks
        .iter()
        .filter(|c| c.state == CheckState::Failing)
        .filter_map(|c| Some((c, job_of(c.url.as_deref()?)?)))
        .take(LOGS_READ)
        .filter_map(|(check, (run, job))| {
            let (run, job) = (run.to_string(), job.to_string());
            let log = run_gh(&["run", "view", &run, "--job", &job, "--log-failed", "-R", &repo], None)
                .map_err(|e| eprintln!("ci: could not read the log of {}: {e}", check.name))
                .ok()?;
            let excerpt = excerpt(&log, LOG_LINES);
            (!excerpt.is_empty()).then(|| (check_name(check), excerpt))
        })
        .collect()
}

/// The failing checks read at most per look: one call each. A billing outage fails every job of a matrix, all to read
/// before the pull request counts as not the code's.
const DIAGNOSED_PER_LOOK: usize = 20;

/// Reads why GitHub Actions jobs failed, from their annotations, for the failing checks not read yet. A job GitHub could
/// not start (billing, no runner) says so there. GitLab's jobs come read (`failure_reason`).
fn diagnose(fetched: &mut Fetched) {
    let Some((owner, repo, _)) = pull_parts(&fetched.url) else {
        return;
    };
    diagnose_with(&mut fetched.checks, |job| {
        let endpoint = format!("repos/{owner}/{repo}/check-runs/{job}/annotations");
        run_gh(&["api", &endpoint], None).and_then(|text| {
            serde_json::from_str::<Value>(&text).map_err(|e| format!("gh answered something else: {e}"))
        })
    });
}

/// `diagnose` with its reader of a job's annotations. Once one failure is the code's, the pull request is the code's
/// to fix and the other failures are not read (one call in the common case).
fn diagnose_with(checks: &mut [Check], mut annotations: impl FnMut(u64) -> Result<Value>) {
    let codes = |c: &Check| c.state == CheckState::Failing && c.diagnosis.as_ref().is_some_and(|d| d.infra.is_none());
    if checks.iter().any(codes) {
        return;
    }
    let unread = checks
        .iter_mut()
        .filter(|c| c.state == CheckState::Failing && c.diagnosis.is_none())
        .take(DIAGNOSED_PER_LOOK);
    for check in unread {
        let Some((_, job)) = check.url.as_deref().and_then(job_of) else {
            // A commit status: nothing more to read, the code's.
            check.diagnosis = Some(Diagnosis::default());
            return;
        };
        match annotations(job) {
            Ok(found) => {
                let diagnosis = diagnosis_of(&found);
                let code = diagnosis.infra.is_none();
                check.diagnosis = Some(diagnosis);
                if code {
                    return;
                }
            }
            // Read again on the next look.
            Err(e) => eprintln!("ci: could not read the annotations of {}: {e}", check.name),
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The poller

/// What the poller wakes for: a look asked now (`ci_refresh`), by key, or every one (`None`).
/// The looks asked since the poller last woke: `None` inside for every pull request.
type Asked = Option<Vec<Option<String>>>;

static ASKED: LazyLock<(Mutex<Asked>, Condvar)> = LazyLock::new(|| (Mutex::new(None), Condvar::new()));

fn ask(key: Option<String>) {
    let (lock, wake) = &*ASKED;
    lock.lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(Vec::new)
        .push(key);
    wake.notify_all();
}

/// Sleeps `TICK` unless a look is asked; what was asked.
fn sleep() -> Vec<Option<String>> {
    let (lock, wake) = &*ASKED;
    let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let (mut guard, _) = wake
        .wait_timeout_while(guard, TICK, |asked| asked.is_none())
        .unwrap_or_else(|e| e.into_inner());
    guard.take().unwrap_or_default()
}

/// Whether someone can see AVA: its window shown, focused, not in the Dock.
fn foreground(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some_and(|w| {
        w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
    })
}

/// The folders agents reported from lately.
fn live_folders(app: &AppHandle) -> HashSet<String> {
    let Some(events) = app.try_state::<crate::events::Events>() else {
        return HashSet::new();
    };
    let since = now().saturating_sub(LIVE_WINDOW);
    events
        .list()
        .into_iter()
        .filter(|e| e.at >= since)
        .filter_map(|e| e.cwd)
        .collect()
}

struct Due {
    at: Instant,
    wait: Duration,
}

/// Starts the poller thread.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut schedule: HashMap<String, Due> = HashMap::new();
        let mut asked: Vec<Option<String>> = Vec::new();
        loop {
            look(&app, &mut schedule, &asked);
            asked = sleep();
        }
    });
}

/// One look: each watched pull request that is due.
fn look(app: &AppHandle, schedule: &mut HashMap<String, Due>, asked: &[Option<String>]) {
    let store = app.state::<Store>();
    let front = foreground(app);
    let live = live_folders(app);
    let watches = store.read(|d| watched(d, &live));
    schedule.retain(|key, _| watches.iter().any(|w| &w.key == key));
    let mut gh_missing = false;
    for watch in watches {
        let forced = asked.iter().any(|a| a.as_deref().is_none_or(|k| k == watch.key));
        if !forced && !front && !watch.automated {
            continue;
        }
        if !forced && schedule.get(&watch.key).is_some_and(|due| due.at > Instant::now()) {
            continue;
        }
        if gh_missing {
            break;
        }
        let previous = schedule.get(&watch.key).map(|d| d.wait);
        let wait = match fetch(&watch.target) {
            Ok(Some(mut fetched)) => {
                let url = fetched.url.clone();
                let kept = store.read(|d| d.ci.pulls.iter().find(|p| p.url == url).cloned());
                carry_diagnoses(kept.as_ref(), &mut fetched.checks);
                diagnose(&mut fetched);
                let state = save(app, &store, &watch, fetched);
                let wait = next_wait(previous, state.0, state.1);
                if url != watch.key {
                    // A branch found its pull request: watched by its link from now on.
                    schedule.insert(
                        url,
                        Due {
                            at: Instant::now() + wait,
                            wait,
                        },
                    );
                }
                wait
            }
            Ok(None) => NO_PULL_EVERY,
            Err(error) => {
                gh_missing = error.contains("not installed");
                eprintln!("ci: could not read {}: {error}", watch.key);
                ERROR_EVERY
            }
        };
        let wait = if front { wait } else { wait.max(BACKGROUND_SHORTEST) };
        schedule.insert(
            watch.key.clone(),
            Due {
                at: Instant::now() + wait,
                wait,
            },
        );
    }
}

/// Saves what GitHub said when it changed anything, tells the page, and starts what a failure starts. The state, and
/// whether it changed.
fn save(app: &AppHandle, store: &Store, watch: &Watch, fetched: Fetched) -> (CheckState, bool) {
    let at = now();
    let outcome = store.write(|d| {
        let task_id = watch.task_id.clone().or_else(|| {
            d.projects
                .iter()
                .find(|p| p.id == watch.project_id)
                .and_then(|p| task_with(p, &fetched.url))
        });
        let index = d.ci.pulls.iter().position(|p| p.url == fetched.url);
        let (pull, change) = apply(
            index.map(|i| &d.ci.pulls[i]),
            fetched.clone(),
            &watch.project_id,
            task_id,
            at,
        );
        if !change.changed {
            // Nothing to save.
            return Err(String::new());
        }
        match index {
            Some(i) => d.ci.pulls[i] = pull.clone(),
            None => d.ci.pulls.push(pull.clone()),
        }
        Ok((pull, change))
    });
    let Ok((pull, change)) = outcome else {
        return (aggregate(&fetched.checks), false);
    };
    let _ = app.emit(EVENT, ());
    let _ = app.emit("inbox-changed", ());
    // Red because the CI could not run (billing, no runner): nothing for an agent to fix.
    if change.failed_now && pull.infra().is_none() {
        start_automations(app, store, &pull);
    }
    (pull.state, true)
}

/// The "When CI fails" automations of the pull request's project, past the guard: each is a run on its branch.
fn start_automations(app: &AppHandle, store: &Store, pull: &PullCi) {
    let automations =
        store.read(|d| crate::automations::for_ci_failure(d, &pull.project_id, pull.task_id.as_deref(), &pull.branch));
    if automations.is_empty() {
        return;
    }
    let mut logs: Option<Vec<(String, String)>> = None;
    for automation in automations {
        // Claimed in the file first, so the guard holds across AVAs and retries.
        let claimed = store.write(|d| {
            let Some(kept) = d.ci.pulls.iter_mut().find(|p| p.url == pull.url) else {
                return Ok(false);
            };
            if !may_fix_automatically(kept) {
                return Ok(false);
            }
            kept.fixes.push(Fix {
                sha: kept.head_sha.clone(),
                at: now(),
                auto: true,
            });
            Ok(true)
        });
        if !claimed.unwrap_or(false) {
            eprintln!("ci: {} asked for fixes enough times, not again", pull.url);
            return;
        }
        let logs = logs.get_or_insert_with(|| failing_logs(pull));
        let folder = crate::sessions::folder_on_branch(
            store,
            &pull.project_id,
            &pull.branch,
            repo_of(&pull.url).as_deref(),
            pull.task_id.as_deref(),
            automation.action.agent,
        )
        .map_err(|e| eprintln!("ci: could not check out {} for {}: {e}", pull.branch, automation.name))
        .ok();
        let Some(folder) = folder else { continue };
        let extra = crate::automations::Extra {
            values: values(store, pull, logs),
            folder: Some(folder),
            branch: Some(pull.branch.clone()),
        };
        crate::automations::fire(app, &automation, pull.task_id.as_deref(), extra)
            .log_err(format!("could not start the automation {}", automation.name));
    }
}

fn repo_of(url: &str) -> Option<String> {
    pull_parts(url).map(|(owner, repo, _)| format!("{owner}/{repo}"))
}

fn task_key(store: &Store, pull: &PullCi) -> Option<String> {
    let task = pull.task_id.as_deref()?;
    store.read(|d| {
        let project = d.projects.iter().find(|p| p.id == pull.project_id)?;
        let task = project.tasks.iter().find(|t| t.id == task)?;
        Some(crate::tasks::key_of(project, task))
    })
}

/// The `{{ci.…}}` placeholders of an automation's prompt.
fn values(store: &Store, pull: &PullCi, logs: &[(String, String)]) -> Vec<(&'static str, String)> {
    let failing: Vec<String> = pull
        .checks
        .iter()
        .filter(|c| c.state == CheckState::Failing)
        .map(check_name)
        .collect();
    let log = logs
        .iter()
        .map(|(name, log)| format!("{name}:\n\n```text\n{log}\n```"))
        .collect::<Vec<_>>()
        .join("\n\n");
    vec![
        ("ci.pullRequest", pull.url.clone()),
        ("ci.branch", pull.branch.clone()),
        ("ci.commit", pull.head_sha.clone()),
        ("ci.checks", failing.join(", ")),
        ("ci.log", log),
        ("ci.prompt", fix_prompt(pull, task_key(store, pull).as_deref(), logs)),
    ]
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

/// Every pull request watched, with its checks.
#[tauri::command]
pub fn ci_status(store: State<'_, Store>) -> Vec<PullCi> {
    store.read(|d| d.ci.pulls.clone())
}

/// Looks again now: at one pull request (its link), or at every one.
#[tauri::command]
pub fn ci_refresh(url: Option<String>) {
    ask(url.map(|u| canonical(&u).unwrap_or(u)));
}

/// What Fix it sends: the prompt with the failing logs, and where the agent works when its terminal is open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FixPlan {
    pub url: String,
    pub sha: String,
    pub prompt: String,
    /// The session on the pull request's branch, if there is one.
    pub folder: Option<String>,
}

fn kept(store: &Store, url: &str) -> Result<PullCi> {
    let url = canonical(url).ok_or("Not a pull request AVA watches.")?;
    store
        .read(|d| d.ci.pulls.iter().find(|p| p.url == url).cloned())
        .ok_or_else(|| "AVA has not read this pull request's checks yet.".to_owned())
}

/// A pull request an agent may be sent to fix: not one whose CI could not run at all.
fn fixable(pull: PullCi) -> Result<PullCi> {
    match pull.infra() {
        Some(cause) => Err(format!(
            "Not the code's fault ({}): the CI could not run, so there is nothing for an agent to fix.",
            cause.label().to_lowercase()
        )),
        None => Ok(pull),
    }
}

#[tauri::command]
pub async fn ci_fix_plan(store: State<'_, Store>, url: String) -> Result<FixPlan> {
    let pull = fixable(kept(&store, &url)?)?;
    let key = task_key(&store, &pull);
    let repo = repo_of(&pull.url);
    let folder = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == pull.project_id)
            .and_then(|p| crate::session_groups::on_branch(p, &pull.branch, repo.as_deref()))
            .map(|s| s.folder)
    });
    let logs = {
        let pull = pull.clone();
        crate::github::blocking(move || Ok(failing_logs(&pull))).await?
    };
    Ok(FixPlan {
        prompt: fix_prompt(&pull, key.as_deref(), &logs),
        url: pull.url,
        sha: pull.head_sha,
        folder,
    })
}

fn record_fix(store: &Store, url: &str, sha: &str, auto: bool) -> Result<()> {
    store.write(|d| {
        let pull =
            d.ci.pulls
                .iter_mut()
                .find(|p| p.url == url)
                .ok_or("This pull request is not watched.")?;
        pull.fixes.push(Fix {
            sha: sha.to_owned(),
            at: now(),
            auto,
        });
        Ok(())
    })
}

/// Fix it went to the agent's terminal: counted with the others.
#[tauri::command]
pub fn ci_fix_sent(app: AppHandle, store: State<'_, Store>, url: String, sha: String) -> Result<()> {
    let url = canonical(&url).ok_or("Not a pull request AVA watches.")?;
    record_fix(&store, &url, &sha, false)?;
    let _ = app.emit(EVENT, ());
    Ok(())
}

/// The agent a fix runs on: the session's when it runs headless, else Claude Code when installed, else Codex.
fn fix_agent(store: &Store, pull: &PullCi) -> Result<AgentKind> {
    let repo = repo_of(&pull.url);
    let session_agent = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == pull.project_id)
            .and_then(|p| crate::session_groups::on_branch(p, &pull.branch, repo.as_deref()))
            .and_then(|s| s.agent)
    });
    session_agent
        .into_iter()
        .chain([AgentKind::Claude, AgentKind::Codex])
        .filter(|kind| matches!(kind, AgentKind::Claude | AgentKind::Codex))
        .find(|kind| crate::agents::find_command(*kind).is_some())
        .ok_or_else(|| "Fix it runs on Claude Code or Codex: install one first.".to_owned())
}

/// Fix it without a terminal open: a headless run on the pull request's branch (its session, made when missing),
/// allowed to run commands so it can test and push.
#[tauri::command]
pub async fn ci_fix_run(app: AppHandle, url: String, prompt: String) -> Result<runs::Run> {
    let store = app.state::<Store>();
    let pull = fixable(kept(&store, &url)?)?;
    let agent = fix_agent(&store, &pull)?;
    let folder = {
        let (app, pull) = (app.clone(), pull.clone());
        crate::github::blocking(move || {
            crate::sessions::folder_on_branch(
                &app.state::<Store>(),
                &pull.project_id,
                &pull.branch,
                repo_of(&pull.url).as_deref(),
                pull.task_id.as_deref(),
                agent,
            )
        })
        .await?
    };
    let run = runs::start(
        &app,
        NewRun {
            project_id: Some(pull.project_id.clone()),
            automation_id: None,
            task_id: pull.task_id.clone(),
            title: format!("Fix CI on #{}", pull.number),
            spec: RunSpec {
                agent,
                account: None,
                model: None,
                effort: None,
                place: Place::Session,
                access: Access::Full,
                prompt,
                timeout_minutes: Some(30),
                retries: 0,
                max_turns: None,
                max_budget_usd: None,
                fallback: false,
            },
            folder: Some(folder),
            branch: Some(pull.branch.clone()),
            member_id: None,
            delegation_id: None,
            review: false,
        },
    )?;
    record_fix(&store, &pull.url, &pull.head_sha, false)?;
    let _ = app.emit(EVENT, ());
    Ok(run)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn check(name: &str, state: CheckState) -> Check {
        Check {
            name: name.into(),
            workflow: Some("CI".into()),
            state,
            conclusion: None,
            url: None,
            started_at: None,
            completed_at: None,
            diagnosis: None,
        }
    }

    #[test]
    fn aggregates_the_checks() {
        use CheckState::*;
        assert_eq!(aggregate(&[]), None);
        assert_eq!(aggregate(&[check("a", Passing), check("b", Skipped)]), Passing);
        assert_eq!(aggregate(&[check("a", Passing), check("b", Pending)]), Pending);
        assert_eq!(
            aggregate(&[check("a", Pending), check("b", Failing)]),
            Failing,
            "red wins over pending"
        );
        assert_eq!(aggregate(&[check("a", Skipped)]), None, "skipped alone says nothing");
        assert_eq!(run_state("COMPLETED", "TIMED_OUT"), Failing);
        assert_eq!(run_state("COMPLETED", "CANCELLED"), Skipped);
        assert_eq!(run_state("IN_PROGRESS", ""), Pending);
        assert_eq!(run_state("QUEUED", ""), Pending);
        assert_eq!(status_state("ERROR"), Failing);
        assert_eq!(status_state("EXPECTED"), Pending);
    }

    fn view() -> Value {
        json!({
            "url": "https://github.com/halden/payments-api/pull/91",
            "number": 91,
            "title": "Partial refunds",
            "state": "OPEN",
            "headRefName": "partial-refunds",
            "headRefOid": "4f2c9e1a0b",
            "statusCheckRollup": [
                { "__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "COMPLETED",
                  "conclusion": "FAILURE", "startedAt": "2026-12-12T09:00:00Z",
                  "detailsUrl": "https://github.com/halden/payments-api/actions/runs/111/job/222" },
                // The re-run of `test`: the latest wins.
                { "__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "IN_PROGRESS",
                  "conclusion": "", "startedAt": "2026-12-12T09:10:00Z",
                  "detailsUrl": "https://github.com/halden/payments-api/actions/runs/111/job/333" },
                { "__typename": "CheckRun", "name": "lint", "workflowName": "CI", "status": "COMPLETED",
                  "conclusion": "SUCCESS", "startedAt": "2026-12-12T09:00:00Z" },
                { "__typename": "StatusContext", "context": "Vercel", "state": "SUCCESS",
                  "targetUrl": "https://vercel.com/halden/x" }
            ]
        })
    }

    #[test]
    fn reads_gh_pr_view() {
        let fetched = parse_view(&view()).expect("a pull request");
        assert_eq!(fetched.number, 91);
        assert_eq!(fetched.branch, "partial-refunds");
        assert_eq!(fetched.checks.len(), 3);
        assert_eq!(fetched.checks[0].state, CheckState::Pending, "the re-run");
        assert_eq!(fetched.checks[2].name, "Vercel");
        assert_eq!(aggregate(&fetched.checks), CheckState::Pending);
        assert_eq!(
            canonical("https://github.com/halden/payments-api/pull/91/files#r1").as_deref(),
            Some("https://github.com/halden/payments-api/pull/91")
        );
        assert_eq!(
            canonical("https://gitlab.com/a/sub/b/-/merge_requests/2/diffs#note_1").as_deref(),
            Some("https://gitlab.com/a/sub/b/-/merge_requests/2")
        );
        assert_eq!(canonical("https://github.com/a/b/-/merge_requests/2"), None);
        assert_eq!(canonical("https://gitlab.com/a/b/-/issues/2"), None);
        assert_eq!(
            job_of("https://github.com/o/r/actions/runs/111/job/222?pr=9"),
            Some((111, 222))
        );
        assert_eq!(job_of("https://vercel.com/halden/x"), None);
    }

    #[test]
    fn trims_the_failing_log() {
        let mut log = String::new();
        log.push_str("test\tSet up job\t2026-12-12T09:00:01.0000000Z Runner ready\n");
        for i in 0..200 {
            log.push_str(&format!(
                "test\tRun pnpm test\t2026-12-12T09:01:{:02}.1234567Z line {i}\n",
                i % 60
            ));
        }
        log.push_str("test\tRun pnpm test\t2026-12-12T09:02:00.0000000Z \u{1b}[31mFAIL\u{1b}[0m src/refund.test.ts\n");
        log.push_str(
            "test\tRun pnpm test\t2026-12-12T09:02:01.0000000Z ##[error]Process completed with exit code 1.\n",
        );
        log.push_str("test\tRun pnpm test\t2026-12-12T09:02:01.0000000Z ##[endgroup]\n");
        log.push_str("test\tRun pnpm test\t2026-12-12T09:02:02.0000000Z \n");
        let out = excerpt(&log, LOG_LINES);
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines[0], "… 52 earlier lines cut");
        assert_eq!(lines.len(), LOG_LINES + 1);
        assert_eq!(lines[1], "line 52");
        assert!(!out.contains("Runner ready"), "only the failing step");
        assert!(!out.contains("2026-12-12T"), "no timestamps");
        assert_eq!(lines[lines.len() - 2], "FAIL src/refund.test.ts", "no colours");
        assert_eq!(lines[lines.len() - 1], "Error: Process completed with exit code 1.");
        assert_eq!(excerpt("", 10), "");
        assert_eq!(excerpt("plain line", 10), "plain line");
    }

    fn pull(state: CheckState, sha: &str) -> PullCi {
        let fetched = parse_view(&view()).expect("a pull request");
        let (mut pull, _) = apply(None, fetched, "p", Some("t3".into()), 1);
        pull.state = state;
        pull.head_sha = sha.into();
        pull
    }

    fn fetched(sha: &str, state: CheckState) -> Fetched {
        let mut fetched = parse_view(&view()).expect("a pull request");
        fetched.head_sha = sha.into();
        fetched.checks = vec![check("test", state)];
        fetched
    }

    #[test]
    fn a_failure_is_news_once_per_head() {
        let (red, change) = apply(None, fetched("a1", CheckState::Failing), "p", None, 10);
        assert!(change.failed_now && change.changed);
        assert_eq!(red.failed_at, Some(10));
        // Seen again: no news.
        let (again, change) = apply(Some(&red), fetched("a1", CheckState::Failing), "p", None, 20);
        assert_eq!(
            change,
            Change {
                changed: false,
                failed_now: false
            }
        );
        assert_eq!(again.failed_at, Some(10));
        // A new commit fails too: news again.
        let (next, change) = apply(Some(&again), fetched("b2", CheckState::Failing), "p", None, 30);
        assert!(change.failed_now);
        assert_eq!(next.failed_at, Some(30));
        // Green: the fixes count again from zero.
        let mut fixed = next.clone();
        fixed.fixes.push(Fix {
            sha: "b2".into(),
            at: 31,
            auto: true,
        });
        let (green, change) = apply(Some(&fixed), fetched("c3", CheckState::Passing), "p", None, 40);
        assert!(!change.failed_now);
        assert!(green.fixes.is_empty());
        assert_eq!(green.failed_at, None);
    }

    #[test]
    fn the_guard_stops_loops() {
        let mut red = pull(CheckState::Failing, "a1");
        let fix = |sha: &str| Fix {
            sha: sha.into(),
            at: 0,
            auto: true,
        };
        for _ in 0..MAX_FIXES_PER_HEAD {
            assert!(may_fix_automatically(&red));
            red.fixes.push(fix("a1"));
        }
        assert!(!may_fix_automatically(&red), "three on one commit");
        red.head_sha = "b2".into();
        assert!(may_fix_automatically(&red), "a new commit may be fixed");
        red.fixes.push(fix("b2"));
        assert!(may_fix_automatically(&red));
        red.fixes.push(fix("b2"));
        assert!(!may_fix_automatically(&red), "five in a row");
        // Fixes by hand do not count.
        let mut by_hand = pull(CheckState::Failing, "a1");
        by_hand.fixes = vec![
            Fix {
                auto: false,
                ..fix("a1")
            };
            10
        ];
        assert!(may_fix_automatically(&by_hand));
    }

    #[test]
    fn backs_off_while_nothing_changes() {
        assert_eq!(next_wait(None, CheckState::Pending, false), PENDING_EVERY);
        assert_eq!(next_wait(None, CheckState::Failing, true), SETTLED_FIRST);
        let mut wait = next_wait(None, CheckState::Passing, false);
        for _ in 0..6 {
            wait = next_wait(Some(wait), CheckState::Passing, false);
        }
        assert_eq!(wait, SETTLED_LONGEST);
        assert_eq!(next_wait(Some(wait), CheckState::Passing, true), SETTLED_FIRST);
        assert_eq!(
            next_wait(Some(PENDING_EVERY), CheckState::Passing, false),
            SETTLED_FIRST
        );
    }

    #[test]
    fn the_prompt_carries_the_log() {
        let mut red = pull(CheckState::Failing, "4f2c9e1a0b");
        red.checks = vec![Check {
            url: Some("https://github.com/halden/payments-api/actions/runs/1/job/2".into()),
            ..check("test", CheckState::Failing)
        }];
        let logs = vec![(
            "CI / test".to_owned(),
            "AssertionError: expected 4200 to be 3500".to_owned(),
        )];
        let prompt = fix_prompt(&red, Some("STO-3"), &logs);
        assert!(prompt.starts_with("CI failed on https://github.com/halden/payments-api/pull/91 (#91"));
        assert!(prompt.contains("commit 4f2c9e1"));
        assert!(prompt.contains("- CI / test: https://github.com/halden/payments-api/actions/runs/1/job/2"));
        assert!(prompt.contains("AssertionError: expected 4200 to be 3500"));
        assert!(
            prompt.ends_with("Fix it, push, and report on the task STO-3 (a comment through the boards' MCP server).")
        );
        assert!(fix_prompt(&red, None, &[]).contains("No log could be read"));
    }

    #[test]
    fn watches_tasks_at_work_and_live_sessions() {
        let mut data: Data = serde_json::from_value(json!({
            "projects": [{
                "id": "p", "name": "Store", "createdAt": 1, "path": "/dev/store",
                "sessions": [
                    { "id": "s1", "name": "refunds", "path": "/s/refunds", "branch": "refunds", "base": "main",
                      "createdAt": 1 },
                    { "id": "s2", "name": "tax", "path": "/s/tax", "branch": "tax", "base": "main", "createdAt": 1 }
                ],
                "tasks": [
                    { "id": "t1", "title": "Refunds", "status": "inReview", "createdAt": 1,
                      "pullRequest": "https://github.com/halden/store/pull/42/files" },
                    { "id": "t2", "title": "Done", "status": "done", "createdAt": 1,
                      "pullRequest": "https://github.com/halden/store/pull/40" },
                    { "id": "t3", "title": "GitLab", "status": "inProgress", "createdAt": 1,
                      "pullRequest": "https://gitlab.com/halden/store/-/merge_requests/3" }
                ]
            }]
        }))
        .expect("data");
        let live: HashSet<String> = ["/s/refunds/src".to_owned()].into();
        let watches = watched(&data, &live);
        assert_eq!(watches.len(), 3, "{watches:?}");
        assert_eq!(watches[0].key, "https://github.com/halden/store/pull/42");
        assert_eq!(watches[0].task_id.as_deref(), Some("t1"));
        // A GitLab merge request is watched too, through glab.
        assert_eq!(watches[1].key, "https://gitlab.com/halden/store/-/merge_requests/3");
        assert_eq!(
            watches[2].target,
            Target::Branch {
                branch: "refunds".into(),
                dir: "/s/refunds".into()
            }
        );
        assert!(!watches[0].automated);
        // Once found, the branch is watched by its link; merged, not at all.
        let (found, _) = apply(None, fetched("a1", CheckState::Passing), "p", None, 1);
        data.ci.pulls.push(PullCi {
            branch: "refunds".into(),
            ..found
        });
        let watches = watched(&data, &live);
        assert_eq!(watches[2].key, "https://github.com/halden/payments-api/pull/91");
        data.ci.pulls[0].pull_state = PullState::Merged;
        assert_eq!(watched(&data, &live).len(), 2);
    }

    #[test]
    fn tells_the_ci_failing_from_the_code_failing() {
        // GitHub's annotations.
        let billing = "The job was not started because recent account payments have failed or your spending limit \
                       needs to be increased. Please check the 'Billing & plans' section in your settings.";
        assert_eq!(infra_of(billing), Some(Infra::Billing));
        assert_eq!(
            infra_of("The job was not started because your account is locked due to a billing issue."),
            Some(Infra::Billing)
        );
        assert_eq!(
            infra_of("The job was not acquired by Runner of type hosted even after multiple attempts"),
            Some(Infra::Runner)
        );
        assert_eq!(infra_of("The operation was canceled."), Some(Infra::Cancelled));
        assert_eq!(infra_of("Process completed with exit code 1."), None);
        // GitLab's failure reasons.
        assert_eq!(infra_of("ci_quota_exceeded"), Some(Infra::Billing));
        assert_eq!(infra_of("runner_system_failure"), Some(Infra::Runner));
        assert_eq!(infra_of("script_failure"), None);

        // A project's own failure that speaks of billing or spending limits stays the code's.
        assert_eq!(infra_of("billing.test.ts: expected the spending limit to be 500"), None);
        assert_eq!(infra_of("no runner available in the test fixtures"), None);
        assert_eq!(infra_of("api_failure in the payments client"), None);

        let annotations = json!([
            { "annotation_level": "warning", "message": "Node 16 is deprecated" },
            { "annotation_level": "failure", "message": billing }
        ]);
        let found = diagnosis_of(&annotations);
        assert_eq!(found.infra, Some(Infra::Billing));
        assert!(found.message.unwrap().starts_with("The job was not started"));
        // A step ran and failed: the code's, whatever else was said.
        let ran = json!([
            { "annotation_level": "failure", "message": "Process completed with exit code 1." },
            { "annotation_level": "failure", "message": billing }
        ]);
        assert_eq!(diagnosis_of(&ran).infra, None);
        // A timeout cancels the job: the code's (a hung test), not a cancelled run.
        let timeout = json!([
            { "annotation_level": "failure",
              "message": "The job running on runner GitHub Actions 2 has exceeded the maximum execution time of 10 minutes." },
            { "annotation_level": "failure", "message": "The operation was canceled." }
        ]);
        assert_eq!(diagnosis_of(&timeout).infra, None);
        let cancelled = json!([{ "annotation_level": "failure", "message": "The operation was canceled." }]);
        assert_eq!(diagnosis_of(&cancelled).infra, Some(Infra::Cancelled));
        let code =
            diagnosis_of(&json!([{ "annotation_level": "failure", "message": "Process completed with exit code 1." }]));
        assert_eq!(
            code,
            Diagnosis {
                infra: None,
                message: Some("Process completed with exit code 1.".into())
            }
        );
        assert_eq!(diagnosis_of(&json!([])), Diagnosis::default());
    }

    #[test]
    fn a_pull_red_only_from_the_ci_is_not_the_codes_fault() {
        let read = |infra| Diagnosis { infra, message: None };
        let mut red = pull(CheckState::Failing, "a1");
        red.checks = vec![
            Check {
                diagnosis: Some(read(Some(Infra::Runner))),
                ..check("test", CheckState::Failing)
            },
            Check {
                diagnosis: Some(read(Some(Infra::Billing))),
                ..check("lint", CheckState::Failing)
            },
            check("build", CheckState::Passing),
        ];
        assert_eq!(red.infra(), Some(Infra::Billing), "billing says the most");
        // One failure not read yet, or the code's: an agent may fix it.
        red.checks[1].diagnosis = None;
        assert_eq!(red.infra(), None);
        red.checks[1].diagnosis = Some(read(None));
        assert_eq!(red.infra(), None);
        assert!(fixable(red.clone()).is_ok());
        red.checks.truncate(1);
        assert!(
            fixable(red.clone())
                .unwrap_err()
                .starts_with("Not the code's fault (no runner)")
        );
        red.state = CheckState::Passing;
        assert_eq!(red.infra(), None);
    }

    #[test]
    fn reads_failures_until_one_is_the_codes() {
        let job = |n: u64| Check {
            url: Some(format!("https://github.com/o/r/actions/runs/1/job/{n}")),
            ..check(&format!("job {n}"), CheckState::Failing)
        };
        let billing = json!([{ "annotation_level": "failure",
                               "message": "The job was not started because your account is locked due to a billing issue." }]);
        let code = json!([{ "annotation_level": "failure", "message": "Process completed with exit code 1." }]);
        // A matrix of 8 jobs all out of credit: every one read, the pull request is not the code's.
        let mut checks: Vec<Check> = (1..=8).map(job).collect();
        let mut calls = 0;
        diagnose_with(&mut checks, |_| {
            calls += 1;
            Ok(billing.clone())
        });
        assert_eq!(calls, 8);
        let mut red = pull(CheckState::Failing, "a1");
        red.checks = checks;
        assert_eq!(red.infra(), Some(Infra::Billing));
        // The second is the code's: the rest are not read, now or on the next look.
        let mut checks: Vec<Check> = (1..=8).map(job).collect();
        let mut calls = 0;
        diagnose_with(&mut checks, |n| {
            calls += 1;
            Ok(if n == 2 { code.clone() } else { billing.clone() })
        });
        assert_eq!(calls, 2);
        diagnose_with(&mut checks, |_| {
            calls += 1;
            Ok(billing.clone())
        });
        assert_eq!(calls, 2);
        red.checks = checks;
        assert_eq!(red.infra(), None);
    }

    #[test]
    fn what_was_read_stays_with_its_job() {
        let mut kept = pull(CheckState::Failing, "a1");
        kept.checks = vec![Check {
            url: Some("https://github.com/o/r/actions/runs/1/job/2".into()),
            diagnosis: Some(Diagnosis {
                infra: Some(Infra::Billing),
                message: None,
            }),
            ..check("test", CheckState::Failing)
        }];
        let mut same = vec![Check {
            url: Some("https://github.com/o/r/actions/runs/1/job/2".into()),
            ..check("test", CheckState::Failing)
        }];
        carry_diagnoses(Some(&kept), &mut same);
        assert_eq!(same[0].diagnosis.as_ref().and_then(|d| d.infra), Some(Infra::Billing));
        // A re-run is a new job: read again.
        let mut rerun = vec![Check {
            url: Some("https://github.com/o/r/actions/runs/1/job/9".into()),
            ..check("test", CheckState::Failing)
        }];
        carry_diagnoses(Some(&kept), &mut rerun);
        assert_eq!(rerun[0].diagnosis, None);
    }

    #[test]
    fn reads_a_gitlab_merge_request() {
        let url = "https://gitlab.halden.dev/payments/api/-/merge_requests/7";
        let mr = json!({ "iid": 7, "title": "Refunds", "state": "opened", "source_branch": "refunds",
                         "sha": "9e8d", "head_pipeline": { "id": 55 } });
        let jobs = json!([
            { "name": "test", "stage": "test", "status": "failed", "failure_reason": "ci_quota_exceeded",
              "web_url": "https://gitlab.halden.dev/payments/api/-/jobs/1", "started_at": "2026-12-12T09:00:00Z" },
            { "name": "lint", "stage": "test", "status": "failed", "allow_failure": true,
              "failure_reason": "script_failure" },
            { "name": "build", "stage": "build", "status": "success" },
            { "name": "deploy", "stage": "deploy", "status": "manual" }
        ]);
        let fetched = parse_merge_request(url, &mr, &jobs).expect("a merge request");
        assert_eq!((fetched.number, fetched.branch.as_str()), (7, "refunds"));
        assert_eq!(fetched.url, url);
        let states: Vec<CheckState> = fetched.checks.iter().map(|c| c.state).collect();
        assert_eq!(
            states,
            [
                CheckState::Failing,
                CheckState::Skipped,
                CheckState::Passing,
                CheckState::Skipped
            ]
        );
        let test = &fetched.checks[0];
        assert_eq!(test.workflow.as_deref(), Some("test"));
        assert_eq!(
            test.diagnosis,
            Some(Diagnosis {
                infra: Some(Infra::Billing),
                message: Some("ci quota exceeded".into())
            })
        );
        let (pull, change) = apply(None, fetched, "p", None, 1);
        assert!(change.failed_now);
        assert_eq!(pull.infra(), Some(Infra::Billing));
        assert_eq!(merge_request_parts("https://github.com/a/b/pull/1"), None);
    }

    #[test]
    fn old_files_load_without_ci() {
        let data: Data = serde_json::from_str("{}").expect("data");
        assert!(data.ci.pulls.is_empty());
    }
}
