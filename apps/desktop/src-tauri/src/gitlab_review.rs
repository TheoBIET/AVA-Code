//! A GitLab merge request's contents in AVA's dialog (`pull_review.rs`'s twin): its diffs, a file's text at a commit,
//! its commits, and its discussions (threads on lines, replies, resolving, comments on the merge request), through
//! GitLab's API with the GitLab CLI's token.

use serde_json::{Value, json};

use crate::gitlab::{self, encode};
use crate::gitlab_mr::{self, ApiMr, ApiUser, MrRef};
use crate::pull_review::{
    LinePlace, PullComment, PullCommit, PullDiscussion, PullFile, PullFiles, ReviewThread, counts_of, hunks_of,
    path_in_url,
};

type Result<T> = std::result::Result<T, String>;

/// Pages of 100 diffs or discussions read, at most.
const MAX_PAGES: usize = 30;

fn mr(url: &str) -> Result<MrRef> {
    gitlab_mr::parse(url).ok_or_else(|| "This is not a GitLab merge request link.".to_owned())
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

fn line(value: &Value, pointer: &str) -> Option<u32> {
    value
        .pointer(pointer)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
}

/// GitLab's diffs (`…/diffs`, or `…/changes`'s `changes`) as files.
pub(crate) fn files_of(list: &[Value]) -> Vec<PullFile> {
    list.iter()
        .map(|d| {
            let diff = text(d, "/diff");
            let flag = |key: &str| d.get(key).and_then(Value::as_bool).unwrap_or(false);
            let status = if flag("new_file") {
                "added"
            } else if flag("deleted_file") {
                "removed"
            } else if flag("renamed_file") {
                "renamed"
            } else {
                "modified"
            };
            let (additions, deletions) = counts_of(&diff);
            let path = text(d, "/new_path");
            let old = text(d, "/old_path");
            PullFile {
                previous_path: (status == "renamed" && !old.is_empty() && old != path).then_some(old),
                path,
                status: status.into(),
                additions,
                deletions,
                hunks: hunks_of(&diff),
                no_diff: diff.is_empty() || flag("too_large") || flag("collapsed"),
            }
        })
        .collect()
}

/// A GitLab commit as the dialog lists it.
pub(crate) fn commits_of(list: &Value) -> Vec<PullCommit> {
    let mut commits: Vec<PullCommit> = list
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| PullCommit {
            sha: text(c, "/id"),
            title: some_text(c, "/title")
                .unwrap_or_else(|| text(c, "/message").lines().next().unwrap_or_default().to_owned()),
            author: text(c, "/author_name"),
            avatar: None,
            at: some_text(c, "/authored_date").or_else(|| some_text(c, "/created_at")),
            url: some_text(c, "/web_url"),
        })
        .collect();
    // GitLab lists the newest first.
    commits.reverse();
    commits
}

fn note(n: &Value, viewer: &str) -> PullComment {
    let author = text(n, "/author/username");
    PullComment {
        id: n
            .get("id")
            .map(|id| id.to_string().trim_matches('"').to_owned())
            .unwrap_or_default(),
        mine: !viewer.is_empty() && author.eq_ignore_ascii_case(viewer),
        avatar: some_text(n, "/author/avatar_url"),
        author,
        body: text(n, "/body"),
        created_at: some_text(n, "/created_at"),
        review: None,
    }
}

/// GitLab's discussions: those on a line, or not individual, are threads; a single note on the merge request is a
/// comment. GitLab's own notes ("added 2 commits") are left out. A thread whose position is on another diff than the
/// one at `head` (GitLab moves a note along while its line stays the same) is outdated: its line numbers are that
/// older diff's.
pub(crate) fn discussion_of(list: &[Value], viewer: &str, head: &str) -> PullDiscussion {
    let mut out = PullDiscussion::default();
    for d in list {
        let notes: Vec<&Value> = d
            .get("notes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|n| !n.get("system").and_then(Value::as_bool).unwrap_or(false))
            .collect();
        let Some(first) = notes.first() else { continue };
        let position = first.get("position").filter(|p| !p.is_null());
        let individual = d.get("individual_note").and_then(Value::as_bool).unwrap_or(false);
        if position.is_none() && individual {
            out.comments.push(note(first, viewer));
            continue;
        }
        let resolvable = first.get("resolvable").and_then(Value::as_bool).unwrap_or(false);
        let resolved = resolvable
            && notes
                .iter()
                .filter(|n| n.get("resolvable").and_then(Value::as_bool).unwrap_or(false))
                .all(|n| n.get("resolved").and_then(Value::as_bool).unwrap_or(false));
        out.threads.push(ReviewThread {
            id: text(d, "/id"),
            path: position.and_then(|p| some_text(p, "/new_path").or_else(|| some_text(p, "/old_path"))),
            line: position.and_then(|p| line(p, "/new_line")),
            old_line: position.and_then(|p| line(p, "/old_line")),
            resolved,
            resolvable,
            outdated: position
                .and_then(|p| some_text(p, "/head_sha"))
                .is_some_and(|sha| !head.is_empty() && sha != head),
            comments: notes.iter().map(|n| note(n, viewer)).collect(),
        });
    }
    out.comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    out
}

/// A new thread's position on a line: the diff's commits, both paths, and the line in the new text, the old one, or
/// both for an unchanged line.
pub(crate) fn position_of(place: &LinePlace) -> Value {
    let mut position = json!({
        "position_type": "text",
        "base_sha": place.base_sha,
        "start_sha": if place.start_sha.is_empty() { &place.base_sha } else { &place.start_sha },
        "head_sha": place.head_sha,
        "new_path": place.path,
        "old_path": place.old_path.as_deref().unwrap_or(&place.path),
    });
    if let Some(line) = place.line {
        position["new_line"] = json!(line);
    }
    if let Some(line) = place.old_line {
        position["old_line"] = json!(line);
    }
    position
}

// ---------------------------------------------------------------------------------------------------------------
// Calls

/// Every page of a list, up to `MAX_PAGES`.
async fn pages(client: &reqwest::Client, r: &MrRef, token: Option<&str>, tail: &str) -> Result<Vec<Value>> {
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let joiner = if tail.contains('?') { '&' } else { '?' };
        let path = r.api(&format!("{tail}{joiner}per_page=100&page={page}"));
        let list: Vec<Value> = gitlab::get(client, &r.host, token, &path).await?;
        let last = list.len() < 100;
        all.extend(list);
        if last {
            break;
        }
    }
    Ok(all)
}

async fn viewer(client: &reqwest::Client, host: &str, token: Option<&str>) -> String {
    match token {
        Some(_) => gitlab::get::<ApiUser>(client, host, token, "/user")
            .await
            .map(|u| u.username)
            .unwrap_or_default(),
        None => String::new(),
    }
}

pub(crate) async fn files(url: &str) -> Result<PullFiles> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let token = token.as_deref();
    let client = gitlab::client()?;
    let detail: ApiMr = gitlab::get(&client, &r.host, token, &r.api("")).await?;
    let refs = detail.diff_refs.clone().unwrap_or_default();
    // `…/diffs` came in GitLab 15.7; an older instance has `…/changes`.
    let list = match pages(&client, &r, token, "/diffs").await {
        Ok(list) => list,
        Err(_) => {
            let changes: Value = gitlab::get(&client, &r.host, token, &r.api("/changes")).await?;
            changes
                .get("changes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        }
    };
    let head = refs.head_sha.or(detail.sha).unwrap_or_default();
    let base = refs.base_sha.unwrap_or_default();
    Ok(PullFiles {
        start_sha: refs.start_sha.unwrap_or_else(|| base.clone()),
        base_sha: base,
        head_sha: head,
        files: files_of(&list),
    })
}

/// A file's bytes at a commit; `None` when it is not there.
pub(crate) async fn raw(url: &str, path: &str, sha: &str) -> Result<Option<Vec<u8>>> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let client = gitlab::client()?;
    let file = format!(
        "{}/repository/files/{}/raw?ref={}",
        r.project(),
        encode(path),
        path_in_url(sha)
    );
    gitlab::get_raw(&client, &r.host, token.as_deref(), &file).await
}

pub(crate) async fn commits(url: &str) -> Result<Vec<PullCommit>> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let client = gitlab::client()?;
    let list: Value = gitlab::get(&client, &r.host, token.as_deref(), &r.api("/commits?per_page=100")).await?;
    Ok(commits_of(&list))
}

pub(crate) async fn discussion(url: &str) -> Result<PullDiscussion> {
    let r = mr(url)?;
    let token = gitlab::maybe_token(&r.host).await;
    let token = token.as_deref();
    let client = gitlab::client()?;
    let list = pages(&client, &r, token, "/discussions").await?;
    let viewer = viewer(&client, &r.host, token).await;
    let head = gitlab::get::<ApiMr>(&client, &r.host, token, &r.api(""))
        .await
        .ok()
        .and_then(|mr| mr.diff_refs.and_then(|d| d.head_sha).or(mr.sha))
        .unwrap_or_default();
    Ok(discussion_of(&list, &viewer, &head))
}

async fn post(url: &str, method: &str, tail: &str, body: Value) -> Result<()> {
    let r = mr(url)?;
    let token = gitlab::token_for(&r.host).await?;
    let client = gitlab::client()?;
    gitlab_mr::write(&client, &r.host, &token, method, &r.api(tail), body).await?;
    Ok(())
}

pub(crate) async fn comment(url: &str, body: &str) -> Result<()> {
    post(url, "POST", "/notes", json!({ "body": body })).await
}

pub(crate) async fn start_thread(url: &str, place: &LinePlace, body: &str) -> Result<()> {
    post(
        url,
        "POST",
        "/discussions",
        json!({ "body": body, "position": position_of(place) }),
    )
    .await
}

fn discussion_id(id: &str) -> Result<&str> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("This is not a GitLab discussion.".into());
    }
    Ok(id)
}

pub(crate) async fn reply(url: &str, id: &str, body: &str) -> Result<()> {
    let id = discussion_id(id)?;
    post(
        url,
        "POST",
        &format!("/discussions/{id}/notes"),
        json!({ "body": body }),
    )
    .await
}

pub(crate) async fn resolve(url: &str, id: &str, resolved: bool) -> Result<()> {
    let id = discussion_id(id)?;
    post(
        url,
        "PUT",
        &format!("/discussions/{id}"),
        json!({ "resolved": resolved }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_diffs_and_commits() {
        let files = files_of(&[
            json!({ "old_path": "src/mail.ts", "new_path": "src/mail.ts", "diff": "@@ -1,2 +1,2 @@\n-a\n+b\n c\n" }),
            json!({ "old_path": "a.ts", "new_path": "b.ts", "renamed_file": true, "diff": "" }),
            json!({ "old_path": "x.png", "new_path": "x.png", "new_file": true, "diff": "" }),
        ]);
        assert_eq!((files[0].additions, files[0].deletions), (1, 1));
        assert_eq!(files[0].hunks.len(), 1);
        assert_eq!(files[1].previous_path.as_deref(), Some("a.ts"));
        assert!(files[2].no_diff && files[2].status == "added");
        let commits = commits_of(&json!([
            { "id": "b2", "title": "Second", "author_name": "Jules", "authored_date": "2026-12-12T11:00:00Z" },
            { "id": "a1", "title": "First", "author_name": "Jules" }
        ]));
        assert_eq!(commits[0].sha, "a1");
    }

    #[test]
    fn reads_discussions() {
        let list = [
            json!({ "id": "d1", "individual_note": false, "notes": [
                { "id": 1, "body": "Why here?", "author": { "username": "maya" }, "created_at": "2026-12-12T10:00:00Z",
                  "system": false, "resolvable": true, "resolved": true,
                  "position": { "new_path": "src/mail.ts", "old_path": "src/mail.ts", "new_line": 4, "old_line": null, "head_sha": "h2" } },
                { "id": 2, "body": "Moved", "author": { "username": "jules" }, "system": false, "resolvable": true, "resolved": true }
            ] }),
            json!({ "id": "d2", "individual_note": true, "notes": [
                { "id": 3, "body": "Ship it", "author": { "username": "jules" }, "created_at": "2026-12-12T12:00:00Z", "system": false }
            ] }),
            json!({ "id": "d3", "individual_note": true, "notes": [
                { "id": 4, "body": "added 1 commit", "author": { "username": "jules" }, "system": true }
            ] }),
        ];
        let d = discussion_of(&list, "maya", "h2");
        assert_eq!(d.threads.len(), 1);
        assert!(!d.threads[0].outdated);
        assert!(discussion_of(&list, "maya", "h3").threads[0].outdated);
        assert!(d.threads[0].resolved && d.threads[0].comments[0].mine);
        assert_eq!(d.threads[0].line, Some(4));
        assert_eq!(d.comments.len(), 1);
        assert_eq!(d.comments[0].id, "3");
    }

    #[test]
    fn places_a_comment_on_a_line() {
        let place = LinePlace {
            path: "src/mail.ts".into(),
            line: Some(4),
            old_line: Some(3),
            base_sha: "base".into(),
            head_sha: "head".into(),
            ..LinePlace::default()
        };
        let p = position_of(&place);
        assert_eq!(p["start_sha"], json!("base"));
        assert_eq!(p["old_path"], json!("src/mail.ts"));
        assert_eq!((p["new_line"].clone(), p["old_line"].clone()), (json!(4), json!(3)));
        assert!(discussion_id("../x").is_err());
    }
}
