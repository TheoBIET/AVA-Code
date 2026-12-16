//! The forge's side of the workflow rules: what GitHub and GitLab say of the pull requests and merge requests linked to
//! tasks, during their review and after their merge, so automations (automations.rs) move tasks without an agent: MR
//! merged → Waiting for tag, tag made → Waiting for release, deployed to staging → Testing in staging, released → Done.
//!
//! What is followed: each pull request of a task, in a project with an automation on a forge trigger, until it is
//! closed, or merged and everything the project's rules wait for has come (or `FOLLOW_FOR` after the merge). After the
//! merge, only what holds the merge commit counts: the first tag made since (its commit has the merge in its history),
//! the first release published since (its tag holds it), the merge commit's own pipeline, and the deployments to the
//! environments the rules name (each failure until the first success, then that success).
//!
//! GitHub is read through `gh` (it signs in by itself); GitLab through its API with the GitLab CLI's token, only for a
//! host whose account is connected in Settings: otherwise the merge request is skipped. Polled every few minutes, in
//! the background too (rules work while AVA is not in front), with no agent and no token spent.
//!
//! Kept in `Data::forge` (this Mac's), written only when something changed, so a restart fires nothing twice. A rule
//! answers only what happened after it was made (`automations::answering`): one made today does not move the tasks
//! merged last week.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::automations::{ForgeEvent, Outcome, Trigger};
use crate::ci::{self, PullState};
use crate::projects::now;
use crate::store::{Data, Store};

type Result<T> = std::result::Result<T, String>;

/// How long after its merge a pull request is followed, at most; and how far back a done task is looked at.
const FOLLOW_FOR: u64 = 30 * 24 * 60 * 60 * 1000;
/// A tag, a release or a deployment this long before the merge still counts: the forge's clocks differ a little.
const SLACK: u64 = 5 * 60 * 1000;
const OPEN_EVERY: Duration = Duration::from_secs(3 * 60);
const MERGED_EVERY: Duration = Duration::from_secs(5 * 60);
const ERROR_EVERY: Duration = Duration::from_secs(15 * 60);
/// A merge request on a GitLab host whose account is not connected.
const SKIPPED_EVERY: Duration = Duration::from_secs(30 * 60);
const TICK: Duration = Duration::from_secs(20);
/// The answers to "does this hold the merge?" kept in memory, at most.
const KNOWN_MAX: usize = 5000;

// ---------------------------------------------------------------------------------------------------------------
// What is kept

/// Something found after the merge: a tag or a release, by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub name: String,
    /// When it was made, in milliseconds.
    pub at: u64,
}

/// How a pipeline ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub outcome: Outcome,
    pub at: u64,
}

/// A deployment that holds the merge and ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub id: String,
    pub environment: String,
    pub outcome: Outcome,
    pub at: u64,
}

/// A task's pull request or merge request, as the forge last said.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Followed {
    pub url: String,
    pub project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub state: PullState,
    #[serde(default)]
    pub merged_at: Option<u64>,
    /// The commit the merge made on the target branch (the squashed one, or the head for a fast-forward).
    #[serde(default)]
    pub merge_sha: Option<String>,
    #[serde(default)]
    pub closed_at: Option<u64>,
    #[serde(default)]
    pub tag: Option<Found>,
    #[serde(default)]
    pub release: Option<Found>,
    #[serde(default)]
    pub pipeline: Option<Ended>,
    /// Per environment: its failures until its first success, then that success.
    #[serde(default)]
    pub deployments: Vec<Deployment>,
}

/// Every pull request followed, in `ava.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgeState {
    #[serde(default)]
    pub pulls: Vec<Followed>,
}

// ---------------------------------------------------------------------------------------------------------------
// What to follow

/// What a project's rules wait for after a merge.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Wants {
    /// Any forge trigger at all.
    pub any: bool,
    pub tag: bool,
    pub release: bool,
    pub pipeline: bool,
    pub environments: Vec<String>,
}

pub(crate) fn wants(data: &Data, project_id: &str) -> Wants {
    let mut wants = Wants::default();
    for automation in data
        .automations
        .iter()
        .filter(|a| a.enabled && a.project_id.as_deref() == Some(project_id) && a.trigger.is_forge())
    {
        wants.any = true;
        match &automation.trigger {
            Trigger::Tagged => wants.tag = true,
            Trigger::Released => wants.release = true,
            Trigger::Pipeline { .. } => wants.pipeline = true,
            Trigger::Deployed { environment, .. } => {
                let environment = environment.trim();
                if !environment.is_empty() && !wants.environments.iter().any(|e| e.eq_ignore_ascii_case(environment)) {
                    wants.environments.push(environment.to_owned());
                }
            }
            _ => {}
        }
    }
    wants
}

fn succeeded_in(followed: &Followed, environment: &str) -> bool {
    followed
        .deployments
        .iter()
        .any(|d| d.environment.eq_ignore_ascii_case(environment) && d.outcome == Outcome::Succeeded)
}

/// Whether nothing more is to come for the rules: closed, or merged with all they wait for found, or merged long ago.
pub(crate) fn finished(followed: &Followed, wants: &Wants, now: u64) -> bool {
    match followed.state {
        PullState::Open => false,
        PullState::Closed => true,
        PullState::Merged => {
            followed.merged_at.is_some_and(|at| now.saturating_sub(at) > FOLLOW_FOR)
                || ((!wants.tag || followed.tag.is_some())
                    && (!wants.release || followed.release.is_some())
                    && (!wants.pipeline || followed.pipeline.is_some_and(|p| p.outcome == Outcome::Succeeded))
                    && wants.environments.iter().all(|e| succeeded_in(followed, e)))
        }
    }
}

/// A pull request to look at.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Follow {
    pub key: String,
    pub url: String,
    pub project_id: String,
    pub task_id: String,
    pub wants: Wants,
    pub kept: Option<Followed>,
    /// For a GitLab merge request: whether its host's account is connected.
    pub linked: bool,
}

/// The pull requests to look at: the tasks' in projects with forge rules, until finished. A done task not changed for
/// `FOLLOW_FOR` is not looked at a first time.
pub(crate) fn follows(data: &Data, now: u64) -> Vec<Follow> {
    let mut out = Vec::new();
    for project in &data.projects {
        let wants = wants(data, &project.id);
        if !wants.any {
            continue;
        }
        for task in project.tasks.iter().filter(|t| !t.archived) {
            let last_change = task
                .activity
                .iter()
                .map(|a| a.at)
                .max()
                .unwrap_or(0)
                .max(task.created_at);
            let stale = crate::workflow::is_done(project, &task.status) && now.saturating_sub(last_change) > FOLLOW_FOR;
            for url in task.pulls().iter().filter_map(|u| ci::canonical(u)) {
                let kept = data
                    .forge
                    .pulls
                    .iter()
                    .find(|p| p.url == url && p.task_id == task.id)
                    .cloned();
                if kept.as_ref().is_some_and(|k| finished(k, &wants, now)) || (kept.is_none() && stale) {
                    continue;
                }
                let linked = crate::gitlab_mr::parse(&url).is_none_or(|r| {
                    data.settings
                        .gitlab
                        .iter()
                        .any(|a| a.host.eq_ignore_ascii_case(&r.host))
                });
                out.push(Follow {
                    key: format!("{} {url}", task.id),
                    url,
                    project_id: project.id.clone(),
                    task_id: task.id.clone(),
                    wants: wants.clone(),
                    kept,
                    linked,
                });
            }
        }
    }
    out
}

/// What happened between two looks, in the order it happened, each with its time.
pub(crate) fn events(before: Option<&Followed>, now: &Followed) -> Vec<(ForgeEvent, u64)> {
    let was = before.cloned().unwrap_or_default();
    let mut out = Vec::new();
    if now.state == PullState::Merged && was.state != PullState::Merged {
        out.push((ForgeEvent::Merged, now.merged_at.unwrap_or_default()));
    }
    if now.state == PullState::Closed && was.state != PullState::Closed {
        out.push((ForgeEvent::Closed, now.closed_at.unwrap_or_default()));
    }
    if let Some(pipeline) = now.pipeline
        && was.pipeline.map(|p| p.outcome) != Some(pipeline.outcome)
    {
        out.push((ForgeEvent::Pipeline(pipeline.outcome), pipeline.at));
    }
    if let Some(tag) = &now.tag
        && was.tag.is_none()
    {
        out.push((ForgeEvent::Tagged(tag.name.clone()), tag.at));
    }
    if let Some(release) = &now.release
        && was.release.is_none()
    {
        out.push((ForgeEvent::Released(release.name.clone()), release.at));
    }
    for deployment in &now.deployments {
        if !was.deployments.iter().any(|d| d.id == deployment.id) {
            out.push((
                ForgeEvent::Deployed {
                    environment: deployment.environment.clone(),
                    outcome: deployment.outcome,
                },
                deployment.at,
            ));
        }
    }
    out.sort_by_key(|(_, at)| *at);
    out
}

/// The `{{forge.…}}` placeholders of a rule's comment or prompt.
fn values(followed: &Followed, event: &ForgeEvent) -> Vec<(&'static str, String)> {
    let mut values = vec![
        ("forge.pullRequest", followed.url.clone()),
        ("forge.commit", followed.merge_sha.clone().unwrap_or_default()),
        (
            "forge.tag",
            followed.tag.as_ref().map(|t| t.name.clone()).unwrap_or_default(),
        ),
        (
            "forge.release",
            followed.release.as_ref().map(|r| r.name.clone()).unwrap_or_default(),
        ),
    ];
    if let ForgeEvent::Deployed { environment, .. } = event {
        values.push(("forge.environment", environment.clone()));
    }
    values
}

// ---------------------------------------------------------------------------------------------------------------
// The forge's answers

/// A tag, a release or a deployment that may hold the merge: its name, what to compare with the merge commit (a tag's
/// name, a deployment's commit) and when it was made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Candidate {
    pub id: String,
    pub name: String,
    pub reference: String,
    pub at: u64,
}

/// Those made since the merge (`SLACK` aside), oldest first.
pub(crate) fn since_merge(mut candidates: Vec<Candidate>, merged_at: u64) -> Vec<Candidate> {
    candidates.retain(|c| c.at + SLACK >= merged_at);
    candidates.sort_by_key(|c| c.at);
    candidates
}

fn millis(value: &Value) -> Option<u64> {
    let text = value.as_str()?;
    let time = chrono::DateTime::parse_from_rfc3339(text.trim()).ok()?;
    u64::try_from(time.timestamp_millis()).ok()
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned).filter(|s| !s.is_empty())
}

/// `gh pr view --json state,mergedAt,closedAt,mergeCommit` into the followed pull request.
pub(crate) fn github_pull(view: &Value, followed: &mut Followed) {
    match view["state"].as_str().unwrap_or_default() {
        "MERGED" => {
            followed.state = PullState::Merged;
            followed.merged_at = millis(&view["mergedAt"]).or(Some(now()));
            followed.merge_sha = text(&view["mergeCommit"]["oid"]);
        }
        "CLOSED" => {
            followed.state = PullState::Closed;
            followed.closed_at = millis(&view["closedAt"]).or(Some(now()));
        }
        _ => followed.state = PullState::Open,
    }
}

/// The tags of GitHub's GraphQL `refs` answer: an annotated tag's date, else its commit's.
pub(crate) fn github_tags(answer: &Value) -> Vec<Candidate> {
    answer["data"]["repository"]["refs"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|node| {
            let name = text(&node["name"])?;
            let target = &node["target"];
            let at = millis(&target["tagger"]["date"])
                .or_else(|| millis(&target["committedDate"]))
                .or_else(|| millis(&target["target"]["committedDate"]))?;
            Some(Candidate {
                id: name.clone(),
                reference: name.clone(),
                name,
                at,
            })
        })
        .collect()
}

/// The published releases of `GET /repos/{repo}/releases` (no drafts).
pub(crate) fn github_releases(answer: &Value) -> Vec<Candidate> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| !r["draft"].as_bool().unwrap_or(false))
        .filter_map(|r| {
            let tag = text(&r["tag_name"])?;
            Some(Candidate {
                id: tag.clone(),
                name: text(&r["name"]).unwrap_or_else(|| tag.clone()),
                reference: tag,
                at: millis(&r["published_at"])?,
            })
        })
        .collect()
}

/// How the workflow runs of a commit (`GET /repos/{repo}/actions/runs?head_sha=`) ended: `None` while one runs, or
/// before any.
pub(crate) fn github_pipeline(answer: &Value) -> Option<Ended> {
    let runs = answer["workflow_runs"].as_array()?;
    if runs.is_empty() || runs.iter().any(|r| r["status"].as_str() != Some("completed")) {
        return None;
    }
    let at = runs.iter().filter_map(|r| millis(&r["updated_at"])).max()?;
    let conclusions: Vec<&str> = runs.iter().filter_map(|r| r["conclusion"].as_str()).collect();
    let outcome = if conclusions
        .iter()
        .any(|c| matches!(*c, "failure" | "timed_out" | "startup_failure"))
    {
        Outcome::Failed
    } else if conclusions.contains(&"success") {
        Outcome::Succeeded
    } else {
        return None;
    };
    Some(Ended { outcome, at })
}

/// The deployments of `GET /repos/{repo}/deployments?environment=`.
pub(crate) fn github_deployments(answer: &Value) -> Vec<Candidate> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let id = d["id"].as_u64()?.to_string();
            Some(Candidate {
                name: text(&d["environment"]).unwrap_or_default(),
                reference: text(&d["sha"])?,
                at: millis(&d["created_at"])?,
                id,
            })
        })
        .collect()
}

/// A deployment's last status (`GET …/deployments/{id}/statuses?per_page=1`): `None` while it goes on.
pub(crate) fn github_deployment_state(answer: &Value) -> Option<Ended> {
    let last = answer.as_array()?.first()?;
    let outcome = match last["state"].as_str()? {
        "success" => Outcome::Succeeded,
        "failure" | "error" => Outcome::Failed,
        _ => return None,
    };
    Some(Ended {
        outcome,
        at: millis(&last["created_at"]).unwrap_or_else(now),
    })
}

/// A merge request (`GET /projects/:id/merge_requests/:iid`) into the followed one.
pub(crate) fn gitlab_mr(mr: &Value, followed: &mut Followed) {
    match mr["state"].as_str().unwrap_or_default() {
        "merged" => {
            followed.state = PullState::Merged;
            followed.merged_at = millis(&mr["merged_at"]).or(Some(now()));
            followed.merge_sha = text(&mr["merge_commit_sha"])
                .or_else(|| text(&mr["squash_commit_sha"]))
                .or_else(|| text(&mr["sha"]));
        }
        "closed" => {
            followed.state = PullState::Closed;
            followed.closed_at = millis(&mr["closed_at"]).or(Some(now()));
        }
        _ => followed.state = PullState::Open,
    }
}

/// The tags of `GET /projects/:id/repository/tags`: an annotated tag's date, else its commit's.
pub(crate) fn gitlab_tags(answer: &Value) -> Vec<Candidate> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let name = text(&t["name"])?;
            let at = millis(&t["created_at"]).or_else(|| millis(&t["commit"]["committed_date"]))?;
            Some(Candidate {
                id: name.clone(),
                reference: name.clone(),
                name,
                at,
            })
        })
        .collect()
}

/// The releases of `GET /projects/:id/releases` (none still to come).
pub(crate) fn gitlab_releases(answer: &Value) -> Vec<Candidate> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| !r["upcoming_release"].as_bool().unwrap_or(false))
        .filter_map(|r| {
            let tag = text(&r["tag_name"])?;
            Some(Candidate {
                id: tag.clone(),
                name: text(&r["name"]).unwrap_or_else(|| tag.clone()),
                reference: tag,
                at: millis(&r["released_at"]).or_else(|| millis(&r["created_at"]))?,
            })
        })
        .collect()
}

/// How the latest pipeline of a commit (`GET /projects/:id/pipelines?sha=`) ended: `None` while it runs.
pub(crate) fn gitlab_pipeline(answer: &Value) -> Option<Ended> {
    let latest = answer.as_array()?.first()?;
    let outcome = match latest["status"].as_str()? {
        "success" => Outcome::Succeeded,
        "failed" => Outcome::Failed,
        _ => return None,
    };
    Some(Ended {
        outcome,
        at: millis(&latest["updated_at"]).unwrap_or_else(now),
    })
}

/// A GitLab deployment's state: `Some(None)` while it goes on, `None` for one that will not end (cancelled, skipped).
pub(crate) fn gitlab_deployment_state(deployment: &Value) -> Option<Option<Ended>> {
    let outcome = match deployment["status"].as_str().unwrap_or_default() {
        "success" => Outcome::Succeeded,
        "failed" => Outcome::Failed,
        "canceled" | "skipped" => return None,
        _ => return Some(None),
    };
    let at = millis(&deployment["finished_at"])
        .or_else(|| millis(&deployment["updated_at"]))
        .unwrap_or_else(now);
    Some(Some(Ended { outcome, at }))
}

/// The deployments of `GET /projects/:id/deployments?environment=`, each with its whole answer for its state.
pub(crate) fn gitlab_deployments(answer: &Value) -> Vec<(Candidate, Value)> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let candidate = Candidate {
                id: d["id"].as_u64()?.to_string(),
                name: text(&d["environment"]["name"]).unwrap_or_default(),
                reference: text(&d["sha"])?,
                at: millis(&d["created_at"])?,
            };
            Some((candidate, d.clone()))
        })
        .collect()
}

/// Whether `head` holds `base` (`base` is in its history), the answers kept in `known`.
type Known = HashMap<String, bool>;

fn github(url: &str, kept: Followed, wants: &Wants, known: &mut Known) -> Result<Followed> {
    let (owner, repo, _) = ci::pull_parts(url).ok_or("Not a GitHub pull request.")?;
    let slug = format!("{owner}/{repo}");
    let json =
        |text: String| serde_json::from_str::<Value>(&text).map_err(|e| format!("gh answered something else: {e}"));
    let api = |path: &str| ci::run_gh(&["api", path], None).and_then(json);
    let mut followed = kept;
    if followed.state == PullState::Open {
        let view = ci::run_gh(
            &["pr", "view", url, "--json", "state,mergedAt,closedAt,mergeCommit"],
            None,
        )
        .and_then(json)?;
        github_pull(&view, &mut followed);
    }
    let (Some(sha), Some(merged_at)) = (followed.merge_sha.clone(), followed.merged_at) else {
        return Ok(followed);
    };
    if followed.state != PullState::Merged {
        return Ok(followed);
    }
    let mut holds = |head: &str| -> bool {
        let key = format!("{slug} {sha} {head}");
        if let Some(answer) = known.get(&key) {
            return *answer;
        }
        let status = ci::run_gh(
            &[
                "api",
                &format!("repos/{slug}/compare/{sha}...{head}"),
                "--jq",
                ".status",
            ],
            None,
        );
        match status {
            Ok(status) => {
                let answer = matches!(status.trim(), "ahead" | "identical");
                known.insert(key, answer);
                answer
            }
            Err(e) => {
                eprintln!("forge: could not compare {head} with {sha} in {slug}: {e}");
                false
            }
        }
    };
    if wants.tag && followed.tag.is_none() {
        let query = "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { \
            refs(refPrefix: \"refs/tags/\", first: 20, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) { \
            nodes { name target { __typename ... on Commit { committedDate } \
            ... on Tag { tagger { date } target { ... on Commit { committedDate } } } } } } } }";
        let answer = ci::run_gh(
            &[
                "api",
                "graphql",
                "-f",
                &format!("query={query}"),
                // `-f`: as strings, never read as a number or a file (`-F` would, for an owner named `2048`).
                "-f",
                &format!("owner={owner}"),
                "-f",
                &format!("name={repo}"),
            ],
            None,
        )
        .and_then(json)?;
        followed.tag = since_merge(github_tags(&answer), merged_at)
            .into_iter()
            .find(|c| holds(&c.reference))
            .map(|c| Found { name: c.name, at: c.at });
    }
    if wants.release && followed.release.is_none() {
        let answer = api(&format!("repos/{slug}/releases?per_page=20"))?;
        followed.release = since_merge(github_releases(&answer), merged_at)
            .into_iter()
            .find(|c| holds(&c.reference))
            .map(|c| Found { name: c.name, at: c.at });
    }
    if wants.pipeline && followed.pipeline.is_none_or(|p| p.outcome != Outcome::Succeeded) {
        let answer = api(&format!("repos/{slug}/actions/runs?head_sha={sha}&per_page=50"))?;
        if let Some(ended) = github_pipeline(&answer) {
            followed.pipeline = Some(ended);
        }
    }
    for environment in &wants.environments {
        if succeeded_in(&followed, environment) {
            continue;
        }
        let answer = api(&format!(
            "repos/{slug}/deployments?environment={}&per_page=10",
            crate::gitlab::encode(environment)
        ))?;
        for candidate in since_merge(github_deployments(&answer), merged_at) {
            if followed.deployments.iter().any(|d| d.id == candidate.id) || !holds(&candidate.reference) {
                continue;
            }
            let statuses = api(&format!(
                "repos/{slug}/deployments/{}/statuses?per_page=1",
                candidate.id
            ))?;
            // Still going: the later ones wait for it.
            let Some(ended) = github_deployment_state(&statuses) else {
                break;
            };
            followed.deployments.push(Deployment {
                id: candidate.id,
                environment: environment.clone(),
                outcome: ended.outcome,
                at: ended.at,
            });
            if ended.outcome == Outcome::Succeeded {
                break;
            }
        }
    }
    Ok(followed)
}

/// A GitLab project's API, with the token of its host.
struct GitLab {
    client: reqwest::Client,
    host: String,
    token: String,
    /// `/projects/<encoded path>`.
    project: String,
}

impl GitLab {
    async fn get(&self, tail: &str) -> Result<Value> {
        let path = format!("{}{tail}", self.project);
        crate::gitlab::get(&self.client, &self.host, Some(&self.token), &path).await
    }

    /// Whether `head` holds `sha`: their merge base is `sha` itself.
    async fn holds(&self, sha: &str, head: &str, known: &mut Known) -> bool {
        let key = format!("{}{} {sha} {head}", self.host, self.project);
        if let Some(answer) = known.get(&key) {
            return *answer;
        }
        let tail = format!(
            "/repository/merge_base?refs%5B%5D={}&refs%5B%5D={}",
            crate::gitlab::encode(sha),
            crate::gitlab::encode(head)
        );
        match self.get(&tail).await {
            Ok(base) => {
                let answer = base["id"].as_str() == Some(sha);
                known.insert(key, answer);
                answer
            }
            Err(e) => {
                eprintln!("forge: could not compare {head} with {sha} on {}: {e}", self.host);
                false
            }
        }
    }

    /// The first of the candidates made since the merge that holds it.
    async fn first_holding(
        &self,
        sha: &str,
        candidates: Vec<Candidate>,
        merged_at: u64,
        known: &mut Known,
    ) -> Option<Found> {
        for candidate in since_merge(candidates, merged_at) {
            if self.holds(sha, &candidate.reference, known).await {
                return Some(Found {
                    name: candidate.name,
                    at: candidate.at,
                });
            }
        }
        None
    }
}

async fn gitlab(url: &str, kept: Followed, wants: &Wants, known: &mut Known) -> Result<Option<Followed>> {
    let r = crate::gitlab_mr::parse(url).ok_or("Not a GitLab merge request.")?;
    let Some(token) = crate::gitlab::token(&r.host) else {
        return Ok(None);
    };
    let api = GitLab {
        client: crate::gitlab::client()?,
        host: r.host.clone(),
        token,
        project: format!("/projects/{}", crate::gitlab::encode(&r.path)),
    };
    let mut followed = kept;
    if followed.state == PullState::Open {
        let mr = api.get(&format!("/merge_requests/{}", r.iid)).await?;
        gitlab_mr(&mr, &mut followed);
    }
    let (Some(sha), Some(merged_at)) = (followed.merge_sha.clone(), followed.merged_at) else {
        return Ok(Some(followed));
    };
    if followed.state != PullState::Merged {
        return Ok(Some(followed));
    }
    if wants.tag && followed.tag.is_none() {
        let answer = api
            .get("/repository/tags?order_by=updated&sort=desc&per_page=20")
            .await?;
        followed.tag = api.first_holding(&sha, gitlab_tags(&answer), merged_at, known).await;
    }
    if wants.release && followed.release.is_none() {
        let answer = api.get("/releases?per_page=20").await?;
        followed.release = api
            .first_holding(&sha, gitlab_releases(&answer), merged_at, known)
            .await;
    }
    if wants.pipeline && followed.pipeline.is_none_or(|p| p.outcome != Outcome::Succeeded) {
        let answer = api
            .get(&format!("/pipelines?sha={}&per_page=5", crate::gitlab::encode(&sha)))
            .await?;
        if let Some(ended) = gitlab_pipeline(&answer) {
            followed.pipeline = Some(ended);
        }
    }
    for environment in &wants.environments {
        if succeeded_in(&followed, environment) {
            continue;
        }
        let answer = api
            .get(&format!(
                "/deployments?environment={}&order_by=created_at&sort=desc&per_page=10",
                crate::gitlab::encode(environment)
            ))
            .await?;
        let mut deployments = gitlab_deployments(&answer);
        deployments.retain(|(c, _)| c.at + SLACK >= merged_at);
        deployments.sort_by_key(|(c, _)| c.at);
        for (candidate, deployment) in deployments {
            if followed.deployments.iter().any(|d| d.id == candidate.id)
                || !api.holds(&sha, &candidate.reference, known).await
            {
                continue;
            }
            match gitlab_deployment_state(&deployment) {
                None => {}
                // Still going: the later ones wait for it.
                Some(None) => break,
                Some(Some(ended)) => {
                    followed.deployments.push(Deployment {
                        id: candidate.id,
                        environment: environment.clone(),
                        outcome: ended.outcome,
                        at: ended.at,
                    });
                    if ended.outcome == Outcome::Succeeded {
                        break;
                    }
                }
            }
        }
    }
    Ok(Some(followed))
}

/// What the forge says now; `None` for a merge request on a GitLab host whose account is not connected.
fn fetch(follow: &Follow, known: &mut Known) -> Result<Option<Followed>> {
    let kept = follow.kept.clone().unwrap_or_else(|| Followed {
        url: follow.url.clone(),
        project_id: follow.project_id.clone(),
        task_id: follow.task_id.clone(),
        ..Followed::default()
    });
    if crate::gitlab_mr::parse(&follow.url).is_some() {
        if !follow.linked {
            return Ok(None);
        }
        return tauri::async_runtime::block_on(gitlab(&follow.url, kept, &follow.wants, known));
    }
    github(&follow.url, kept, &follow.wants, known).map(Some)
}

// ---------------------------------------------------------------------------------------------------------------
// The poller

/// Starts the poller thread.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut due: HashMap<String, Instant> = HashMap::new();
        let mut known = Known::new();
        loop {
            look(&app, &mut due, &mut known);
            std::thread::sleep(TICK);
        }
    });
}

/// One look: each followed pull request that is due.
fn look(app: &AppHandle, due: &mut HashMap<String, Instant>, known: &mut Known) {
    let store = app.state::<Store>();
    let follows = store.read(|d| follows(d, now()));
    due.retain(|key, _| follows.iter().any(|f| &f.key == key));
    if known.len() > KNOWN_MAX {
        known.clear();
    }
    for follow in follows {
        if due.get(&follow.key).is_some_and(|at| *at > Instant::now()) {
            continue;
        }
        let wait = match fetch(&follow, known) {
            Ok(Some(followed)) => {
                let open = followed.state == PullState::Open;
                save(app, &store, followed);
                if open { OPEN_EVERY } else { MERGED_EVERY }
            }
            Ok(None) => SKIPPED_EVERY,
            Err(e) => {
                eprintln!("forge: could not read {}: {e}", follow.url);
                ERROR_EVERY
            }
        };
        due.insert(follow.key, Instant::now() + wait);
    }
}

/// Keeps what the forge said when it changed anything, then starts what it starts.
fn save(app: &AppHandle, store: &Store, followed: Followed) {
    let outcome = store.write(|d| {
        let index = d
            .forge
            .pulls
            .iter()
            .position(|p| p.url == followed.url && p.task_id == followed.task_id);
        let before = index.map(|i| d.forge.pulls[i].clone());
        if before.as_ref() == Some(&followed) {
            // Nothing to save.
            return Err(String::new());
        }
        match index {
            Some(i) => d.forge.pulls[i] = followed.clone(),
            None => d.forge.pulls.push(followed.clone()),
        }
        // Those whose task went go too.
        let projects = &d.projects;
        d.forge.pulls.retain(|p| {
            projects
                .iter()
                .any(|pr| pr.id == p.project_id && pr.tasks.iter().any(|t| t.id == p.task_id))
        });
        Ok(events(before.as_ref(), &followed))
    });
    let Ok(events) = outcome else { return };
    for (event, at) in events {
        let values = values(&followed, &event);
        crate::automations::fire_forge(app, &followed.project_id, &followed.task_id, event, at, &values);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::{Automation, BoardAction, answering};
    use crate::tasks::Status;
    use serde_json::json;

    const MERGED: u64 = 1_765_000_000_000;

    fn iso(ms: u64) -> String {
        chrono::DateTime::from_timestamp_millis(i64::try_from(ms).expect("a time"))
            .expect("a time")
            .to_rfc3339()
    }

    fn rule(id: &str, trigger: Trigger, created_at: u64) -> Automation {
        serde_json::from_value(json!({
            "id": id, "name": id, "projectId": "p", "createdAt": created_at,
            "trigger": trigger,
            "action": {"agent": "claude", "prompt": ""},
            "runAgent": false,
            "boardActions": [{"kind": "move", "status": "done"}]
        }))
        .expect("a rule")
    }

    fn data() -> Data {
        serde_json::from_value(json!({
            "projects": [{
                "id": "p", "name": "Store", "createdAt": 0,
                "workflow": [
                    {"id": "backlog", "name": "Backlog", "category": "backlog"},
                    {"id": "todo", "name": "Todo", "category": "todo"},
                    {"id": "inProgress", "name": "In progress", "category": "started"},
                    {"id": "inReview", "name": "In review", "category": "review"},
                    {"id": "waitingForTag", "name": "Waiting for tag", "category": "review"},
                    {"id": "waitingForRelease", "name": "Waiting for release", "category": "review"},
                    {"id": "done", "name": "Done", "category": "done"}
                ],
                "tasks": [
                    {"id": "t1", "title": "Refunds", "createdAt": MERGED, "status": "inReview",
                     "pullRequest": "https://github.com/halden/store/pull/12"},
                    {"id": "t2", "title": "Old", "createdAt": 0, "status": "done",
                     "pullRequest": "https://github.com/halden/store/pull/3"},
                    {"id": "t3", "title": "Search", "createdAt": MERGED, "status": "inReview",
                     "pullRequest": "https://gitlab.com/halden/web/-/merge_requests/7"}
                ]
            }]
        }))
        .expect("data")
    }

    #[test]
    fn follows_the_tasks_of_projects_with_forge_rules() {
        let mut data = data();
        assert!(follows(&data, MERGED).is_empty(), "no rule, nothing followed");
        data.automations.push(rule("merged", Trigger::PullMerged, 0));
        data.automations.push(rule(
            "staging",
            Trigger::Deployed {
                environment: " staging ".into(),
                outcome: Outcome::Succeeded,
            },
            0,
        ));
        let list = follows(&data, MERGED);
        let urls: Vec<&str> = list.iter().map(|f| f.url.as_str()).collect();
        // The old done task is not looked at; the merge request waits for its host's account.
        assert_eq!(
            urls,
            [
                "https://github.com/halden/store/pull/12",
                "https://gitlab.com/halden/web/-/merge_requests/7"
            ]
        );
        assert!(list[0].linked && !list[1].linked);
        assert_eq!(list[0].wants.environments, ["staging"]);
        // Merged and deployed: finished.
        data.forge.pulls.push(Followed {
            url: urls[0].to_owned(),
            project_id: "p".into(),
            task_id: "t1".into(),
            state: PullState::Merged,
            merged_at: Some(MERGED),
            merge_sha: Some("abc".into()),
            deployments: vec![Deployment {
                id: "1".into(),
                environment: "Staging".into(),
                outcome: Outcome::Failed,
                at: MERGED + 1,
            }],
            ..Followed::default()
        });
        assert_eq!(
            follows(&data, MERGED).len(),
            2,
            "a failure: the next deployment is waited for"
        );
        data.forge.pulls[0].deployments.push(Deployment {
            id: "2".into(),
            environment: "staging".into(),
            outcome: Outcome::Succeeded,
            at: MERGED + 2,
        });
        assert_eq!(follows(&data, MERGED).len(), 1);
        // Off: nothing followed.
        for a in &mut data.automations {
            a.enabled = false;
        }
        assert!(follows(&data, MERGED).is_empty());
    }

    #[test]
    fn what_happened_comes_once_in_order() {
        let open = Followed {
            url: "u".into(),
            ..Followed::default()
        };
        assert!(events(None, &open).is_empty());
        let merged = Followed {
            state: PullState::Merged,
            merged_at: Some(10),
            merge_sha: Some("abc".into()),
            ..open.clone()
        };
        assert_eq!(events(Some(&open), &merged), [(ForgeEvent::Merged, 10)]);
        let later = Followed {
            tag: Some(Found {
                name: "v1.2.0".into(),
                at: 40,
            }),
            pipeline: Some(Ended {
                outcome: Outcome::Failed,
                at: 20,
            }),
            deployments: vec![Deployment {
                id: "9".into(),
                environment: "staging".into(),
                outcome: Outcome::Succeeded,
                at: 30,
            }],
            ..merged.clone()
        };
        assert_eq!(
            events(Some(&merged), &later),
            [
                (ForgeEvent::Pipeline(Outcome::Failed), 20),
                (
                    ForgeEvent::Deployed {
                        environment: "staging".into(),
                        outcome: Outcome::Succeeded
                    },
                    30
                ),
                (ForgeEvent::Tagged("v1.2.0".into()), 40),
            ]
        );
        assert!(events(Some(&later), &later).is_empty(), "seen now");
        // A pipeline run again that passes is news; a merged one first seen is too.
        let passed = Followed {
            pipeline: Some(Ended {
                outcome: Outcome::Succeeded,
                at: 50,
            }),
            ..later.clone()
        };
        assert_eq!(
            events(Some(&later), &passed),
            [(ForgeEvent::Pipeline(Outcome::Succeeded), 50)]
        );
        assert_eq!(events(None, &merged), [(ForgeEvent::Merged, 10)]);
        let closed = Followed {
            state: PullState::Closed,
            closed_at: Some(5),
            ..open
        };
        assert_eq!(events(None, &closed), [(ForgeEvent::Closed, 5)]);
    }

    #[test]
    fn rules_answer_what_happened_after_they_were_made() {
        let mut data = data();
        data.automations = vec![
            rule("merged", Trigger::PullMerged, MERGED - 1000),
            rule("late", Trigger::PullMerged, MERGED + 1000),
            rule("released", Trigger::Released, 0),
            rule(
                "prod",
                Trigger::Deployed {
                    environment: "production".into(),
                    outcome: Outcome::Failed,
                },
                0,
            ),
        ];
        let ids = |data: &Data, event: ForgeEvent| -> Vec<String> {
            let event = crate::automations::BoardEvent::Forge(event);
            answering(data, "p", "t1", &event, Some(MERGED))
                .into_iter()
                .map(|a| a.id)
                .collect()
        };
        assert_eq!(ids(&data, ForgeEvent::Merged), ["merged"]);
        assert_eq!(ids(&data, ForgeEvent::Released("v2".into())), ["released"]);
        assert!(ids(&data, ForgeEvent::Closed).is_empty());
        assert_eq!(
            ids(
                &data,
                ForgeEvent::Deployed {
                    environment: "Production".into(),
                    outcome: Outcome::Failed
                }
            ),
            ["prod"]
        );
        assert!(
            ids(
                &data,
                ForgeEvent::Deployed {
                    environment: "production".into(),
                    outcome: Outcome::Succeeded
                }
            )
            .is_empty()
        );
        // Turned back on (or given another trigger) after the merge: what happened while it was off stays as it was.
        data.automations[0].last_fired = Some(MERGED + 1000);
        assert!(ids(&data, ForgeEvent::Merged).is_empty());
        assert_eq!(ids(&data, ForgeEvent::Released("v2".into())), ["released"]);
    }

    #[test]
    fn a_rule_moves_tags_assigns_and_comments() {
        let mut data = data();
        let project = &mut data.projects[0];
        let actions = vec![
            BoardAction::Move {
                status: Status::new("waitingForTag"),
            },
            BoardAction::AddTag { tag: "#shipped".into() },
            BoardAction::Assign {
                assignee: crate::tasks::YOU.into(),
            },
            BoardAction::Assign {
                assignee: "nobody".into(),
            },
            BoardAction::Comment {
                body: "Merged in {{forge.pullRequest}}.".into(),
            },
        ];
        let values = [(
            "forge.pullRequest",
            "https://github.com/halden/store/pull/12".to_owned(),
        )];
        let (changed, errors) = crate::automations::act(project, "t1", &actions, &values);
        assert!(changed);
        assert_eq!(errors.len(), 1, "{errors:?}");
        let task = project.tasks.iter().find(|t| t.id == "t1").expect("the task");
        assert_eq!(task.status.as_str(), "waitingForTag");
        assert_eq!(task.tags, ["shipped"]);
        assert_eq!(task.assignees, [crate::tasks::YOU]);
        assert_eq!(
            task.comments.last().map(|c| c.body.as_str()),
            Some("Merged in https://github.com/halden/store/pull/12.")
        );
        assert!(
            task.activity
                .iter()
                .any(|a| a.actor == crate::automations::ACTOR && a.action == "status")
        );
        // Again: nothing more to do but the comment; a tag removed.
        let again = [
            BoardAction::Move {
                status: Status::new("waitingForTag"),
            },
            BoardAction::RemoveTag { tag: "Shipped".into() },
        ];
        let (changed, errors) = crate::automations::act(project, "t1", &again, &values);
        assert!(changed && errors.is_empty());
        let task = project.tasks.iter().find(|t| t.id == "t1").expect("the task");
        assert!(task.tags.is_empty());
        let (changed, _) = crate::automations::act(project, "t1", &again[..1], &values);
        assert!(!changed, "already there");
    }

    #[test]
    fn reads_github() {
        let mut followed = Followed::default();
        github_pull(
            &json!({"state": "MERGED", "mergedAt": iso(MERGED), "closedAt": iso(MERGED),
                    "mergeCommit": {"oid": "abc"}}),
            &mut followed,
        );
        assert_eq!(
            (followed.state, followed.merged_at, followed.merge_sha.as_deref()),
            (PullState::Merged, Some(MERGED), Some("abc"))
        );
        let tags = github_tags(&json!({"data": {"repository": {"refs": {"nodes": [
            {"name": "v1.3.0", "target": {"__typename": "Tag", "tagger": {"date": iso(MERGED + 3000)},
                                          "target": {"committedDate": iso(MERGED + 1000)}}},
            {"name": "v1.2.9", "target": {"__typename": "Commit", "committedDate": iso(MERGED - SLACK - 1)}}
        ]}}}}));
        let after = since_merge(tags, MERGED);
        assert_eq!(after.len(), 1);
        assert_eq!((after[0].name.as_str(), after[0].at), ("v1.3.0", MERGED + 3000));
        let releases = github_releases(&json!([
            {"tag_name": "v1.3.0", "name": "Spring", "draft": false, "published_at": iso(MERGED + 5000)},
            {"tag_name": "v1.4.0", "name": null, "draft": true, "published_at": null}
        ]));
        assert_eq!(releases.len(), 1);
        assert_eq!(releases[0].name, "Spring");
        let runs = |list: Value| github_pipeline(&json!({ "workflow_runs": list }));
        assert_eq!(runs(json!([])), None);
        assert_eq!(
            runs(json!([{"status": "in_progress", "conclusion": null, "updated_at": iso(MERGED)}])),
            None
        );
        assert_eq!(
            runs(json!([
                {"status": "completed", "conclusion": "success", "updated_at": iso(MERGED)},
                {"status": "completed", "conclusion": "failure", "updated_at": iso(MERGED + 10)}
            ])),
            Some(Ended {
                outcome: Outcome::Failed,
                at: MERGED + 10
            })
        );
        let deployments = github_deployments(&json!([
            {"id": 7, "sha": "def", "environment": "staging", "created_at": iso(MERGED + 100)}
        ]));
        assert_eq!(deployments[0].reference, "def");
        assert_eq!(
            github_deployment_state(&json!([{"state": "error", "created_at": iso(MERGED + 200)}])),
            Some(Ended {
                outcome: Outcome::Failed,
                at: MERGED + 200
            })
        );
        assert_eq!(github_deployment_state(&json!([{"state": "in_progress"}])), None);
    }

    #[test]
    fn reads_gitlab() {
        let mut followed = Followed::default();
        gitlab_mr(
            &json!({"state": "merged", "merged_at": iso(MERGED), "merge_commit_sha": null,
                    "squash_commit_sha": "sq", "sha": "head"}),
            &mut followed,
        );
        assert_eq!(followed.merge_sha.as_deref(), Some("sq"));
        gitlab_mr(&json!({"state": "opened"}), &mut followed);
        assert_eq!(followed.state, PullState::Open);
        let tags = gitlab_tags(&json!([
            {"name": "v2.0.0", "created_at": null, "commit": {"committed_date": iso(MERGED + 60_000)}}
        ]));
        assert_eq!(tags[0].at, MERGED + 60_000);
        let releases = gitlab_releases(&json!([
            {"tag_name": "v2.0.0", "name": "v2.0.0", "released_at": iso(MERGED + 1), "upcoming_release": false},
            {"tag_name": "v3.0.0", "name": "Later", "released_at": iso(MERGED + 2), "upcoming_release": true}
        ]));
        assert_eq!(releases.len(), 1);
        assert_eq!(
            gitlab_pipeline(&json!([{"status": "success", "updated_at": iso(MERGED + 9)}])),
            Some(Ended {
                outcome: Outcome::Succeeded,
                at: MERGED + 9
            })
        );
        assert_eq!(gitlab_pipeline(&json!([{"status": "running"}])), None);
        let deployments = gitlab_deployments(&json!([
            {"id": 3, "sha": "abc", "status": "running", "created_at": iso(MERGED),
             "environment": {"name": "staging"}}
        ]));
        assert_eq!(deployments[0].0.name, "staging");
        assert_eq!(gitlab_deployment_state(&deployments[0].1), Some(None));
        assert_eq!(gitlab_deployment_state(&json!({"status": "canceled"})), None);
    }

    #[test]
    fn old_files_load_without_forge() {
        let data: Data = serde_json::from_value(json!({})).expect("old data");
        assert!(data.forge.pulls.is_empty());
        let trigger: Trigger =
            serde_json::from_value(json!({"kind": "deployed", "environment": "staging", "outcome": "succeeded"}))
                .expect("a trigger");
        assert_eq!(
            trigger,
            Trigger::Deployed {
                environment: "staging".into(),
                outcome: Outcome::Succeeded
            }
        );
        let old: Automation = serde_json::from_value(json!({
            "id": "a", "name": "Review", "createdAt": 0, "trigger": {"kind": "pullRequest"},
            "action": {"agent": "claude", "prompt": "Review."}
        }))
        .expect("an old automation");
        assert!(old.run_agent && old.board_actions.is_empty());
    }
}
