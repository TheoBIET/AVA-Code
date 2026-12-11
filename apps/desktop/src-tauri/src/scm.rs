//! The Source control tab, as VS Code's: staged and unstaged changes, staging, discarding, the file at HEAD or in the
//! index for a diff, branches, and fetch / pull / push against the upstream.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use tauri::State;

use crate::agents;
use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Scm {
    /// None on a detached HEAD.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// False before the first commit.
    pub has_commits: bool,
    pub staged: Vec<Change>,
    pub changes: Vec<Change>,
    pub conflicts: Vec<Change>,
    /// The repository's name, in a project of several (the status bar shows it before the branch).
    pub repo: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    /// `M`odified, `A`dded, `D`eleted, `R`enamed, `U`ntracked, `C`onflict.
    pub letter: String,
    /// A rename's old path.
    pub from: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    pub current: bool,
    /// A branch of a remote (`origin/x`), not checked out here.
    pub remote: bool,
}

/// Runs git in the folder; its output, or the error it wrote. Never asks for a password: it would wait forever.
pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let program = agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let output = Command::new(program)
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("git did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&output.stderr);
        let out = String::from_utf8_lossy(&output.stdout);
        let text = if err.trim().is_empty() { out } else { err };
        Err(text.trim().to_owned())
    }
}

fn letter(code: u8) -> &'static str {
    match code {
        b'A' => "A",
        b'D' => "D",
        b'R' | b'C' => "R",
        _ => "M",
    }
}

/// `git status --porcelain=v1 -z -b` read into staged, unstaged and conflicted changes.
fn parse(text: &str) -> Scm {
    let mut scm = Scm {
        has_commits: true,
        ..Scm::default()
    };
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    while let Some(field) = fields.next() {
        if let Some(line) = field.strip_prefix("## ") {
            if let Some(name) = line.strip_prefix("No commits yet on ") {
                scm.has_commits = false;
                scm.branch = Some(name.to_owned());
                continue;
            }
            let (head, counts) = match line.find(" [") {
                Some(at) => (&line[..at], &line[at + 2..line.len().saturating_sub(1)]),
                None => (line, ""),
            };
            let mut parts = head.splitn(2, "...");
            let name = parts.next().unwrap_or_default();
            scm.branch = (!name.starts_with("HEAD")).then(|| name.to_owned());
            scm.upstream = parts.next().map(str::to_owned);
            for count in counts.split(", ") {
                if let Some(n) = count.strip_prefix("ahead ") {
                    scm.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = count.strip_prefix("behind ") {
                    scm.behind = n.parse().unwrap_or(0);
                }
            }
            continue;
        }
        if field.len() < 4 {
            continue;
        }
        let (code, path) = field.split_at(3);
        let (x, y) = (code.as_bytes()[0], code.as_bytes()[1]);
        let from = (x == b'R' || x == b'C').then(|| fields.next().unwrap_or_default().to_owned());
        let path = path.to_owned();
        match (x, y) {
            (b'!', b'!') => {}
            (b'?', b'?') => scm.changes.push(Change {
                path,
                letter: "U".into(),
                from: None,
            }),
            (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => {
                scm.conflicts.push(Change {
                    path,
                    letter: "C".into(),
                    from: None,
                });
            }
            _ => {
                if x != b' ' {
                    scm.staged.push(Change {
                        path: path.clone(),
                        letter: letter(x).into(),
                        from,
                    });
                }
                if y != b' ' {
                    scm.changes.push(Change {
                        path,
                        letter: letter(y).into(),
                        from: None,
                    });
                }
            }
        }
    }
    scm
}

#[tauri::command]
pub async fn scm_status(store: State<'_, Store>, project_id: String) -> Result<Option<Scm>> {
    let focus = crate::repos::focus(&store, &project_id)?;
    crate::github::blocking(move || {
        Ok(git(
            &focus.root,
            &["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"],
        )
        .ok()
        .map(|t| {
            let mut scm = parse(&t);
            prefix(&mut scm, &focus.prefix);
            scm.repo = focus.name;
            scm
        }))
    })
    .await
}

/// Paths below the explorer's root: a repository in a subfolder (a project of several) gets its folder before them.
fn prefix(scm: &mut Scm, prefix: &str) {
    if prefix.is_empty() {
        return;
    }
    for change in scm.staged.iter_mut().chain(&mut scm.changes).chain(&mut scm.conflicts) {
        change.path.insert_str(0, prefix);
        if let Some(from) = change.from.as_mut() {
            from.insert_str(0, prefix);
        }
    }
}

/// The repository a path below the explorer's root is in, and the path in it: the root itself when it is one, else
/// the first folder on the way that is one (a clone in a project's parent folder).
fn locate(root: &Path, path: &str) -> (PathBuf, String) {
    if crate::repos::is_repo(root) {
        return (root.to_path_buf(), path.to_owned());
    }
    let parts: Vec<&str> = path.split('/').collect();
    for i in 1..parts.len() {
        let dir = root.join(parts[..i].join("/"));
        if crate::repos::is_repo(&dir) {
            return (dir, parts[i..].join("/"));
        }
    }
    (root.to_path_buf(), path.to_owned())
}

/// Checks every path stays in the folder; the paths as git takes them, by repository.
fn paths(root: &Path, paths: &[String]) -> Result<Vec<(PathBuf, Vec<String>)>> {
    let mut out: Vec<(PathBuf, Vec<String>)> = Vec::new();
    for path in paths {
        inside(root, path)?;
        let (repo, rel) = locate(root, path);
        match out.iter_mut().find(|(r, _)| *r == repo) {
            Some((_, list)) => list.push(rel),
            None => out.push((repo, vec![rel])),
        }
    }
    Ok(out)
}

fn with_paths<'a>(args: &[&'a str], paths: &'a [String]) -> Vec<&'a str> {
    let mut all = args.to_vec();
    all.push("--");
    all.extend(paths.iter().map(String::as_str));
    all
}

#[tauri::command]
pub async fn scm_stage(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = root(&store, &project_id)?;
    let groups = self::paths(&root, &paths)?;
    crate::github::blocking(move || {
        for (root, paths) in groups {
            git(&root, &with_paths(&["add", "-A"], &paths))?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn scm_unstage(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = root(&store, &project_id)?;
    let groups = self::paths(&root, &paths)?;
    crate::github::blocking(move || {
        for (root, paths) in groups {
            if git(&root, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
                git(&root, &with_paths(&["reset", "-q", "HEAD"], &paths))?;
            } else {
                git(&root, &with_paths(&["rm", "--cached", "-r", "-q"], &paths))?;
            }
        }
        Ok(())
    })
    .await
}

/// Throws away the unstaged changes of the paths: a tracked file goes back to its staged text, a new one to the Trash.
#[tauri::command]
pub async fn scm_discard(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = root(&store, &project_id)?;
    let groups = self::paths(&root, &paths)?;
    crate::github::blocking(move || {
        for (root, paths) in groups {
            discard(&root, &paths)?;
        }
        Ok(())
    })
    .await
}

fn discard(root: &Path, paths: &[String]) -> Result<()> {
    let untracked = git(
        root,
        &with_paths(&["ls-files", "--others", "--exclude-standard", "-z"], paths),
    )?;
    let untracked: Vec<&str> = untracked.split('\0').filter(|p| !p.is_empty()).collect();
    let tracked: Vec<String> = paths
        .iter()
        .filter(|p| !untracked.contains(&p.as_str()))
        .cloned()
        .collect();
    if !tracked.is_empty() {
        git(root, &with_paths(&["checkout", "-q"], &tracked))?;
    }
    if !untracked.is_empty() {
        let output = crate::file_ops::trash()
            .args(untracked.iter().map(|p| root.join(p)))
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
        }
    }
    Ok(())
}

/// The file's text at HEAD, or in the index with `index`, for a diff; empty when it is not there (a new file).
#[tauri::command]
pub async fn scm_show(store: State<'_, Store>, project_id: String, path: String, index: bool) -> Result<String> {
    let root = root(&store, &project_id)?;
    inside(&root, &path)?;
    let (root, path) = locate(&root, &path);
    crate::github::blocking(move || {
        let spec = if index {
            format!(":{path}")
        } else {
            format!("HEAD:{path}")
        };
        Ok(git(&root, &["show", &spec]).unwrap_or_default())
    })
    .await
}

/// The text the gutter compares a file with: its staged text; None for a file git does not track.
#[tauri::command]
pub async fn scm_base(store: State<'_, Store>, project_id: String, path: String) -> Result<Option<String>> {
    let root = root(&store, &project_id)?;
    inside(&root, &path)?;
    let (root, path) = locate(&root, &path);
    crate::github::blocking(move || Ok(git(&root, &["show", &format!(":{path}")]).ok())).await
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    pub hash: String,
    pub author: String,
    /// Unix seconds.
    pub time: i64,
    pub summary: String,
}

/// Who last changed a line (from 1) of the file as saved, and in which commit; None for a line not committed yet.
#[tauri::command]
pub async fn scm_blame(store: State<'_, Store>, project_id: String, path: String, line: u32) -> Result<Option<Blame>> {
    let root = root(&store, &project_id)?;
    inside(&root, &path)?;
    let (root, path) = locate(&root, &path);
    crate::github::blocking(move || {
        let range = format!("{line},{line}");
        Ok(git(&root, &["blame", "--porcelain", "-L", &range, "--", &path])
            .ok()
            .and_then(|t| parse_blame(&t)))
    })
    .await
}

fn parse_blame(text: &str) -> Option<Blame> {
    let mut lines = text.lines();
    let hash = lines.next()?.split(' ').next()?.to_owned();
    if hash.chars().all(|c| c == '0') {
        return None;
    }
    let mut blame = Blame {
        hash: hash[..hash.len().min(8)].to_owned(),
        author: String::new(),
        time: 0,
        summary: String::new(),
    };
    for line in lines {
        if let Some(author) = line.strip_prefix("author ") {
            blame.author = author.to_owned();
        } else if let Some(time) = line.strip_prefix("author-time ") {
            blame.time = time.parse().unwrap_or(0);
        } else if let Some(summary) = line.strip_prefix("summary ") {
            blame.summary = summary.to_owned();
        }
    }
    Some(blame)
}

/// Commits what is staged (`all`: stages everything first); `amend` rewrites the last commit. The new short hash.
#[tauri::command]
pub async fn scm_commit(
    store: State<'_, Store>,
    project_id: String,
    message: String,
    amend: bool,
    all: bool,
) -> Result<String> {
    let root = crate::repos::focus(&store, &project_id)?.root;
    if message.trim().is_empty() && !amend {
        return Err("The commit needs a message.".into());
    }
    crate::github::blocking(move || {
        if all {
            git(&root, &["add", "-A"])?;
        }
        let mut args = vec!["commit", "-q"];
        if amend {
            args.push("--amend");
        }
        let message = message.trim().to_owned();
        if message.is_empty() {
            args.push("--no-edit");
        } else {
            args.extend(["-m", &message]);
        }
        git(&root, &args)?;
        Ok(git(&root, &["rev-parse", "--short", "HEAD"])?.trim().to_owned())
    })
    .await
}

/// Fetch, pull, push or sync (pull then push) with the upstream; a branch without one is pushed to it.
#[tauri::command]
pub async fn scm_sync(store: State<'_, Store>, project_id: String, action: String) -> Result<()> {
    let root = crate::repos::focus(&store, &project_id)?.root;
    crate::github::blocking(move || {
        let upstream = git(&root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).is_ok();
        let push = |root: &Path| {
            if upstream {
                git(root, &["push", "-q"]).map(drop)
            } else {
                let remote = git(root, &["remote"])?.lines().next().map(str::to_owned);
                let remote = remote.ok_or("This repository has no remote to push to.")?;
                git(root, &["push", "-q", "-u", &remote, "HEAD"]).map(drop)
            }
        };
        match action.as_str() {
            "fetch" => git(&root, &["fetch", "-q", "--prune"]).map(drop),
            "pull" => git(&root, &["pull", "-q", "--no-edit"]).map(drop),
            "push" => push(&root),
            "sync" => {
                if upstream {
                    git(&root, &["pull", "-q", "--no-edit"])?;
                }
                push(&root)
            }
            _ => Err(format!("Unknown action {action}.")),
        }
    })
    .await
}

#[tauri::command]
pub async fn scm_branches(store: State<'_, Store>, project_id: String) -> Result<Vec<Branch>> {
    let root = crate::repos::focus(&store, &project_id)?.root;
    crate::github::blocking(move || {
        let text = git(
            &root,
            &[
                "for-each-ref",
                "--sort=-committerdate",
                "--format=%(HEAD)%00%(refname)",
                "refs/heads",
                "refs/remotes",
            ],
        )?;
        Ok(text
            .lines()
            .filter_map(|line| {
                let (head, name) = line.split_once('\0')?;
                if let Some(local) = name.strip_prefix("refs/heads/") {
                    return Some(Branch {
                        name: local.to_owned(),
                        current: head == "*",
                        remote: false,
                    });
                }
                let remote = name.strip_prefix("refs/remotes/")?;
                (!remote.ends_with("/HEAD")).then(|| Branch {
                    name: remote.to_owned(),
                    current: false,
                    remote: true,
                })
            })
            .collect())
    })
    .await
}

/// Switches to a branch: a new one from HEAD with `create`, a remote's as a local branch that tracks it.
#[tauri::command]
pub async fn scm_checkout(store: State<'_, Store>, project_id: String, name: String, create: bool) -> Result<()> {
    let root = crate::repos::focus(&store, &project_id)?.root;
    if name.trim().is_empty() || name.starts_with('-') {
        return Err("That is not a branch name.".into());
    }
    crate::github::blocking(move || {
        if create {
            git(&root, &["switch", "-q", "-c", name.trim()]).map(drop)
        } else if let Some((_, local)) = name.split_once('/').filter(|_| !local_exists(&root, &name)) {
            git(&root, &["switch", "-q", "--track", &name])
                .or_else(|_| git(&root, &["switch", "-q", local]))
                .map(drop)
        } else {
            git(&root, &["switch", "-q", &name]).map(drop)
        }
    })
    .await
}

fn local_exists(root: &Path, name: &str) -> bool {
    git(root, &["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")]).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_staged_unstaged_and_conflicts() {
        let text = "## main...origin/main [ahead 2, behind 1]\0M  staged.rs\0 M edited.ts\0MM both.ts\0?? new.md\0R  to.rs\0from.rs\0UU clash.txt\0!! target/\0";
        let scm = parse(text);
        assert_eq!(scm.branch.as_deref(), Some("main"));
        assert_eq!(scm.upstream.as_deref(), Some("origin/main"));
        assert_eq!((scm.ahead, scm.behind), (2, 1));
        let staged: Vec<_> = scm
            .staged
            .iter()
            .map(|c| (c.path.as_str(), c.letter.as_str()))
            .collect();
        assert_eq!(staged, [("staged.rs", "M"), ("both.ts", "M"), ("to.rs", "R")]);
        assert_eq!(scm.staged[2].from.as_deref(), Some("from.rs"));
        let changes: Vec<_> = scm
            .changes
            .iter()
            .map(|c| (c.path.as_str(), c.letter.as_str()))
            .collect();
        assert_eq!(changes, [("edited.ts", "M"), ("both.ts", "M"), ("new.md", "U")]);
        assert_eq!(scm.conflicts[0].path, "clash.txt");
    }

    #[test]
    fn reads_a_blame() {
        let text = "8d3a1b2c4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b 12 12 1\nauthor Ada\nauthor-mail <a@b>\nauthor-time 1765000000\nsummary ✨ add pay\nfilename pay.ts\n\tcode\n";
        let blame = parse_blame(text).unwrap();
        assert_eq!(
            (blame.hash.as_str(), blame.author.as_str(), blame.time),
            ("8d3a1b2c", "Ada", 1_765_000_000)
        );
        assert_eq!(blame.summary, "✨ add pay");
        assert!(parse_blame("0000000000000000000000000000000000000000 3 3 1\nauthor Not Committed Yet\n").is_none());
    }

    #[test]
    fn reads_a_new_repository_and_a_detached_head() {
        let scm = parse("## No commits yet on main\0?? a.txt\0");
        assert_eq!((scm.branch.as_deref(), scm.has_commits), (Some("main"), false));
        let scm = parse("## HEAD (no branch)\0");
        assert_eq!((scm.branch, scm.upstream), (None, None));
    }

    #[test]
    fn paths_find_their_repository_below_a_parent_folder() {
        let dir = std::env::temp_dir().join(format!("ava-scm-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("api/.git")).unwrap();
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        assert_eq!(
            locate(&dir, "api/src/main.rs"),
            (dir.join("api"), "src/main.rs".to_owned())
        );
        assert_eq!(locate(&dir, "notes/todo.md"), (dir.clone(), "notes/todo.md".to_owned()));
        assert_eq!(
            locate(&dir.join("api"), "src/main.rs"),
            (dir.join("api"), "src/main.rs".to_owned())
        );
        let groups = paths(&dir, &["api/a.rs".into(), "api/b.rs".into()]).unwrap();
        assert_eq!(groups, [(dir.join("api"), vec!["a.rs".to_owned(), "b.rs".to_owned()])]);
        std::fs::remove_dir_all(dir).unwrap();

        let mut scm = parse("## main\0 M src/x.rs\0R  to.rs\0from.rs\0");
        prefix(&mut scm, "api/");
        assert_eq!(scm.changes[0].path, "api/src/x.rs");
        assert_eq!(scm.staged[0].from.as_deref(), Some("api/from.rs"));
    }
}
