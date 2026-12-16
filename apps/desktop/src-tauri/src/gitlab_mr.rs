//! A GitLab merge request wherever AVA takes a GitHub pull request, on gitlab.com or a self-hosted instance: its link
//! (`https://host/group/project/-/merge_requests/12`), what the pull request dialog shows (state, branches, size,
//! approvals, pipeline) and its moves (approve, request changes, merge, merge when the pipeline succeeds or through a
//! merge train), the CI loop's look at its head pipeline (jobs as checks, a failed job's log), and the people a task
//! takes from it (its author, then its assignees). Read and written through GitLab's API with the GitLab CLI's token
//! for the host, asked each time (`gitlab.rs`): AVA keeps no token.

use serde::Deserialize;
use serde_json::{Value, json};

use crate::assignees::GitHubPerson;
use crate::ci::{Check, CheckState, Fetched, PullState};
use crate::gitlab::{self, encode};
use crate::pulls::{MergeOptions, PullReview, PullView};

type Result<T> = std::result::Result<T, String>;

/// The jobs of a pipeline read, at most (one page).
const JOBS: usize = 100;

/// A merge request named by its link.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MrRef {
    pub host: String,
    /// The project's full path, `acme/platform/api`.
    pub path: String,
    pub iid: u64,
}

impl MrRef {
    pub(crate) fn url(&self) -> String {
        format!("https://{}/{}/-/merge_requests/{}", self.host, self.path, self.iid)
    }

    pub(crate) fn project(&self) -> String {
        format!("/projects/{}", encode(&self.path))
    }

    pub(crate) fn api(&self, tail: &str) -> String {
        format!("{}/merge_requests/{}{tail}", self.project(), self.iid)
    }
}

fn safe_segment(s: &str) -> bool {
    !s.is_empty() && s != "." && s != ".." && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// `https://host/group/sub/project/-/merge_requests/12`, whatever its tail (`/diffs`, `#note_3`), with or without
/// `https://`; `None` for another link.
pub(crate) fn parse(url: &str) -> Option<MrRef> {
    let text = url.trim();
    let rest = text
        .strip_prefix("https://")
        .or_else(|| text.strip_prefix("http://"))
        .unwrap_or(text);
    let (host, rest) = rest.split_once('/')?;
    let host = gitlab::clean_host(host).ok().filter(|h| h != "github.com")?;
    let (path, tail) = rest.split_once("/-/merge_requests/")?;
    let iid: u64 = tail.split(['/', '#', '?']).next()?.parse().ok()?;
    let segments: Vec<&str> = path.split('/').collect();
    (iid > 0 && segments.len() >= 2 && segments.iter().all(|s| safe_segment(s))).then(|| MrRef {
        host,
        path: path.to_owned(),
        iid,
    })
}

/// The merge request's link as AVA keeps it, or `None` for another link.
pub(crate) fn canonical(url: &str) -> Option<String> {
    parse(url).map(|r| r.url())
}

// ---------------------------------------------------------------------------------------------------------------
// GitLab's answers

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct ApiUser {
    pub username: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ApiPipeline {
    pub id: u64,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ApiMr {
    pub iid: u64,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    /// `opened`, `closed`, `locked` or `merged`.
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub work_in_progress: bool,
    #[serde(default)]
    pub author: Option<ApiUser>,
    #[serde(default)]
    pub assignees: Vec<ApiUser>,
    #[serde(default)]
    pub reviewers: Vec<ApiUser>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub source_branch: String,
    #[serde(default)]
    pub target_branch: String,
    #[serde(default)]
    pub sha: Option<String>,
    /// `mergeable`, `conflict`, `need_rebase`, `ci_must_pass`, `ci_still_running`, `not_approved`, `checking`…
    #[serde(default)]
    pub detailed_merge_status: Option<String>,
    #[serde(default)]
    pub has_conflicts: bool,
    /// A count as text, `"12"` or `"1000+"`.
    #[serde(default)]
    pub changes_count: Option<String>,
    #[serde(default)]
    pub head_pipeline: Option<ApiPipeline>,
    /// Auto-merge is set: it merges once its pipeline passes, or rides a merge train.
    #[serde(default)]
    pub merge_when_pipeline_succeeds: bool,
    /// The commits its diff is between: what a comment on a line is anchored to.
    #[serde(default)]
    pub diff_refs: Option<DiffRefs>,
    /// Its source branch goes once merged.
    #[serde(default)]
    pub force_remove_source_branch: Option<bool>,
    /// The project its source branch is in: another one than the target's for a merge request from a fork.
    #[serde(default)]
    pub source_project_id: Option<u64>,
    #[serde(default)]
    pub target_project_id: Option<u64>,
}

impl ApiMr {
    /// Its source branch is in a fork, not in the project its link names.
    pub(crate) fn is_fork(&self) -> bool {
        matches!((self.source_project_id, self.target_project_id), (Some(s), Some(t)) if s != t)
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct DiffRefs {
    #[serde(default)]
    pub base_sha: Option<String>,
    #[serde(default)]
    pub head_sha: Option<String>,
    #[serde(default)]
    pub start_sha: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct ApiApprover {
    pub user: ApiUser,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct ApiApprovals {
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub approvals_required: u64,
    #[serde(default)]
    pub approvals_left: u64,
    #[serde(default)]
    pub approved_by: Vec<ApiApprover>,
}

/// A reviewer and where their review stands (GitLab 16+): `unreviewed`, `reviewed`, `requested_changes`, `approved`.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ApiReviewer {
    pub user: ApiUser,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub(crate) struct ApiProject {
    /// `never`, `always`, `default_on` or `default_off`.
    #[serde(default)]
    pub squash_option: Option<String>,
    #[serde(default)]
    pub merge_trains_enabled: bool,
    #[serde(default)]
    pub remove_source_branch_after_merge: Option<bool>,
}

/// What GitLab's GraphQL API says of the merge request's size.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Size {
    pub additions: u64,
    pub deletions: u64,
    pub files: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ApiJob {
    pub id: u64,
    pub name: String,
    #[serde(default)]
    pub stage: Option<String>,
    pub status: String,
    #[serde(default)]
    pub allow_failure: bool,
    #[serde(default)]
    pub web_url: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    /// Why it failed: `script_failure` is the code's, the others (`ci_quota_exceeded`, `runner_system_failure`…) say
    /// the CI could not run it (`ci::infra_of`).
    #[serde(default)]
    pub failure_reason: Option<String>,
}

// ---------------------------------------------------------------------------------------------------------------
// The dialog's view

fn pull_state(state: &str) -> &'static str {
    match state {
        "merged" => "merged",
        "closed" | "locked" => "closed",
        _ => "open",
    }
}

/// The merge methods offered, the project's default first: squashing as the project allows it, else a merge (a merge
/// commit, semi-linear or fast-forward: the project decides which).
fn methods(project: &ApiProject) -> Vec<String> {
    let list: &[&str] = match project.squash_option.as_deref() {
        Some("always") => &["squash"],
        Some("never") => &["merge"],
        Some("default_on") => &["squash", "merge"],
        _ => &["merge", "squash"],
    };
    list.iter().map(|m| (*m).to_owned()).collect()
}

/// The review decision in GitHub's words: changes requested, approved, a review still required, or none needed.
fn decision(approvals: &ApiApprovals, reviewers: &[ApiReviewer]) -> Option<String> {
    if reviewers
        .iter()
        .any(|r| r.state.as_deref() == Some("requested_changes"))
    {
        return Some("CHANGES_REQUESTED".into());
    }
    if approvals.approvals_left > 0 {
        return Some("REVIEW_REQUIRED".into());
    }
    let approved = approvals.approved && (approvals.approvals_required > 0 || !approvals.approved_by.is_empty());
    approved.then(|| "APPROVED".into())
}

fn mergeable(mr: &ApiMr) -> &'static str {
    let status = mr.detailed_merge_status.as_deref().unwrap_or_default();
    if mr.has_conflicts || status == "conflict" {
        "CONFLICTING"
    } else if matches!(status, "checking" | "unchecked" | "preparing" | "") {
        "UNKNOWN"
    } else {
        "MERGEABLE"
    }
}

/// GitLab's merge status in GitHub's `mergeStateStatus` words, as the dialog reads them.
fn merge_state(mr: &ApiMr) -> String {
    match mr.detailed_merge_status.as_deref().unwrap_or_default() {
        "mergeable" => "CLEAN",
        "conflict" => "DIRTY",
        "need_rebase" => "BEHIND",
        "draft_status" => "DRAFT",
        "ci_still_running" | "ci_must_pass" => "UNSTABLE",
        "checking" | "unchecked" | "preparing" | "" => "UNKNOWN",
        _ => "BLOCKED",
    }
    .to_owned()
}

/// The pipeline still has to run or is running: merging now would wait for it.
pub(crate) fn pipeline_running(mr: &ApiMr) -> bool {
    mr.head_pipeline.as_ref().is_some_and(|p| {
        matches!(
            p.status.as_str(),
            "created" | "waiting_for_resource" | "preparing" | "pending" | "running" | "scheduled"
        )
    })
}

/// The dialog's view of the merge request, from GitLab's answers.
pub(crate) fn to_view(
    r: &MrRef,
    mr: &ApiMr,
    approvals: &ApiApprovals,
    reviewers: &[ApiReviewer],
    project: &ApiProject,
    viewer: &str,
    size: Option<Size>,
) -> PullView {
    let (owner, repo) = r.path.rsplit_once('/').unwrap_or(("", &r.path));
    let author = mr.author.clone().unwrap_or_default();
    let mut reviews: Vec<PullReview> = approvals
        .approved_by
        .iter()
        .map(|a| PullReview {
            author: a.user.username.clone(),
            state: "APPROVED".into(),
            submitted_at: None,
        })
        .collect();
    let mut requested = Vec::new();
    // The reviewers' states when GitLab tells them (16+), else the merge request's reviewers, asked to review.
    let listed: Vec<(String, Option<String>, Option<String>)> = if reviewers.is_empty() {
        mr.reviewers.iter().map(|u| (u.username.clone(), None, None)).collect()
    } else {
        reviewers
            .iter()
            .map(|r| (r.user.username.clone(), r.state.clone(), r.created_at.clone()))
            .collect()
    };
    for (who, state, at) in listed {
        if reviews.iter().any(|r| r.author == who) {
            continue;
        }
        match state.as_deref() {
            Some("requested_changes") => reviews.push(PullReview {
                author: who,
                state: "CHANGES_REQUESTED".into(),
                submitted_at: at,
            }),
            Some("reviewed") => reviews.push(PullReview {
                author: who,
                state: "COMMENTED".into(),
                submitted_at: at,
            }),
            _ => requested.push(who),
        }
    }
    let size = size.unwrap_or(Size {
        additions: 0,
        deletions: 0,
        files: mr
            .changes_count
            .as_deref()
            .map(|c| c.trim_end_matches('+'))
            .and_then(|c| c.parse().ok())
            .unwrap_or(0),
    });
    let train = project.merge_trains_enabled;
    PullView {
        provider: "gitlab".into(),
        url: r.url(),
        owner: owner.to_owned(),
        repo: repo.to_owned(),
        number: mr.iid,
        title: mr.title.clone(),
        body: mr.description.clone().unwrap_or_default(),
        state: pull_state(&mr.state).to_owned(),
        draft: mr.draft || mr.work_in_progress,
        mine: !viewer.is_empty() && viewer.eq_ignore_ascii_case(&author.username),
        author: author.username,
        author_avatar: author.avatar_url.filter(|u| u.starts_with("https://")),
        created_at: mr.created_at.clone(),
        head: mr.source_branch.clone(),
        base: mr.target_branch.clone(),
        additions: size.additions,
        deletions: size.deletions,
        changed_files: size.files,
        review_decision: decision(approvals, reviewers),
        mergeable: mergeable(mr).to_owned(),
        merge_state: merge_state(mr),
        in_merge_queue: mr.merge_when_pipeline_succeeds,
        // A merge train, or a pipeline still running: merging sets it to merge once the pipeline passes.
        merge_queue: train || pipeline_running(mr),
        merge_train: train,
        merge_methods: methods(project),
        viewer: viewer.to_owned(),
        reviews,
        requested,
        auto_merge: mr.merge_when_pipeline_succeeds && !train,
        // GitLab sets a merge to wait for a pipeline still running; one that ended merges now or not at all.
        auto_merge_allowed: !train && pipeline_running(mr),
        delete_branch_default: mr
            .force_remove_source_branch
            .or(project.remove_source_branch_after_merge)
            .unwrap_or(false),
        head_exists: true,
    }
}

/// The size from GraphQL's `diffStatsSummary`; `None` when GitLab did not say.
fn size_of(answer: &Value) -> Option<Size> {
    let stats = answer.pointer("/data/project/mergeRequest/diffStatsSummary")?;
    let n = |key: &str| stats.get(key).and_then(Value::as_u64);
    Some(Size {
        additions: n("additions")?,
        deletions: n("deletions")?,
        files: n("fileCount").unwrap_or(0),
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Calls

/// A write to GitLab's API (`POST`, `PUT` or `DELETE`): GitLab's own message when it refuses.
pub(crate) async fn write(
    client: &reqwest::Client,
    host: &str,
    token: &str,
    method: &str,
    path: &str,
    body: Value,
) -> Result<Value> {
    write_or(client, host, token, method, path, body, None).await
}

/// The same, with what a 401 means for this write when it is not a token turned down: GitLab answers an approval the
/// account may not give (its own merge request, or one it approved already) with 401.
async fn write_or(
    client: &reqwest::Client,
    host: &str,
    token: &str,
    method: &str,
    path: &str,
    body: Value,
    not_allowed: Option<&str>,
) -> Result<Value> {
    let url = gitlab::url(host, path);
    let request = match method {
        "PUT" => client.put(&url),
        "DELETE" => client.delete(&url),
        _ => client.post(&url),
    };
    let response = request
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Could not reach {host}: {e}"))?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if (200..300).contains(&status) {
        return Ok(serde_json::from_str(&text).unwrap_or(Value::Null));
    }
    if status == 401
        && let Some(why) = not_allowed
        && gitlab::get::<ApiUser>(client, host, Some(token), "/user").await.is_ok()
    {
        // The token is good: the refusal is about this write.
        return Err(format!("{host} refused: {why}"));
    }
    Err(refusal(host, status, &text))
}

/// Why GitLab refused a write, in its own words when it gave some.
fn refusal(host: &str, status: u16, body: &str) -> String {
    let said = serde_json::from_str::<Value>(body).ok().and_then(|v| {
        let message = v.get("message").or_else(|| v.get("error"))?;
        Some(match message {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
    });
    match (status, said) {
        (401, _) => format!("{host} rejected the token: run `glab auth login --hostname {host}` again."),
        (_, Some(said)) => format!("{host} refused: {said}"),
        (403, None) => format!("{host} refused: your account may not do this here."),
        (405, None) => format!("{host} refused: the merge request cannot be merged now."),
        (406, None) => format!("{host} refused: the branch cannot be merged (conflicts, or not ready)."),
        (409, None) => format!("{host} refused: the merge request changed meanwhile, look at it again."),
        (_, None) => format!("{host} answered with an error ({status})."),
    }
}

/// The merge request's size, through GitLab's GraphQL API.
async fn size(client: &reqwest::Client, r: &MrRef, token: Option<&str>) -> Option<Size> {
    let query = "query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { \
                 diffStatsSummary { additions deletions fileCount } } } }";
    let mut request = client
        .post(format!("https://{}/api/graphql", r.host))
        .json(&json!({ "query": query, "variables": { "path": r.path, "iid": r.iid.to_string() } }));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let answer: Value = request.send().await.ok()?.json().await.ok()?;
    size_of(&answer)
}

/// The merge request in the dialog's shape, read now.
pub(crate) async fn view(url: &str) -> Result<PullView> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::maybe_token(&r.host).await;
    let token = token.as_deref();
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, token, &r.api("")).await?;
    let approvals: ApiApprovals = gitlab::get(&client, &r.host, token, &r.api("/approvals"))
        .await
        .unwrap_or_default();
    let reviewers: Vec<ApiReviewer> = gitlab::get(&client, &r.host, token, &r.api("/reviewers"))
        .await
        .unwrap_or_default();
    let project: ApiProject = gitlab::get(&client, &r.host, token, &r.project())
        .await
        .unwrap_or_default();
    let viewer = match token {
        Some(_) => gitlab::get::<ApiUser>(&client, &r.host, token, "/user")
            .await
            .map(|u| u.username)
            .unwrap_or_default(),
        None => String::new(),
    };
    let size = size(&client, &r, token).await;
    let mut view = to_view(&r, &mr, &approvals, &reviewers, &project, &viewer, size);
    // A fork's branch is not in this project: one of the same name here is someone else's.
    if mr.is_fork() {
        view.head_exists = false;
    } else if view.state != "open" {
        let branch = format!("{}/repository/branches/{}", r.project(), encode(&mr.source_branch));
        view.head_exists = gitlab::get::<Value>(&client, &r.host, token, &branch).await.is_ok();
    }
    Ok(view)
}

/// Approves the merge request, or asks for changes: a comment headed "Changes requested", and the approval taken back
/// when the user had given one (GitLab's REST API has no "request changes" of its own).
pub(crate) async fn review(url: &str, verdict: &str, body: &str) -> Result<()> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let body = body.trim();
    match verdict {
        "approve" => {
            write_or(
                &client,
                &r.host,
                &token,
                "POST",
                &r.api("/approve"),
                json!({}),
                Some("you approved it already, or this project does not let you approve it (its author, say)."),
            )
            .await?;
            if !body.is_empty() {
                write(
                    &client,
                    &r.host,
                    &token,
                    "POST",
                    &r.api("/notes"),
                    json!({ "body": body }),
                )
                .await?;
            }
        }
        "requestChanges" if body.is_empty() => return Err("Say what to change: it goes in a comment.".into()),
        "requestChanges" => {
            let note = format!("**Changes requested**\n\n{body}");
            write(
                &client,
                &r.host,
                &token,
                "POST",
                &r.api("/notes"),
                json!({ "body": note }),
            )
            .await?;
            // Not approved by the user: GitLab answers 404 or 401, nothing to take back.
            let _ = write(&client, &r.host, &token, "POST", &r.api("/unapprove"), json!({})).await;
        }
        _ => return Err(format!("Unknown review: {verdict}.")),
    }
    Ok(())
}

/// What `PUT …/merge` gets: the method, the head it was looked at on, auto-merge when its pipeline still runs (or when
/// asked), the message edited and the source branch removed as the options say.
fn merge_body(view: &PullView, method: &str, sha: Option<&str>, options: &MergeOptions) -> Result<Value> {
    let mut body = json!({});
    match method {
        "squash" => body["squash"] = json!(true),
        "merge" => body["squash"] = json!(false),
        _ => return Err(format!("Unknown merge method: {method}.")),
    }
    if view.merge_methods.len() == 1 {
        // The project allows one way only: GitLab picks it.
        body.as_object_mut().map(|o| o.remove("squash"));
    }
    if let Some(sha) = sha {
        body["sha"] = json!(sha);
    }
    if (view.merge_queue || options.auto) && !view.merge_train {
        body["merge_when_pipeline_succeeds"] = json!(true);
        body["auto_merge"] = json!(true);
    }
    if let Some(message) = options.message() {
        let squashed = body
            .get("squash")
            .and_then(Value::as_bool)
            .unwrap_or(view.merge_methods == ["squash"]);
        let key = if squashed {
            "squash_commit_message"
        } else {
            "merge_commit_message"
        };
        body[key] = json!(message);
    }
    // Sent either way: left out, GitLab goes by the merge request's own "delete the source branch".
    if let Some(delete) = options.delete_branch {
        body["should_remove_source_branch"] = json!(delete);
    }
    Ok(body)
}

/// Merges the merge request now, sets it to merge once its pipeline passes, or adds it to its merge train.
pub(crate) async fn merge(url: &str, method: &str, view: &PullView, options: &MergeOptions) -> Result<()> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, Some(&token), &r.api("")).await?;
    if view.merge_train {
        let path = format!("{}/merge_trains/merge_requests/{}", r.project(), r.iid);
        let mut body = json!({ "when_pipeline_succeeds": true });
        if let Some(sha) = &mr.sha {
            body["sha"] = json!(sha);
        }
        write(&client, &r.host, &token, "POST", &path, body).await?;
        return Ok(());
    }
    let body = merge_body(view, method, mr.sha.as_deref(), options)?;
    write(&client, &r.host, &token, "PUT", &r.api("/merge"), body).await?;
    Ok(())
}

/// Takes back "merge when pipeline succeeds".
pub(crate) async fn auto_merge_off(url: &str) -> Result<()> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let path = r.api("/cancel_merge_when_pipeline_succeeds");
    write(&client, &r.host, &token, "POST", &path, json!({})).await?;
    Ok(())
}

/// The title without GitLab's draft markers (`Draft:`, `[Draft]`, `(Draft)`, `WIP:`, `[WIP]`), or with `Draft: `.
pub(crate) fn draft_title(title: &str, draft: bool) -> String {
    let mut rest = title.trim();
    loop {
        let lower = rest.to_ascii_lowercase();
        let marker = ["draft:", "[draft]", "(draft)", "wip:", "[wip]"]
            .iter()
            .find(|m| lower.starts_with(*m));
        match marker {
            Some(m) => rest = rest[m.len()..].trim_start(),
            None => break,
        }
    }
    if draft {
        format!("Draft: {rest}")
    } else {
        rest.to_owned()
    }
}

/// Marks it ready, or a draft again: GitLab reads it from the title.
pub(crate) async fn set_draft(url: &str, draft: bool) -> Result<()> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, Some(&token), &r.api("")).await?;
    let title = draft_title(&mr.title, draft);
    write(&client, &r.host, &token, "PUT", &r.api(""), json!({ "title": title })).await?;
    Ok(())
}

/// Deletes the merge request's source branch; never a fork's (a branch of the same name here is another one).
pub(crate) async fn delete_branch(url: &str) -> Result<()> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, Some(&token), &r.api("")).await?;
    if mr.is_fork() {
        return Err("Its branch is in a fork: delete it there.".into());
    }
    let path = format!("{}/repository/branches/{}", r.project(), encode(&mr.source_branch));
    write(&client, &r.host, &token, "DELETE", &path, json!({})).await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// The CI loop

/// A job's state as a check's.
pub(crate) fn job_state(status: &str, allow_failure: bool) -> CheckState {
    match status {
        "success" => CheckState::Passing,
        "failed" if allow_failure => CheckState::Skipped,
        "failed" => CheckState::Failing,
        "canceled" | "canceling" | "skipped" | "manual" => CheckState::Skipped,
        // created, pending, running, preparing, scheduled, waiting_for_resource, waiting_for_callback.
        _ => CheckState::Pending,
    }
}

/// The pipeline's jobs as checks, in the pipeline's order (GitLab lists the newest first); the stage stands for the
/// workflow.
pub(crate) fn checks_of(jobs: &[ApiJob]) -> Vec<Check> {
    let mut jobs: Vec<&ApiJob> = jobs.iter().collect();
    jobs.sort_by_key(|j| j.id);
    jobs.into_iter()
        .map(|job| {
            let state = job_state(&job.status, job.allow_failure);
            Check {
                name: job.name.clone(),
                workflow: job.stage.clone().filter(|s| !s.is_empty()),
                state,
                conclusion: (state != CheckState::Pending).then(|| job.status.clone()),
                url: job.web_url.clone(),
                started_at: job.started_at.clone(),
                completed_at: job.finished_at.clone(),
                diagnosis: (state == CheckState::Failing).then(|| {
                    let reason = job.failure_reason.as_deref().filter(|r| !r.is_empty());
                    crate::ci::Diagnosis {
                        infra: reason.and_then(crate::ci::infra_of),
                        message: reason.map(|r| r.replace('_', " ")),
                    }
                }),
            }
        })
        .collect()
}

fn ci_state(state: &str) -> PullState {
    match state {
        "merged" => PullState::Merged,
        "closed" | "locked" => PullState::Closed,
        _ => PullState::Open,
    }
}

async fn fetched(client: &reqwest::Client, r: &MrRef, token: Option<&str>, mr: ApiMr) -> Result<Fetched> {
    let checks = match &mr.head_pipeline {
        Some(pipeline) => {
            let path = format!("{}/pipelines/{}/jobs?per_page={JOBS}", r.project(), pipeline.id);
            let jobs: Vec<ApiJob> = gitlab::get(client, &r.host, token, &path).await?;
            checks_of(&jobs)
        }
        None => Vec::new(),
    };
    let r = MrRef {
        iid: mr.iid,
        ..r.clone()
    };
    Ok(Fetched {
        url: r.url(),
        number: mr.iid,
        title: mr.title,
        branch: mr.source_branch,
        head_sha: mr.sha.unwrap_or_default(),
        pull_state: ci_state(&mr.state),
        checks,
    })
}

/// The merge request and its head pipeline's jobs, for the CI loop.
pub(crate) async fn ci_fetch(url: &str) -> Result<Fetched> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::maybe_token(&r.host).await;
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, token.as_deref(), &r.api("")).await?;
    fetched(&client, &r, token.as_deref(), mr).await
}

/// The merge request of a branch: its open one, else its latest; `None` without one.
pub(crate) async fn ci_fetch_branch(host: &str, path: &str, branch: &str) -> Result<Option<Fetched>> {
    let token = gitlab::maybe_token(host).await;
    let client = gitlab::client()?;
    let list_path = format!(
        "/projects/{}/merge_requests?source_branch={}&state=all&order_by=updated_at&per_page=10",
        encode(path),
        encode(branch)
    );
    let list: Vec<ApiMr> = gitlab::get(&client, host, token.as_deref(), &list_path).await?;
    let Some(mr) = pick(list) else { return Ok(None) };
    let r = MrRef {
        host: host.to_owned(),
        path: path.to_owned(),
        iid: mr.iid,
    };
    fetched(&client, &r, token.as_deref(), mr).await.map(Some)
}

/// A branch's merge request: the open one first, else the latest.
fn pick(list: Vec<ApiMr>) -> Option<ApiMr> {
    let open = list.iter().position(|m| m.state == "opened");
    let mut list = list;
    match open {
        Some(i) => Some(list.swap_remove(i)),
        None => list.into_iter().next(),
    }
}

/// A job's id from its page, `…/-/jobs/123`.
fn job_id(url: &str) -> Option<u64> {
    let (_, rest) = url.split_once("/-/jobs/")?;
    rest.split(['/', '?', '#']).next()?.parse().ok()
}

/// A job's log as the agent reads it: GitLab's section markers and colours taken out, its last `max` lines.
pub(crate) fn excerpt(trace: &str, max: usize) -> String {
    let lines: Vec<String> = trace
        .lines()
        .filter_map(|line| {
            let mut plain = String::with_capacity(line.len());
            let mut chars = line.chars().peekable();
            while let Some(c) = chars.next() {
                if c == '\u{1b}' {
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
                plain.push(c);
            }
            // `section_start:1700000000:step_script\r\e[0KExecuting…`: only what follows the last `\r`.
            let text = plain.rsplit('\r').find(|part| !part.trim().is_empty()).unwrap_or("");
            let text = text.trim_end();
            (!text.starts_with("section_start:") && !text.starts_with("section_end:")).then(|| text.to_owned())
        })
        .collect();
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

/// The failed jobs' logs, the first `max_logs`: `(check, excerpt)`.
pub(crate) async fn failing_logs(
    url: &str,
    checks: &[Check],
    max_logs: usize,
    max_lines: usize,
) -> Vec<(String, String)> {
    let Some(r) = parse(url) else { return Vec::new() };
    let token = gitlab::maybe_token(&r.host).await;
    let Ok(client) = gitlab::client() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for check in checks.iter().filter(|c| c.state == CheckState::Failing) {
        if out.len() >= max_logs {
            break;
        }
        let Some(id) = check.url.as_deref().and_then(job_id) else {
            continue;
        };
        let path = format!("{}/jobs/{id}/trace", r.project());
        match gitlab::get_raw(&client, &r.host, token.as_deref(), &path).await {
            Ok(Some(bytes)) => {
                let text = excerpt(&String::from_utf8_lossy(&bytes), max_lines);
                if !text.is_empty() {
                    let name = match &check.workflow {
                        Some(stage) => format!("{stage} / {}", check.name),
                        None => check.name.clone(),
                    };
                    out.push((name, text));
                }
            }
            Ok(None) => eprintln!("ci: no log for {} on {}", check.name, r.url()),
            Err(e) => eprintln!("ci: could not read the log of {}: {e}", check.name),
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// People

/// GitLab's service accounts (project and group access tokens' bots, GitLab's own bots): not people to assign.
fn is_bot(username: &str) -> bool {
    let u = username.to_ascii_lowercase();
    ((u.starts_with("project_") || u.starts_with("group_")) && u.contains("_bot"))
        || u.ends_with("-bot")
        || u.ends_with("[bot]")
        || u == "ghost"
}

/// The merge request's people: its author, then its assignees.
pub(crate) fn people_of(mr: &ApiMr) -> Vec<GitHubPerson> {
    let mut out: Vec<GitHubPerson> = Vec::new();
    for user in mr.author.iter().chain(&mr.assignees) {
        if user.username.is_empty() || is_bot(&user.username) || out.iter().any(|p| p.login == user.username) {
            continue;
        }
        out.push(GitHubPerson {
            login: user.username.clone(),
            name: user.name.clone().map(|n| n.trim().to_owned()).filter(|n| !n.is_empty()),
            avatar_url: user.avatar_url.clone().unwrap_or_default(),
        });
    }
    out
}

/// The people of the merge request a link names.
pub(crate) async fn people(url: &str) -> Result<Vec<GitHubPerson>> {
    let r = parse(url).ok_or("This is not a GitLab merge request link.")?;
    let token = gitlab::maybe_token(&r.host).await;
    let client = gitlab::client()?;
    let mr: ApiMr = gitlab::get(&client, &r.host, token.as_deref(), &r.api("")).await?;
    Ok(people_of(&mr))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mr(value: Value) -> ApiMr {
        serde_json::from_value(value).unwrap()
    }

    fn sample() -> Value {
        json!({
            "iid": 42, "title": "Cart: totals in cents", "description": "Fixes rounding.", "state": "opened",
            "draft": false, "author": { "username": "maya", "name": "Maya", "avatar_url": "https://gitlab.com/a.png" },
            "assignees": [{ "username": "jules", "name": "Jules" }, { "username": "maya" },
                          { "username": "project_12_bot_3f2a" }],
            "reviewers": [{ "username": "jules" }, { "username": "ana" }],
            "created_at": "2026-12-10T09:00:00Z", "source_branch": "fix/cart-cents", "target_branch": "main",
            "sha": "abc123", "detailed_merge_status": "not_approved", "has_conflicts": false, "changes_count": "6",
            "head_pipeline": { "id": 900, "status": "running", "web_url": "https://gitlab.com/x" },
            "web_url": "https://gitlab.com/halden/platform/store/-/merge_requests/42",
            "merge_when_pipeline_succeeds": false
        })
    }

    #[test]
    fn reads_merge_request_links() {
        let r = parse("https://gitlab.com/halden/platform/store/-/merge_requests/42/diffs#note_1").unwrap();
        assert_eq!(r.host, "gitlab.com");
        assert_eq!(r.path, "halden/platform/store");
        assert_eq!(r.iid, 42);
        assert_eq!(
            canonical("gitlab.halden.dev/acme/api/-/merge_requests/7?tab=pipelines").as_deref(),
            Some("https://gitlab.halden.dev/acme/api/-/merge_requests/7")
        );
        assert_eq!(parse("https://gitlab.com/acme/api/-/issues/7"), None);
        assert_eq!(parse("https://github.com/acme/api/pull/7"), None);
        assert_eq!(
            parse("https://gitlab.com/acme/-/merge_requests/7"),
            None,
            "a project needs a group"
        );
        assert_eq!(parse("https://gitlab.com/a\"b/api/-/merge_requests/7"), None);
        assert_eq!(parse("https://gitlab.com/acme/api/-/merge_requests/0"), None);
    }

    #[test]
    fn shows_a_merge_request_as_the_dialog_reads_it() {
        let r = parse("https://gitlab.com/halden/platform/store/-/merge_requests/42").unwrap();
        let approvals: ApiApprovals = serde_json::from_value(json!({
            "approved": false, "approvals_required": 2, "approvals_left": 1,
            "approved_by": [{ "user": { "username": "ana" } }]
        }))
        .unwrap();
        let reviewers: Vec<ApiReviewer> = serde_json::from_value(json!([
            { "user": { "username": "jules" }, "state": "unreviewed" },
            { "user": { "username": "ana" }, "state": "approved" },
            { "user": { "username": "bo" }, "state": "reviewed", "created_at": "2026-12-11T10:00:00Z" }
        ]))
        .unwrap();
        let project = ApiProject {
            squash_option: Some("default_on".into()),
            ..ApiProject::default()
        };
        let size = Some(Size {
            additions: 120,
            deletions: 34,
            files: 6,
        });
        let view = to_view(&r, &mr(sample()), &approvals, &reviewers, &project, "jules", size);
        assert_eq!(view.provider, "gitlab");
        assert_eq!((view.owner.as_str(), view.repo.as_str()), ("halden/platform", "store"));
        assert_eq!(view.state, "open");
        assert_eq!((view.head.as_str(), view.base.as_str()), ("fix/cart-cents", "main"));
        assert_eq!((view.additions, view.deletions, view.changed_files), (120, 34, 6));
        assert_eq!(view.review_decision.as_deref(), Some("REVIEW_REQUIRED"));
        assert_eq!(view.reviews[0].author, "ana");
        assert_eq!(view.reviews[1].state, "COMMENTED");
        assert_eq!(view.requested, ["jules"]);
        assert!(!view.mine);
        assert!(view.merge_queue, "the pipeline runs: it merges once it passes");
        assert!(!view.merge_train);
        assert_eq!(view.merge_methods, ["squash", "merge"]);
        assert_eq!(view.merge_state, "BLOCKED");
    }

    #[test]
    fn reads_a_merged_or_conflicting_merge_request() {
        let r = parse("https://gitlab.com/halden/store/-/merge_requests/42").unwrap();
        let mut value = sample();
        value["state"] = json!("merged");
        value["head_pipeline"] = Value::Null;
        value["has_conflicts"] = json!(true);
        let view = to_view(
            &r,
            &mr(value),
            &ApiApprovals::default(),
            &[],
            &ApiProject::default(),
            "maya",
            None,
        );
        assert_eq!(view.state, "merged");
        assert!(view.mine);
        assert_eq!(view.mergeable, "CONFLICTING");
        assert!(!view.merge_queue);
        assert_eq!(view.changed_files, 6, "from changes_count without GraphQL");
        assert_eq!(view.review_decision, None);
        assert_eq!(view.requested, ["jules", "ana"]);
    }

    #[test]
    fn says_when_changes_were_requested() {
        let reviewers: Vec<ApiReviewer> =
            serde_json::from_value(json!([{ "user": { "username": "ana" }, "state": "requested_changes" }])).unwrap();
        assert_eq!(
            decision(&ApiApprovals::default(), &reviewers).as_deref(),
            Some("CHANGES_REQUESTED")
        );
        let approved = ApiApprovals {
            approved: true,
            approved_by: vec![ApiApprover {
                user: ApiUser {
                    username: "ana".into(),
                    ..ApiUser::default()
                },
            }],
            ..ApiApprovals::default()
        };
        assert_eq!(decision(&approved, &[]).as_deref(), Some("APPROVED"));
    }

    #[test]
    fn builds_the_merge_body() {
        let r = parse("https://gitlab.com/halden/store/-/merge_requests/42").unwrap();
        let mut value = sample();
        value["head_pipeline"] = json!({ "id": 1, "status": "success" });
        let project = ApiProject::default();
        let view = to_view(&r, &mr(value), &ApiApprovals::default(), &[], &project, "", None);
        let none = MergeOptions::default();
        assert_eq!(
            merge_body(&view, "squash", Some("abc"), &none).unwrap(),
            json!({ "squash": true, "sha": "abc" })
        );
        let running = to_view(&r, &mr(sample()), &ApiApprovals::default(), &[], &project, "", None);
        let body = merge_body(&running, "merge", None, &none).unwrap();
        assert_eq!(body["merge_when_pipeline_succeeds"], json!(true));
        assert_eq!(body["squash"], json!(false));
        assert!(merge_body(&view, "--admin", None, &none).is_err());
        let options = MergeOptions {
            subject: Some("Receipts in the shopper's language".into()),
            body: Some("See !17".into()),
            delete_branch: Some(true),
            auto: false,
        };
        let body = merge_body(&view, "squash", None, &options).unwrap();
        assert_eq!(
            body["squash_commit_message"],
            json!("Receipts in the shopper's language\n\nSee !17")
        );
        assert_eq!(body["should_remove_source_branch"], json!(true));
        let body = merge_body(&view, "merge", None, &options).unwrap();
        assert!(body.get("squash_commit_message").is_none());
        assert_eq!(
            body["merge_commit_message"],
            json!("Receipts in the shopper's language\n\nSee !17")
        );
        let only = ApiProject {
            squash_option: Some("always".into()),
            ..ApiProject::default()
        };
        let view = to_view(&r, &mr(sample()), &ApiApprovals::default(), &[], &only, "", None);
        assert!(
            merge_body(&view, "squash", None, &none)
                .unwrap()
                .get("squash")
                .is_none()
        );
        let body = merge_body(&view, "squash", None, &options).unwrap();
        assert!(body.get("squash_commit_message").is_some());
        // Unticked, it says so: GitLab would go by the merge request's own setting otherwise.
        let keep = MergeOptions {
            delete_branch: Some(false),
            ..MergeOptions::default()
        };
        assert_eq!(
            merge_body(&view, "squash", None, &keep).unwrap()["should_remove_source_branch"],
            json!(false)
        );
        assert!(
            merge_body(&view, "squash", None, &none)
                .unwrap()
                .get("should_remove_source_branch")
                .is_none()
        );
    }

    #[test]
    fn tells_a_fork() {
        let mut value = sample();
        assert!(!mr(value.clone()).is_fork());
        value["source_project_id"] = json!(7);
        value["target_project_id"] = json!(7);
        assert!(!mr(value.clone()).is_fork());
        value["source_project_id"] = json!(9);
        assert!(mr(value).is_fork());
    }

    #[test]
    fn marks_a_draft_in_the_title() {
        assert_eq!(draft_title("Draft: Receipts", false), "Receipts");
        assert_eq!(draft_title("[WIP] (Draft) Receipts", false), "Receipts");
        assert_eq!(draft_title("Receipts", true), "Draft: Receipts");
        assert_eq!(draft_title("draft: Receipts", true), "Draft: Receipts");
    }

    #[test]
    fn reads_the_size_from_graphql() {
        let answer = json!({ "data": { "project": { "mergeRequest": {
            "diffStatsSummary": { "additions": 5, "deletions": 2, "fileCount": 1 } } } } });
        assert_eq!(
            size_of(&answer),
            Some(Size {
                additions: 5,
                deletions: 2,
                files: 1
            })
        );
        assert_eq!(size_of(&json!({ "errors": [] })), None);
    }

    #[test]
    fn jobs_are_checks() {
        let jobs: Vec<ApiJob> = serde_json::from_value(json!([
            { "id": 3, "name": "deploy", "stage": "deploy", "status": "manual" },
            { "id": 2, "name": "lint", "stage": "test", "status": "failed", "allow_failure": true },
            { "id": 1, "name": "unit", "stage": "test", "status": "failed",
              "web_url": "https://gitlab.com/halden/store/-/jobs/1" },
            { "id": 4, "name": "e2e", "stage": "test", "status": "running" }
        ]))
        .unwrap();
        let checks = checks_of(&jobs);
        let names: Vec<_> = checks.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["unit", "lint", "deploy", "e2e"]);
        assert_eq!(checks[0].state, CheckState::Failing);
        assert_eq!(checks[0].workflow.as_deref(), Some("test"));
        assert_eq!(checks[1].state, CheckState::Skipped, "allowed to fail");
        assert_eq!(checks[2].state, CheckState::Skipped, "a manual job waits for no one");
        assert_eq!(checks[3].state, CheckState::Pending);
        assert_eq!(checks[3].conclusion, None);
        assert_eq!(crate::ci::aggregate(&checks), CheckState::Failing);
        assert_eq!(job_id(checks[0].url.as_deref().unwrap()), Some(1));
    }

    #[test]
    fn a_failed_jobs_reason_says_whose_fault() {
        let jobs: Vec<ApiJob> = serde_json::from_value(json!([
            { "id": 1, "name": "test", "stage": "test", "status": "failed", "failure_reason": "ci_quota_exceeded" },
            { "id": 2, "name": "lint", "stage": "test", "status": "failed", "failure_reason": "script_failure" },
            { "id": 3, "name": "build", "stage": "build", "status": "success" }
        ]))
        .unwrap();
        let checks = checks_of(&jobs);
        let test = checks[0].diagnosis.as_ref().unwrap();
        assert_eq!(test.infra, Some(crate::ci::Infra::Billing));
        assert_eq!(test.message.as_deref(), Some("ci quota exceeded"));
        assert_eq!(checks[1].diagnosis.as_ref().unwrap().infra, None);
        assert_eq!(checks[2].diagnosis, None);
    }

    #[test]
    fn picks_the_open_merge_request_of_a_branch() {
        let mut closed = sample();
        closed["state"] = json!("closed");
        closed["iid"] = json!(41);
        let list = vec![mr(closed.clone()), mr(sample())];
        assert_eq!(pick(list).unwrap().iid, 42);
        assert_eq!(pick(vec![mr(closed)]).unwrap().iid, 41);
        assert!(pick(Vec::new()).is_none());
    }

    #[test]
    fn cleans_a_job_log() {
        let trace = "section_start:1700000000:prepare\r\u{1b}[0K\u{1b}[32;1mPreparing\u{1b}[0;m\n\
                     $ pnpm test\n\
                     \u{1b}[31mFAIL\u{1b}[0m src/cart.test.ts\n\
                     section_end:1700000010:step_script\r\u{1b}[0K\n\
                     \u{1b}[31;1mERROR: Job failed: exit code 1\u{1b}[0;m\n\n";
        assert_eq!(
            excerpt(trace, 10),
            "Preparing\n$ pnpm test\nFAIL src/cart.test.ts\nERROR: Job failed: exit code 1"
        );
        assert_eq!(
            excerpt(trace, 2),
            "… 2 earlier lines cut\nFAIL src/cart.test.ts\nERROR: Job failed: exit code 1"
        );
    }

    #[test]
    fn takes_the_author_then_the_assignees() {
        let people = people_of(&mr(sample()));
        let logins: Vec<_> = people.iter().map(|p| p.login.as_str()).collect();
        assert_eq!(logins, ["maya", "jules"]);
        assert_eq!(people[0].name.as_deref(), Some("Maya"));
    }
}
