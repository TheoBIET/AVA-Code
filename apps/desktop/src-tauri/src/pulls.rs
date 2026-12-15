//! A GitHub pull request in AVA: what it is (one GraphQL query: its state, branches, size, reviews, whether its base
//! has a merge queue and who is looking), and the reviewer's moves from its header: approve, request changes, merge or
//! add to the merge queue, through `gh` (signed in by the GitHub CLI; AVA keeps no token). A GitLab merge request's
//! link gets the same, from `gitlab_mr.rs`.

use serde::Serialize;
use serde_json::Value;

use crate::ci::{pull_parts, run_gh};
use crate::{github, gitlab_mr};

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullReview {
    pub author: String,
    /// `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`, `PENDING`.
    pub state: String,
    pub submitted_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PullView {
    /// `github` or `gitlab`: the dialog names it a pull request or a merge request.
    pub provider: String,
    pub url: String,
    pub owner: String,
    pub repo: String,
    pub number: u64,
    pub title: String,
    pub body: String,
    /// `open`, `closed` or `merged`.
    pub state: String,
    pub draft: bool,
    pub author: String,
    pub author_avatar: Option<String>,
    pub created_at: Option<String>,
    pub head: String,
    pub base: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    /// `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`; none when no review is required.
    pub review_decision: Option<String>,
    /// `MERGEABLE`, `CONFLICTING` or `UNKNOWN`.
    pub mergeable: String,
    /// GitHub's `mergeStateStatus`: `CLEAN`, `BLOCKED`, `BEHIND`, `DIRTY`, `UNSTABLE`, `DRAFT`, `UNKNOWN`…
    pub merge_state: String,
    pub in_merge_queue: bool,
    /// Its base branch merges through a merge queue: merging adds it to the queue.
    pub merge_queue: bool,
    /// GitLab: the queue is the project's merge train (else merging waits for the running pipeline).
    pub merge_train: bool,
    /// The merge methods the repository allows, best first: `squash`, `merge`, `rebase`.
    pub merge_methods: Vec<String>,
    /// Who is signed in to `gh`, and whether the pull request is theirs (GitHub refuses its author's review).
    pub viewer: String,
    pub mine: bool,
    pub reviews: Vec<PullReview>,
    /// The people and teams asked to review.
    pub requested: Vec<String>,
}

/// One query for everything the header shows; the parts come from `pull_parts`, so they are safe in the query.
fn query(owner: &str, repo: &str, number: u64) -> String {
    format!(
        r#"query {{
  viewer {{ login }}
  repository(owner: "{owner}", name: "{repo}") {{
    defaultBranchRef {{ name }}
    mergeQueue {{ url }}
    squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed
    pullRequest(number: {number}) {{
      number title url state isDraft body createdAt
      author {{ login avatarUrl }}
      headRefName baseRefName additions deletions changedFiles
      reviewDecision mergeable mergeStateStatus isInMergeQueue
      latestReviews(first: 30) {{ nodes {{ author {{ login }} state submittedAt }} }}
      reviewRequests(first: 30) {{ nodes {{ requestedReviewer {{ ... on User {{ login }} ... on Team {{ name }} }} }} }}
    }}
  }}
}}"#
    )
}

fn text(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn number(value: &Value, pointer: &str) -> u64 {
    value.pointer(pointer).and_then(Value::as_u64).unwrap_or(0)
}

/// The pull request from the query's answer; an error when GitHub has none of that number.
fn parse(data: &Value, owner: &str, repo: &str, number_asked: u64) -> Result<PullView> {
    let repository = data
        .get("repository")
        .filter(|r| !r.is_null())
        .ok_or_else(|| format!("{owner}/{repo} is not a repository your GitHub account can see."))?;
    let pull = repository
        .get("pullRequest")
        .filter(|p| !p.is_null())
        .ok_or_else(|| format!("{owner}/{repo} has no pull request #{number_asked}."))?;
    let viewer = text(data, "/viewer/login");
    let author = text(pull, "/author/login");
    let base = text(pull, "/baseRefName");
    let flag = |key: &str| repository.get(key).and_then(Value::as_bool).unwrap_or(false);
    let merge_methods = [
        ("squash", "squashMergeAllowed"),
        ("merge", "mergeCommitAllowed"),
        ("rebase", "rebaseMergeAllowed"),
    ]
    .iter()
    .filter(|(_, key)| flag(key))
    .map(|(method, _)| (*method).to_owned())
    .collect();
    // The queue asked for is the default branch's: a pull request into another branch merges as usual.
    let merge_queue = repository.get("mergeQueue").is_some_and(|q| !q.is_null())
        && text(repository, "/defaultBranchRef/name") == base;
    let reviews = pull
        .pointer("/latestReviews/nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| PullReview {
            author: text(r, "/author/login"),
            state: text(r, "/state"),
            submitted_at: r.get("submittedAt").and_then(Value::as_str).map(str::to_owned),
        })
        .collect();
    let requested = pull
        .pointer("/reviewRequests/nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let who = r.get("requestedReviewer")?;
            who.get("login")
                .or_else(|| who.get("name"))?
                .as_str()
                .map(str::to_owned)
        })
        .collect();
    Ok(PullView {
        provider: "github".into(),
        url: text(pull, "/url"),
        owner: owner.to_owned(),
        repo: repo.to_owned(),
        number: number(pull, "/number"),
        title: text(pull, "/title"),
        body: text(pull, "/body"),
        state: text(pull, "/state").to_ascii_lowercase(),
        draft: pull.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        mine: !viewer.is_empty() && viewer.eq_ignore_ascii_case(&author),
        author,
        author_avatar: pull
            .pointer("/author/avatarUrl")
            .and_then(Value::as_str)
            .map(str::to_owned),
        created_at: pull.get("createdAt").and_then(Value::as_str).map(str::to_owned),
        head: text(pull, "/headRefName"),
        base,
        additions: number(pull, "/additions"),
        deletions: number(pull, "/deletions"),
        changed_files: number(pull, "/changedFiles"),
        review_decision: pull.get("reviewDecision").and_then(Value::as_str).map(str::to_owned),
        mergeable: text(pull, "/mergeable"),
        merge_state: text(pull, "/mergeStateStatus"),
        in_merge_queue: pull.get("isInMergeQueue").and_then(Value::as_bool).unwrap_or(false),
        merge_queue,
        merge_train: false,
        merge_methods,
        viewer,
        reviews,
        requested,
    })
}

async fn view(url: &str) -> Result<PullView> {
    let (owner, repo, number) = pull_parts(url).ok_or("This is not a GitHub pull request link.")?;
    let token = github::blocking(github::gh_token).await?;
    let data: Value = github::graphql(&github::client()?, &token, &query(&owner, &repo, number)).await?;
    parse(&data, &owner, &repo, number)
}

/// A review's `gh pr review` arguments: `approve` (a comment optional) or `requestChanges` (a comment needed).
fn review_args(url: &str, verdict: &str, body: &str) -> Result<Vec<String>> {
    let body = body.trim();
    let mut args = vec!["pr".to_owned(), "review".to_owned(), url.to_owned()];
    match verdict {
        "approve" => args.push("--approve".to_owned()),
        "requestChanges" if body.is_empty() => return Err("Say what to change: GitHub needs a comment.".into()),
        "requestChanges" => args.push("--request-changes".to_owned()),
        _ => return Err(format!("Unknown review: {verdict}.")),
    }
    if !body.is_empty() {
        args.extend(["--body".to_owned(), body.to_owned()]);
    }
    Ok(args)
}

/// `gh pr merge`'s arguments: into the merge queue (GitHub picks the method; it waits for the checks), or merged now
/// with `method`.
fn merge_args(url: &str, queue: bool, method: &str) -> Result<Vec<String>> {
    let mut args = vec!["pr".to_owned(), "merge".to_owned(), url.to_owned()];
    if queue {
        return Ok(args);
    }
    match method {
        "squash" | "merge" | "rebase" => args.push(format!("--{method}")),
        _ => return Err(format!("Unknown merge method: {method}.")),
    }
    Ok(args)
}

async fn gh(args: Vec<String>) -> Result<()> {
    github::blocking(move || {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        run_gh(&args, None).map(|_| ())
    })
    .await
}

/// A GitHub pull request or a GitLab merge request, read now.
#[tauri::command]
pub async fn pull_view(url: String) -> Result<PullView> {
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_mr::view(&url).await;
    }
    view(&url).await
}

/// Approves the pull request or asks for changes, then reads it again.
#[tauri::command]
pub async fn pull_review(url: String, verdict: String, body: String) -> Result<PullView> {
    if gitlab_mr::parse(&url).is_some() {
        gitlab_mr::review(&url, &verdict, &body).await?;
        crate::ci::ci_refresh(Some(url.clone()));
        return gitlab_mr::view(&url).await;
    }
    let current = view(&url).await?;
    if current.mine {
        return Err("This is your pull request: GitHub does not let its author review it.".into());
    }
    gh(review_args(&current.url, &verdict, &body)?).await?;
    crate::ci::ci_refresh(Some(current.url.clone()));
    view(&url).await
}

/// Merges the pull request (`method`, one the repository allows), or adds it to its base's merge queue.
#[tauri::command]
pub async fn pull_merge(url: String, method: String) -> Result<PullView> {
    if gitlab_mr::parse(&url).is_some() {
        let current = gitlab_mr::view(&url).await?;
        gitlab_mr::merge(&url, &method, &current).await?;
        crate::ci::ci_refresh(Some(current.url.clone()));
        return gitlab_mr::view(&url).await;
    }
    let current = view(&url).await?;
    gh(merge_args(&current.url, current.merge_queue, &method)?).await?;
    crate::ci::ci_refresh(Some(current.url.clone()));
    view(&url).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn answer(author: &str, queue: bool) -> Value {
        json!({
            "viewer": { "login": "jules" },
            "repository": {
                "defaultBranchRef": { "name": "main" },
                "mergeQueue": if queue { json!({ "url": "https://github.com/halden/store/queue/main" }) } else { Value::Null },
                "squashMergeAllowed": true, "mergeCommitAllowed": false, "rebaseMergeAllowed": true,
                "pullRequest": {
                    "number": 214, "title": "Cart: totals in cents", "url": "https://github.com/halden/store/pull/214",
                    "state": "OPEN", "isDraft": false, "body": "Fixes rounding.", "createdAt": "2026-12-10T09:00:00Z",
                    "author": { "login": author, "avatarUrl": "https://avatars.githubusercontent.com/u/1" },
                    "headRefName": "fix/cart-cents", "baseRefName": "main",
                    "additions": 120, "deletions": 34, "changedFiles": 6,
                    "reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED",
                    "isInMergeQueue": false,
                    "latestReviews": { "nodes": [
                        { "author": { "login": "maya" }, "state": "COMMENTED", "submittedAt": "2026-12-11T10:00:00Z" }
                    ] },
                    "reviewRequests": { "nodes": [
                        { "requestedReviewer": { "login": "jules" } },
                        { "requestedReviewer": { "name": "web" } },
                        { "requestedReviewer": null }
                    ] }
                }
            }
        })
    }

    #[test]
    fn reads_a_pull_request() {
        let pull = parse(&answer("maya", true), "halden", "store", 214).unwrap();
        assert_eq!(pull.number, 214);
        assert_eq!(pull.state, "open");
        assert_eq!(pull.head, "fix/cart-cents");
        assert!(!pull.mine);
        assert!(pull.merge_queue);
        assert_eq!(pull.merge_methods, ["squash", "rebase"]);
        assert_eq!(pull.requested, ["jules", "web"]);
        assert_eq!(pull.reviews[0].state, "COMMENTED");
        assert_eq!(pull.review_decision.as_deref(), Some("REVIEW_REQUIRED"));
    }

    #[test]
    fn knows_your_own_pull_request() {
        let pull = parse(&answer("Jules", false), "halden", "store", 214).unwrap();
        assert!(pull.mine);
        assert!(!pull.merge_queue);
    }

    #[test]
    fn a_queue_on_another_branch_does_not_count() {
        let mut data = answer("maya", true);
        data["repository"]["pullRequest"]["baseRefName"] = json!("release/1.2");
        assert!(!parse(&data, "halden", "store", 214).unwrap().merge_queue);
    }

    #[test]
    fn says_when_there_is_no_such_pull_request() {
        let mut data = answer("maya", false);
        data["repository"]["pullRequest"] = Value::Null;
        assert_eq!(
            parse(&data, "halden", "store", 999).unwrap_err(),
            "halden/store has no pull request #999."
        );
    }

    #[test]
    fn builds_the_review_command() {
        let url = "https://github.com/halden/store/pull/214";
        assert_eq!(
            review_args(url, "approve", " ").unwrap(),
            ["pr", "review", url, "--approve"]
        );
        assert_eq!(
            review_args(url, "requestChanges", "Round in cents.").unwrap(),
            ["pr", "review", url, "--request-changes", "--body", "Round in cents."]
        );
        assert!(review_args(url, "requestChanges", "  ").is_err());
        assert!(review_args(url, "close", "").is_err());
    }

    #[test]
    fn builds_the_merge_command() {
        let url = "https://github.com/halden/store/pull/214";
        assert_eq!(merge_args(url, true, "squash").unwrap(), ["pr", "merge", url]);
        assert_eq!(
            merge_args(url, false, "squash").unwrap(),
            ["pr", "merge", url, "--squash"]
        );
        assert!(merge_args(url, false, "--admin").is_err());
    }
}
