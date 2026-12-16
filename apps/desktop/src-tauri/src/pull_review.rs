//! A pull request's or a merge request's contents in AVA's dialog: its changed files (each one's text before and
//! after, for the Code tab's diff view), its commits, and its discussion (threads on lines, replies, resolving, and
//! general comments). GitHub through `gh` (`gh api`, REST and GraphQL; AVA keeps no token), GitLab through its API with
//! the GitLab CLI's token (`gitlab_review.rs`).

use serde::Serialize;
use serde_json::Value;

use crate::ci::{pull_parts, run_gh};
use crate::{github, gitlab_mr, gitlab_review};

type Result<T> = std::result::Result<T, String>;

/// A file's text is shown up to this size; a bigger one is left to the provider's site.
pub(crate) const MAX_TEXT: usize = 1024 * 1024;
/// Files listed, at most (GitHub stops at 3000).
const MAX_FILES: usize = 3000;

/// One `@@ -a,b +c,d @@` of a file's diff: the lines a comment may go on (GitHub takes them only there).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFile {
    pub path: String,
    /// Its path before a rename.
    pub previous_path: Option<String>,
    /// `added`, `modified`, `removed` or `renamed`.
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub hunks: Vec<Hunk>,
    /// The provider gave no diff for it (binary, or too large).
    pub no_diff: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullFiles {
    /// What the diff is against: the merge base of the head and its base branch.
    pub base_sha: String,
    pub head_sha: String,
    /// GitLab's `start_sha` (its base branch's head when the diff was made); a new line comment is anchored to it.
    pub start_sha: String,
    pub files: Vec<PullFile>,
}

/// A file's text before and after, for the diff view; `None` where it is not there (added, removed), or too large.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTexts {
    pub before: Option<String>,
    pub after: Option<String>,
    /// Bytes, not text: nothing to show.
    pub binary: bool,
    pub too_large: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullCommit {
    pub sha: String,
    /// Its message's first line.
    pub title: String,
    pub author: String,
    pub avatar: Option<String>,
    pub at: Option<String>,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullComment {
    pub id: String,
    pub author: String,
    pub avatar: Option<String>,
    pub body: String,
    pub created_at: Option<String>,
    /// Written by whoever AVA is signed in as.
    pub mine: bool,
    /// A review's verdict when the comment is a review's body (`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`).
    pub review: Option<String>,
}

/// A thread of comments: on a line of a file, or (GitLab) a discussion on the merge request itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewThread {
    pub id: String,
    /// The file it is on; `None` for a GitLab discussion that is not on a line.
    pub path: Option<String>,
    /// Its line in the new text, when it is on one.
    pub line: Option<u32>,
    /// Its line in the old text, when it is on a removed line (or an unchanged one, on GitLab).
    pub old_line: Option<u32>,
    pub resolved: bool,
    pub resolvable: bool,
    /// The lines it was on changed since: GitHub shows it on the diff it was written on.
    pub outdated: bool,
    pub comments: Vec<PullComment>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullDiscussion {
    pub threads: Vec<ReviewThread>,
    /// Comments on the pull request itself, oldest first.
    pub comments: Vec<PullComment>,
}

/// Where a new comment on a line goes: the file (its old path too, for GitLab) and the line, in the new text or, for a
/// removed line, the old one. GitLab wants both lines for an unchanged one.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LinePlace {
    pub path: String,
    pub old_path: Option<String>,
    pub line: Option<u32>,
    pub old_line: Option<u32>,
    pub base_sha: String,
    pub head_sha: String,
    pub start_sha: String,
}

// ---------------------------------------------------------------------------------------------------------------
// Reading answers (pure, tested)

/// The hunks of a unified diff, from their headers.
pub(crate) fn hunks_of(patch: &str) -> Vec<Hunk> {
    fn range(text: &str) -> Option<(u32, u32)> {
        let mut parts = text.split(',');
        let start = parts.next()?.parse().ok()?;
        let lines = match parts.next() {
            Some(n) => n.parse().ok()?,
            None => 1,
        };
        Some((start, lines))
    }
    patch
        .lines()
        .filter_map(|line| line.strip_prefix("@@ -"))
        .filter_map(|rest| {
            let (ranges, _) = rest.split_once(" @@")?;
            let (old, new) = ranges.split_once(" +")?;
            let (old_start, old_lines) = range(old)?;
            let (new_start, new_lines) = range(new)?;
            Some(Hunk {
                old_start,
                old_lines,
                new_start,
                new_lines,
            })
        })
        .collect()
}

/// Lines added and removed in a unified diff.
pub(crate) fn counts_of(patch: &str) -> (u64, u64) {
    let mut added = 0;
    let mut removed = 0;
    for line in patch.lines() {
        if line.starts_with("+++ ") || line.starts_with("--- ") {
            continue;
        }
        match line.as_bytes().first() {
            Some(b'+') => added += 1,
            Some(b'-') => removed += 1,
            _ => {}
        }
    }
    (added, removed)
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

fn line_of(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
}

/// GitHub's `pulls/N/files` page.
pub(crate) fn github_files(page: &Value) -> Vec<PullFile> {
    page.as_array()
        .into_iter()
        .flatten()
        .map(|f| {
            let patch = f.get("patch").and_then(Value::as_str);
            let status = match f.get("status").and_then(Value::as_str).unwrap_or("modified") {
                "added" => "added",
                "removed" => "removed",
                "renamed" => "renamed",
                _ => "modified",
            };
            PullFile {
                path: text(f, "/filename"),
                previous_path: some_text(f, "/previous_filename"),
                status: status.into(),
                additions: f.get("additions").and_then(Value::as_u64).unwrap_or(0),
                deletions: f.get("deletions").and_then(Value::as_u64).unwrap_or(0),
                hunks: patch.map(hunks_of).unwrap_or_default(),
                no_diff: patch.is_none(),
            }
        })
        .collect()
}

/// GitHub's `pulls/N/commits`.
pub(crate) fn github_commits(list: &Value) -> Vec<PullCommit> {
    list.as_array()
        .into_iter()
        .flatten()
        .map(|c| PullCommit {
            sha: text(c, "/sha"),
            title: text(c, "/commit/message").lines().next().unwrap_or_default().to_owned(),
            author: some_text(c, "/author/login").unwrap_or_else(|| text(c, "/commit/author/name")),
            avatar: some_text(c, "/author/avatar_url"),
            at: some_text(c, "/commit/author/date"),
            url: some_text(c, "/html_url"),
        })
        .collect()
}

fn github_comment(node: &Value, viewer: &str, review: Option<String>) -> PullComment {
    let author = text(node, "/author/login");
    PullComment {
        id: text(node, "/id"),
        mine: !viewer.is_empty() && author.eq_ignore_ascii_case(viewer),
        avatar: some_text(node, "/author/avatarUrl"),
        author: if author.is_empty() { "ghost".into() } else { author },
        body: text(node, "/body"),
        created_at: some_text(node, "/createdAt").or_else(|| some_text(node, "/submittedAt")),
        review,
    }
}

/// The discussion query's answer: threads on lines, and comments on the pull request (its comments, and the reviews
/// that said something), oldest first.
pub(crate) fn github_discussion(data: &Value) -> Result<PullDiscussion> {
    let pull = data
        .pointer("/repository/pullRequest")
        .filter(|p| !p.is_null())
        .ok_or("GitHub has no such pull request, or your account cannot see it.")?;
    let viewer = text(data, "/viewer/login");
    let nodes = |pointer: &str| -> Vec<Value> {
        pull.pointer(pointer)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let threads = nodes("/reviewThreads/nodes")
        .iter()
        .map(|t| {
            let outdated = t.get("isOutdated").and_then(Value::as_bool).unwrap_or(false);
            let at = line_of(t, "line").or_else(|| line_of(t, "originalLine"));
            let left = t.get("diffSide").and_then(Value::as_str) == Some("LEFT");
            ReviewThread {
                id: text(t, "/id"),
                path: some_text(t, "/path"),
                line: if left { None } else { at },
                old_line: if left { at } else { None },
                resolved: t.get("isResolved").and_then(Value::as_bool).unwrap_or(false),
                resolvable: true,
                outdated,
                comments: t
                    .pointer("/comments/nodes")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .map(|c| github_comment(c, &viewer, None))
                    .collect(),
            }
        })
        .collect();
    let mut comments: Vec<PullComment> = nodes("/comments/nodes")
        .iter()
        .map(|c| github_comment(c, &viewer, None))
        .collect();
    comments.extend(
        nodes("/reviews/nodes")
            .iter()
            .filter(|r| !text(r, "/body").trim().is_empty())
            .map(|r| github_comment(r, &viewer, some_text(r, "/state"))),
    );
    comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    Ok(PullDiscussion { threads, comments })
}

fn discussion_query(owner: &str, repo: &str, number: u64) -> String {
    format!(
        r#"query {{
  viewer {{ login }}
  repository(owner: "{owner}", name: "{repo}") {{
    pullRequest(number: {number}) {{
      reviewThreads(first: 100) {{ nodes {{
        id isResolved isOutdated path line originalLine diffSide
        comments(first: 50) {{ nodes {{ id body createdAt author {{ login avatarUrl }} }} }}
      }} }}
      comments(first: 100) {{ nodes {{ id body createdAt author {{ login avatarUrl }} }} }}
      reviews(first: 50) {{ nodes {{ id body state submittedAt author {{ login avatarUrl }} }} }}
    }}
  }}
}}"#
    )
}

/// A path in a REST URL: each segment escaped, the slashes kept.
pub(crate) fn path_in_url(path: &str) -> String {
    crate::pulls::branch_path(path)
}

/// A text from bytes, or why there is none to show.
pub(crate) fn as_text(bytes: Option<Vec<u8>>) -> (Option<String>, bool, bool) {
    match bytes {
        None => (None, false, false),
        Some(bytes) if bytes.len() > MAX_TEXT => (None, false, true),
        Some(bytes) if bytes.contains(&0) => (None, true, false),
        Some(bytes) => (Some(String::from_utf8_lossy(&bytes).into_owned()), false, false),
    }
}

/// Both sides of a file into one answer.
pub(crate) fn texts(before: Option<Vec<u8>>, after: Option<Vec<u8>>) -> FileTexts {
    let (before, binary_before, large_before) = as_text(before);
    let (after, binary_after, large_after) = as_text(after);
    FileTexts {
        before,
        after,
        binary: binary_before || binary_after,
        too_large: large_before || large_after,
    }
}

// ---------------------------------------------------------------------------------------------------------------
// GitHub, through `gh`

/// `gh api` with arguments, its answer as JSON.
fn gh_json(args: &[&str]) -> Result<Value> {
    let mut all = vec!["api"];
    all.extend_from_slice(args);
    let out = run_gh(&all, None)?;
    if out.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&out).map_err(|e| format!("gh answered something else: {e}"))
}

fn parts(url: &str) -> Result<(String, String, u64)> {
    pull_parts(url).ok_or_else(|| "This is not a GitHub pull request link.".to_owned())
}

fn github_files_now(url: &str) -> Result<PullFiles> {
    let (owner, repo, number) = parts(url)?;
    let pull = gh_json(&[&format!("repos/{owner}/{repo}/pulls/{number}")])?;
    let head_sha = text(&pull, "/head/sha");
    let base_tip = text(&pull, "/base/sha");
    // GitHub's diff is against the merge base, not the base branch's head.
    let base_sha = run_gh(
        &[
            "api",
            &format!("repos/{owner}/{repo}/compare/{base_tip}...{head_sha}?per_page=1"),
            "--jq",
            ".merge_base_commit.sha",
        ],
        None,
    )
    .map(|s| s.trim().to_owned())
    .ok()
    .filter(|s| !s.is_empty())
    .unwrap_or_else(|| base_tip.clone());
    let mut files = Vec::new();
    for page in 1..=MAX_FILES / 100 {
        let answer = gh_json(&[&format!(
            "repos/{owner}/{repo}/pulls/{number}/files?per_page=100&page={page}"
        )])?;
        let found = github_files(&answer);
        let last = found.len() < 100;
        files.extend(found);
        if last {
            break;
        }
    }
    Ok(PullFiles {
        start_sha: base_tip,
        base_sha,
        head_sha,
        files,
    })
}

/// Where a file's bytes at a commit are read from (the contents API, so private repositories work too).
fn github_raw_url(owner: &str, repo: &str, path: &str, sha: &str) -> String {
    format!(
        "https://api.github.com/repos/{owner}/{repo}/contents/{}?ref={sha}",
        path_in_url(path)
    )
}

fn github_discussion_now(url: &str) -> Result<PullDiscussion> {
    let (owner, repo, number) = parts(url)?;
    let answer = gh_json(&[
        "graphql",
        "-f",
        &format!("query={}", discussion_query(&owner, &repo, number)),
    ])?;
    let data = answer.get("data").cloned().unwrap_or(Value::Null);
    github_discussion(&data)
}

fn github_mutation(query: &str, vars: &[(&str, &str)]) -> Result<()> {
    let mut args = vec!["graphql".to_owned(), "-f".to_owned(), format!("query={query}")];
    for (key, value) in vars {
        args.push("-f".to_owned());
        args.push(format!("{key}={value}"));
    }
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    gh_json(&args).map(|_| ())
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

fn need_text(body: &str) -> Result<&str> {
    let body = body.trim();
    if body.is_empty() {
        return Err("Write something first.".into());
    }
    Ok(body)
}

/// Its changed files, and the commits its diff is between.
#[tauri::command]
pub async fn pull_files(url: String) -> Result<PullFiles> {
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_review::files(&url).await;
    }
    github::blocking(move || github_files_now(&url)).await
}

/// A file's text before and after (its old path for a rename), for the diff view.
#[tauri::command]
pub async fn pull_file_texts(
    url: String,
    path: String,
    previous_path: Option<String>,
    status: String,
    base_sha: String,
    head_sha: String,
) -> Result<FileTexts> {
    let old_path = previous_path.unwrap_or_else(|| path.clone());
    let want_before = status != "added";
    let want_after = status != "removed";
    if gitlab_mr::parse(&url).is_some() {
        let before = if want_before {
            gitlab_review::raw(&url, &old_path, &base_sha).await?
        } else {
            None
        };
        let after = if want_after {
            gitlab_review::raw(&url, &path, &head_sha).await?
        } else {
            None
        };
        return Ok(texts(before, after));
    }
    let (owner, repo, _) = parts(&url)?;
    let token = github::blocking(github::gh_token).await?;
    let client = github::client()?;
    let before = if want_before {
        github::get_raw(&client, &token, &github_raw_url(&owner, &repo, &old_path, &base_sha)).await?
    } else {
        None
    };
    let after = if want_after {
        github::get_raw(&client, &token, &github_raw_url(&owner, &repo, &path, &head_sha)).await?
    } else {
        None
    };
    Ok(texts(before, after))
}

/// Its commits, oldest first.
#[tauri::command]
pub async fn pull_commits(url: String) -> Result<Vec<PullCommit>> {
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_review::commits(&url).await;
    }
    github::blocking(move || {
        let (owner, repo, number) = parts(&url)?;
        let list = gh_json(&[&format!("repos/{owner}/{repo}/pulls/{number}/commits?per_page=100")])?;
        Ok(github_commits(&list))
    })
    .await
}

/// Its threads and comments.
#[tauri::command]
pub async fn pull_discussion(url: String) -> Result<PullDiscussion> {
    if gitlab_mr::parse(&url).is_some() {
        return gitlab_review::discussion(&url).await;
    }
    github::blocking(move || github_discussion_now(&url)).await
}

/// A comment on the pull request itself.
#[tauri::command]
pub async fn pull_comment(url: String, body: String) -> Result<PullDiscussion> {
    need_text(&body)?;
    if gitlab_mr::parse(&url).is_some() {
        gitlab_review::comment(&url, body.trim()).await?;
        return gitlab_review::discussion(&url).await;
    }
    github::blocking(move || {
        let (owner, repo, number) = parts(&url)?;
        gh_json(&[
            "-X",
            "POST",
            &format!("repos/{owner}/{repo}/issues/{number}/comments"),
            "-f",
            &format!("body={}", body.trim()),
        ])?;
        github_discussion_now(&url)
    })
    .await
}

/// A new thread on a line.
#[tauri::command]
pub async fn pull_thread_start(url: String, place: LinePlace, body: String) -> Result<PullDiscussion> {
    need_text(&body)?;
    if place.line.is_none() && place.old_line.is_none() {
        return Err("Pick a line to comment on.".into());
    }
    if gitlab_mr::parse(&url).is_some() {
        gitlab_review::start_thread(&url, &place, body.trim()).await?;
        return gitlab_review::discussion(&url).await;
    }
    github::blocking(move || {
        let (owner, repo, number) = parts(&url)?;
        let (line, side) = match place.line {
            Some(line) => (line, "RIGHT"),
            None => (place.old_line.unwrap_or(1), "LEFT"),
        };
        gh_json(&[
            "-X",
            "POST",
            &format!("repos/{owner}/{repo}/pulls/{number}/comments"),
            "-f",
            &format!("body={}", body.trim()),
            "-f",
            &format!("commit_id={}", place.head_sha),
            "-f",
            &format!("path={}", place.path),
            "-F",
            &format!("line={line}"),
            "-f",
            &format!("side={side}"),
        ])?;
        github_discussion_now(&url)
    })
    .await
}

/// A reply in a thread.
#[tauri::command]
pub async fn pull_thread_reply(url: String, thread_id: String, body: String) -> Result<PullDiscussion> {
    need_text(&body)?;
    if gitlab_mr::parse(&url).is_some() {
        gitlab_review::reply(&url, &thread_id, body.trim()).await?;
        return gitlab_review::discussion(&url).await;
    }
    github::blocking(move || {
        github_mutation(
            "mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { id } } }",
            &[("id", &thread_id), ("body", body.trim())],
        )?;
        github_discussion_now(&url)
    })
    .await
}

/// Resolves a thread, or opens it again.
#[tauri::command]
pub async fn pull_thread_resolve(url: String, thread_id: String, resolved: bool) -> Result<PullDiscussion> {
    if gitlab_mr::parse(&url).is_some() {
        gitlab_review::resolve(&url, &thread_id, resolved).await?;
        return gitlab_review::discussion(&url).await;
    }
    github::blocking(move || {
        let query = if resolved {
            "mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { id } } }"
        } else {
            "mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { id } } }"
        };
        github_mutation(query, &[("id", &thread_id)])?;
        github_discussion_now(&url)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_hunks_and_counts() {
        let patch = "@@ -1,3 +1,4 @@\n line\n-old\n+new\n+more\n line\n@@ -40 +41,2 @@ fn x()\n-a\n+b\n+c";
        assert_eq!(
            hunks_of(patch),
            [
                Hunk {
                    old_start: 1,
                    old_lines: 3,
                    new_start: 1,
                    new_lines: 4
                },
                Hunk {
                    old_start: 40,
                    old_lines: 1,
                    new_start: 41,
                    new_lines: 2
                }
            ]
        );
        assert_eq!(counts_of(patch), (4, 2));
        assert_eq!(counts_of("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b"), (1, 1));
    }

    #[test]
    fn reads_githubs_files_and_commits() {
        let files = github_files(&json!([
            { "filename": "src/cart.ts", "status": "modified", "additions": 2, "deletions": 1, "patch": "@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d" },
            { "filename": "logo.png", "status": "added", "additions": 0, "deletions": 0 },
            { "filename": "src/new.ts", "previous_filename": "src/old.ts", "status": "renamed", "additions": 0, "deletions": 0, "patch": "" }
        ]));
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].hunks.len(), 1);
        assert!(files[1].no_diff && files[1].status == "added");
        assert_eq!(files[2].previous_path.as_deref(), Some("src/old.ts"));
        let commits = github_commits(&json!([{
            "sha": "abc", "html_url": "https://github.com/halden/store/commit/abc",
            "commit": { "message": "Cart: totals in cents\n\nRounds once.", "author": { "name": "Maya", "date": "2026-12-12T10:00:00Z" } },
            "author": null
        }]));
        assert_eq!(commits[0].title, "Cart: totals in cents");
        assert_eq!(commits[0].author, "Maya");
    }

    #[test]
    fn reads_githubs_discussion() {
        let data = json!({
            "viewer": { "login": "maya" },
            "repository": { "pullRequest": {
                "reviewThreads": { "nodes": [
                    { "id": "T1", "isResolved": false, "isOutdated": false, "path": "src/cart.ts", "line": 12, "originalLine": 12, "diffSide": "RIGHT",
                      "comments": { "nodes": [ { "id": "C1", "body": "Why cents?", "createdAt": "2026-12-12T10:00:00Z", "author": { "login": "jules", "avatarUrl": null } } ] } },
                    { "id": "T2", "isResolved": true, "isOutdated": true, "path": "src/cart.ts", "line": null, "originalLine": 7, "diffSide": "LEFT",
                      "comments": { "nodes": [ { "id": "C2", "body": "Gone", "createdAt": "2026-12-12T09:00:00Z", "author": { "login": "maya" } } ] } }
                ] },
                "comments": { "nodes": [ { "id": "I1", "body": "Looks good", "createdAt": "2026-12-12T11:00:00Z", "author": { "login": "jules" } } ] },
                "reviews": { "nodes": [
                    { "id": "R1", "body": "", "state": "APPROVED", "submittedAt": "2026-12-12T12:00:00Z", "author": { "login": "jules" } },
                    { "id": "R2", "body": "Two things", "state": "CHANGES_REQUESTED", "submittedAt": "2026-12-12T08:00:00Z", "author": { "login": "jules" } }
                ] }
            } }
        });
        let d = github_discussion(&data).unwrap();
        assert_eq!(d.threads[0].line, Some(12));
        assert_eq!(d.threads[1].old_line, Some(7));
        assert!(d.threads[1].outdated && d.threads[1].resolved && d.threads[1].comments[0].mine);
        assert_eq!(d.comments.len(), 2);
        assert_eq!(d.comments[0].review.as_deref(), Some("CHANGES_REQUESTED"));
        assert!(github_discussion(&json!({ "repository": { "pullRequest": null } })).is_err());
    }

    #[test]
    fn tells_text_from_bytes() {
        let t = texts(Some(b"a\nb".to_vec()), None);
        assert_eq!(t.before.as_deref(), Some("a\nb"));
        assert!(t.after.is_none() && !t.binary);
        assert!(texts(Some(vec![0, 1, 2]), None).binary);
        assert!(texts(None, Some(vec![b'a'; MAX_TEXT + 1])).too_large);
    }
}
