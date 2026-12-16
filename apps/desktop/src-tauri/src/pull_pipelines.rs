//! A pull request's or a merge request's pipelines in AVA's dialog: GitHub Actions' workflow runs on its head commit
//! (through `gh`), or GitLab CI's pipelines of the merge request (through GitLab's API); their jobs by stage, a job's
//! log, and retrying or cancelling a pipeline or a job (playing a manual one on GitLab).

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::ci::{CheckState, pull_parts, run_gh, run_state};
use crate::github;
use crate::gitlab::{self};
use crate::gitlab_mr::{self, MrRef, job_state};

type Result<T> = std::result::Result<T, String>;

/// A job's log shows its last lines, this many.
const LOG_LINES: usize = 3000;
/// The newest pipelines shown.
const PIPELINES: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PipelineJob {
    pub id: String,
    pub name: String,
    /// GitLab's stage; none on GitHub.
    pub stage: Option<String>,
    pub state: CheckState,
    /// The provider's word: `in_progress`, `failure`, `success`, `manual`…
    pub status: String,
    pub url: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub can_retry: bool,
    pub can_cancel: bool,
    /// A manual GitLab job that waits to be started.
    pub can_play: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pipeline {
    pub id: String,
    /// The workflow's name on GitHub; `Pipeline #id` on GitLab.
    pub name: String,
    pub state: CheckState,
    pub status: String,
    pub url: Option<String>,
    pub created_at: Option<String>,
    /// What started it: `pull_request`, `push`, `merge_request_event`…
    pub event: Option<String>,
    pub jobs: Vec<PipelineJob>,
    pub can_retry: bool,
    pub can_cancel: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Retry,
    Cancel,
    Play,
}

fn text(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn some_text(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn id_of(value: &Value) -> String {
    value
        .get("id")
        .and_then(Value::as_u64)
        .map(|n| n.to_string())
        .unwrap_or_default()
}

/// An id AVA puts in a path: digits only.
fn numeric(id: &str) -> Result<&str> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("This is not a pipeline or a job.".into());
    }
    Ok(id)
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub Actions

/// A workflow run's state: still going, else what it concluded.
fn github_state(v: &Value) -> CheckState {
    run_state(&text(v, "/status"), &text(v, "/conclusion"))
}

fn github_word(v: &Value) -> String {
    let status = text(v, "/status");
    if status == "completed" {
        some_text(v, "/conclusion").unwrap_or(status)
    } else {
        status
    }
}

/// A run's jobs (`actions/runs/<id>/jobs`).
pub(crate) fn github_jobs(answer: &Value) -> Vec<PipelineJob> {
    answer
        .get("jobs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|j| {
            let done = text(j, "/status") == "completed";
            PipelineJob {
                id: id_of(j),
                name: text(j, "/name"),
                stage: None,
                state: github_state(j),
                status: github_word(j),
                url: some_text(j, "/html_url"),
                started_at: some_text(j, "/started_at"),
                completed_at: some_text(j, "/completed_at"),
                can_retry: done,
                // GitHub cancels a whole run, not one job.
                can_cancel: false,
                can_play: false,
            }
        })
        .collect()
}

/// A head commit's workflow runs (`actions/runs?head_sha=`), newest first, jobs to be filled.
pub(crate) fn github_runs(answer: &Value) -> Vec<Pipeline> {
    answer
        .get("workflow_runs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| {
            let done = text(r, "/status") == "completed";
            Pipeline {
                id: id_of(r),
                name: some_text(r, "/name").unwrap_or_else(|| "Workflow".into()),
                state: github_state(r),
                status: github_word(r),
                url: some_text(r, "/html_url"),
                created_at: some_text(r, "/created_at"),
                event: some_text(r, "/event"),
                jobs: Vec::new(),
                can_retry: done,
                can_cancel: !done,
            }
        })
        .collect()
}

fn gh_json(args: &[&str]) -> Result<Value> {
    let mut all = vec!["api"];
    all.extend_from_slice(args);
    let out = run_gh(&all, None)?;
    if out.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&out).map_err(|e| format!("gh answered something else: {e}"))
}

fn github_repo(url: &str) -> Result<(String, String, u64)> {
    pull_parts(url).ok_or_else(|| "This is not a GitHub pull request link.".to_owned())
}

fn github_pipelines(url: &str) -> Result<Vec<Pipeline>> {
    let (owner, repo, number) = github_repo(url)?;
    let pull = gh_json(&[&format!("repos/{owner}/{repo}/pulls/{number}")])?;
    let sha = text(&pull, "/head/sha");
    if sha.is_empty() {
        return Ok(Vec::new());
    }
    let runs = gh_json(&[&format!("repos/{owner}/{repo}/actions/runs?head_sha={sha}&per_page=30")])?;
    let mut runs = github_runs(&runs);
    for run in &mut runs {
        let jobs = gh_json(&[&format!(
            "repos/{owner}/{repo}/actions/runs/{}/jobs?per_page=100",
            run.id
        )])?;
        run.jobs = github_jobs(&jobs);
    }
    Ok(runs)
}

fn github_log(url: &str, job: &str) -> Result<String> {
    let (owner, repo, _) = github_repo(url)?;
    let log = run_gh(&["api", &format!("repos/{owner}/{repo}/actions/jobs/{job}/logs")], None)?;
    Ok(last_lines(
        log.lines().filter_map(crate::ci::clean).collect(),
        LOG_LINES,
    ))
}

fn github_run_action(url: &str, run: &str, action: Action) -> Result<()> {
    let (owner, repo, _) = github_repo(url)?;
    let base = format!("repos/{owner}/{repo}/actions/runs/{run}");
    let tail = match action {
        Action::Cancel => "/cancel".to_owned(),
        Action::Retry => {
            let state = gh_json(&[&base])?;
            // A failed run reruns its failed jobs; another reruns whole.
            if matches!(
                text(&state, "/conclusion").as_str(),
                "failure" | "cancelled" | "timed_out"
            ) {
                "/rerun-failed-jobs".to_owned()
            } else {
                "/rerun".to_owned()
            }
        }
        Action::Play => return Err("GitHub Actions has no manual jobs to start here.".into()),
    };
    gh_json(&["-X", "POST", &format!("{base}{tail}")]).map(|_| ())
}

fn github_job_action(url: &str, job: &str, action: Action) -> Result<()> {
    let (owner, repo, _) = github_repo(url)?;
    match action {
        Action::Retry => {
            gh_json(&["-X", "POST", &format!("repos/{owner}/{repo}/actions/jobs/{job}/rerun")]).map(|_| ())
        }
        Action::Cancel => Err("GitHub cancels a whole workflow run, not one job: cancel the run.".into()),
        Action::Play => Err("GitHub Actions has no manual jobs to start here.".into()),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// GitLab CI

const RUNNING: [&str; 7] = [
    "created",
    "waiting_for_resource",
    "preparing",
    "pending",
    "running",
    "scheduled",
    "waiting_for_callback",
];

/// A merge request's pipelines (`…/pipelines`), newest first, jobs to be filled.
pub(crate) fn gitlab_pipelines_of(list: &Value) -> Vec<Pipeline> {
    list.as_array()
        .into_iter()
        .flatten()
        .take(PIPELINES)
        .map(|p| {
            let status = text(p, "/status");
            let id = id_of(p);
            Pipeline {
                name: format!("Pipeline #{id}"),
                id,
                state: job_state(&status, false),
                can_retry: matches!(status.as_str(), "failed" | "canceled"),
                can_cancel: RUNNING.contains(&status.as_str()),
                status,
                url: some_text(p, "/web_url"),
                created_at: some_text(p, "/created_at"),
                event: some_text(p, "/source"),
                jobs: Vec::new(),
            }
        })
        .collect()
}

/// A pipeline's jobs, in the pipeline's order (GitLab lists the newest first).
pub(crate) fn gitlab_jobs_of(list: &Value) -> Vec<PipelineJob> {
    let mut jobs: Vec<&Value> = list.as_array().into_iter().flatten().collect();
    jobs.sort_by_key(|j| j.get("id").and_then(Value::as_u64).unwrap_or(0));
    jobs.into_iter()
        .map(|j| {
            let status = text(j, "/status");
            let allow = j.get("allow_failure").and_then(Value::as_bool).unwrap_or(false);
            PipelineJob {
                id: id_of(j),
                name: text(j, "/name"),
                stage: some_text(j, "/stage"),
                state: job_state(&status, allow),
                can_retry: matches!(status.as_str(), "failed" | "canceled" | "success"),
                can_cancel: RUNNING.contains(&status.as_str()),
                can_play: status == "manual",
                status,
                url: some_text(j, "/web_url"),
                started_at: some_text(j, "/started_at"),
                completed_at: some_text(j, "/finished_at"),
            }
        })
        .collect()
}

fn mr(url: &str) -> Result<MrRef> {
    gitlab_mr::parse(url).ok_or_else(|| "This is not a GitLab merge request link.".to_owned())
}

async fn gitlab_pipelines(url: &str) -> Result<Vec<Pipeline>> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let token = token.as_deref();
    let client = gitlab::client()?;
    let list: Value = gitlab::get(&client, &r.host, token, &r.api("/pipelines")).await?;
    let mut pipelines = gitlab_pipelines_of(&list);
    for pipeline in &mut pipelines {
        let path = format!("{}/pipelines/{}/jobs?per_page=100", r.project(), pipeline.id);
        let jobs: Value = gitlab::get(&client, &r.host, token, &path).await?;
        pipeline.jobs = gitlab_jobs_of(&jobs);
    }
    Ok(pipelines)
}

async fn gitlab_log(url: &str, job: &str) -> Result<String> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let client = gitlab::client()?;
    let path = format!("{}/jobs/{job}/trace", r.project());
    let bytes = gitlab::get_raw(&client, &r.host, token.as_deref(), &path)
        .await?
        .ok_or("GitLab has no log for this job.")?;
    Ok(gitlab_mr::excerpt(&String::from_utf8_lossy(&bytes), LOG_LINES))
}

async fn gitlab_action(url: &str, kind: &str, id: &str, action: Action) -> Result<()> {
    let r = mr(url)?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let verb = match (kind, action) {
        (_, Action::Retry) => "retry",
        (_, Action::Cancel) => "cancel",
        ("jobs", Action::Play) => "play",
        _ => return Err("A pipeline is not started by hand: play its manual jobs.".into()),
    };
    let path = format!("{}/{kind}/{id}/{verb}", r.project());
    gitlab_mr::write(&client, &r.host, &token, "POST", &path, json!({})).await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

/// Its last `max` lines, a word on how many were cut.
fn last_lines(lines: Vec<String>, max: usize) -> String {
    let mut end = lines.len();
    while end > 0 && lines[end - 1].trim().is_empty() {
        end -= 1;
    }
    let cut = end.saturating_sub(max);
    let mut out = String::new();
    if cut > 0 {
        out.push_str(&format!("… {cut} earlier lines cut\n"));
    }
    out.push_str(&lines[cut..end].join("\n"));
    out
}

/// Its pipelines: GitHub Actions' runs on its head commit, or the merge request's GitLab pipelines, newest first.
#[tauri::command]
pub async fn pull_pipelines(url: String) -> Result<Vec<Pipeline>> {
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_pipelines(&url).await;
    }
    github::blocking(move || github_pipelines(&url)).await
}

/// A job's log, its last lines, cleaned of colours and markers.
#[tauri::command]
pub async fn pull_job_log(url: String, job_id: String) -> Result<String> {
    let job = numeric(&job_id)?.to_owned();
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_log(&url, &job).await;
    }
    github::blocking(move || github_log(&url, &job)).await
}

/// Retries or cancels a pipeline (a GitHub workflow run).
#[tauri::command]
pub async fn pull_pipeline_action(url: String, pipeline_id: String, action: Action) -> Result<Vec<Pipeline>> {
    let id = numeric(&pipeline_id)?.to_owned();
    if gitlab_mr::parse(&url).is_some() {
        gitlab_action(&url, "pipelines", &id, action).await?;
        crate::ci::ci_refresh(Some(url.clone()));
        return gitlab_pipelines(&url).await;
    }
    github::blocking(move || {
        github_run_action(&url, &id, action)?;
        crate::ci::ci_refresh(Some(url.clone()));
        github_pipelines(&url)
    })
    .await
}

/// Retries, cancels or (GitLab, a manual one) starts a job.
#[tauri::command]
pub async fn pull_job_action(url: String, job_id: String, action: Action) -> Result<Vec<Pipeline>> {
    let id = numeric(&job_id)?.to_owned();
    if gitlab_mr::parse(&url).is_some() {
        gitlab_action(&url, "jobs", &id, action).await?;
        crate::ci::ci_refresh(Some(url.clone()));
        return gitlab_pipelines(&url).await;
    }
    github::blocking(move || {
        github_job_action(&url, &id, action)?;
        crate::ci::ci_refresh(Some(url.clone()));
        github_pipelines(&url)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_github_runs_and_jobs() {
        let runs = github_runs(&json!({ "workflow_runs": [
            { "id": 11, "name": "CI", "status": "in_progress", "conclusion": null, "event": "pull_request", "html_url": "https://github.com/halden/store/actions/runs/11" },
            { "id": 10, "name": "Deploy preview", "status": "completed", "conclusion": "failure" }
        ] }));
        assert_eq!(runs[0].state, CheckState::Pending);
        assert!(runs[0].can_cancel && !runs[0].can_retry);
        assert_eq!(runs[1].status, "failure");
        assert!(runs[1].can_retry);
        let jobs = github_jobs(&json!({ "jobs": [
            { "id": 5, "name": "test", "status": "completed", "conclusion": "success" },
            { "id": 6, "name": "lint", "status": "queued", "conclusion": null }
        ] }));
        assert_eq!(jobs[0].state, CheckState::Passing);
        assert!(jobs[0].can_retry && !jobs[1].can_retry);
    }

    #[test]
    fn reads_gitlab_pipelines_and_jobs() {
        let pipelines = gitlab_pipelines_of(&json!([
            { "id": 902, "status": "running", "source": "merge_request_event", "web_url": "https://gitlab.com/x/-/pipelines/902" },
            { "id": 901, "status": "failed" }
        ]));
        assert_eq!(pipelines[0].name, "Pipeline #902");
        assert!(pipelines[0].can_cancel && pipelines[1].can_retry);
        let jobs = gitlab_jobs_of(&json!([
            { "id": 3, "name": "deploy", "stage": "deploy", "status": "manual" },
            { "id": 1, "name": "build", "stage": "build", "status": "success" },
            { "id": 2, "name": "lint", "stage": "test", "status": "failed", "allow_failure": true }
        ]));
        assert_eq!(jobs[0].name, "build");
        assert_eq!(jobs[1].state, CheckState::Skipped);
        assert!(jobs[2].can_play);
    }

    #[test]
    fn keeps_the_last_lines() {
        let lines = vec!["a".to_owned(), "b".to_owned(), "c".to_owned(), String::new()];
        assert_eq!(last_lines(lines, 2), "… 1 earlier lines cut\nb\nc");
        assert!(numeric("12").is_ok() && numeric("1/../2").is_err());
    }
}
