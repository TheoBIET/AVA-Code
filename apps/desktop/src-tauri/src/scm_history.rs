//! Git's history for the Code tab: a file's Timeline (the commits that touched it), who changed each line (blame), the
//! commit graph of Source control, a commit's files and a file as it was in one. Read with `git log --format` and
//! `git blame --porcelain`, kept per HEAD (and per refs, for the graph) so moving around costs nothing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use tauri::State;

use crate::files::{inside, root};
use crate::scm::{Change, git, locate};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Commits read at most: the Timeline and the graph show the recent past.
const FILE_LOG_LIMIT: &str = "200";
const GRAPH_LIMIT: &str = "400";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ref {
    /// `main`, `origin/main`, `v1.2.0`.
    pub name: String,
    /// `local`, `remote` or `tag`.
    pub kind: &'static str,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub hash: String,
    pub short: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    /// Unix seconds.
    pub time: i64,
    pub subject: String,
    /// Branches and tags pointing at it (the graph).
    pub refs: Vec<Ref>,
    /// HEAD is here.
    pub head: bool,
    /// The file's path in that commit, below the explorer's root (the Timeline: it follows renames).
    pub path: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    /// Short hash.
    pub hash: String,
    pub commit: String,
    pub author: String,
    pub email: String,
    /// Unix seconds.
    pub time: i64,
    pub summary: String,
}

/// What a cache entry was read for (HEAD, and more), and what was read.
type Cache<T> = LazyLock<Mutex<HashMap<String, (String, T)>>>;

static FILE_LOGS: Cache<Vec<Commit>> = LazyLock::new(Default::default);
static BLAMES: Cache<Vec<Option<Blame>>> = LazyLock::new(Default::default);
static GRAPHS: Cache<Vec<Commit>> = LazyLock::new(Default::default);

/// The entry for `key` if it was read for `stamp`; else `read` runs and is kept. Few entries: the cache starts over
/// past 64.
fn cached<T: Clone>(cache: &Cache<T>, key: String, stamp: String, read: impl FnOnce() -> Result<T>) -> Result<T> {
    if let Some((at, value)) = cache.lock().map_err(|e| e.to_string())?.get(&key)
        && *at == stamp
    {
        return Ok(value.clone());
    }
    let value = read()?;
    let mut map = cache.lock().map_err(|e| e.to_string())?;
    if map.len() >= 64 {
        map.clear();
    }
    map.insert(key, (stamp, value.clone()));
    Ok(value)
}

fn head(root: &Path) -> String {
    git(root, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_owned()
}

/// A file's path in its repository, and the folder before it below the explorer's root (`api/` in a project of
/// several repositories, empty otherwise).
fn file_in_repo(store: &Store, project_id: &str, path: &str) -> Result<(PathBuf, String, String)> {
    let root = root(store, project_id)?;
    inside(&root, path)?;
    let (repo, rel) = locate(&root, path);
    let prefix = path[..path.len() - rel.len()].to_owned();
    Ok((repo, rel, prefix))
}

/// `refs/heads/main` and the like, as `%D` writes them with `--decorate=full`, read into refs and whether HEAD is here.
fn parse_refs(text: &str) -> (Vec<Ref>, bool) {
    let mut refs = Vec::new();
    let mut is_head = false;
    for part in text.split(", ").filter(|p| !p.is_empty()) {
        let name = match part.strip_prefix("HEAD -> ") {
            Some(rest) => {
                is_head = true;
                rest
            }
            None if part == "HEAD" => {
                is_head = true;
                continue;
            }
            None => part,
        };
        let name = name.strip_prefix("tag: ").unwrap_or(name);
        let (kind, short) = if let Some(n) = name.strip_prefix("refs/heads/") {
            ("local", n)
        } else if let Some(n) = name.strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            ("remote", n)
        } else if let Some(n) = name.strip_prefix("refs/tags/") {
            ("tag", n)
        } else {
            continue;
        };
        refs.push(Ref {
            name: short.to_owned(),
            kind,
        });
    }
    (refs, is_head)
}

/// The fields `git log` writes for each commit, split by unit separators.
const FORMAT: &str = "--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s";

/// `git log` read with `FORMAT`: commits, each with the lines after its header (the file's path, with `--name-only`).
fn parse_log(text: &str) -> Vec<(Commit, Vec<String>)> {
    text.split('\x1e')
        .filter_map(|record| {
            let mut lines = record.lines();
            let header = lines.next()?;
            let f: Vec<&str> = header.split('\x1f').collect();
            if f.len() < 7 || f[0].len() < 7 {
                return None;
            }
            let (refs, head) = parse_refs(f[5]);
            let commit = Commit {
                hash: f[0].to_owned(),
                short: f[0][..7].to_owned(),
                parents: f[1].split(' ').filter(|p| !p.is_empty()).map(str::to_owned).collect(),
                author: f[2].to_owned(),
                email: f[3].to_owned(),
                time: f[4].parse().unwrap_or(0),
                refs,
                head,
                // The subject is the last field: a unit separator in it stays.
                subject: f[6..].join("\x1f"),
                path: None,
            };
            let rest = lines.filter(|l| !l.is_empty()).map(str::to_owned).collect();
            Some((commit, rest))
        })
        .collect()
}

/// The commits that touched a file, newest first, following renames: the Timeline.
#[tauri::command]
pub async fn scm_file_log(store: State<'_, Store>, project_id: String, path: String) -> Result<Vec<Commit>> {
    let (repo, rel, prefix) = file_in_repo(&store, &project_id, &path)?;
    crate::github::blocking(move || {
        let stamp = head(&repo);
        if stamp.is_empty() {
            return Ok(Vec::new());
        }
        let key = format!("{}\0{rel}", repo.display());
        let log = cached(&FILE_LOGS, key, stamp, || {
            let text = git(
                &repo,
                &[
                    "log",
                    "--follow",
                    "--name-only",
                    "-n",
                    FILE_LOG_LIMIT,
                    FORMAT,
                    "--",
                    &rel,
                ],
            )
            .unwrap_or_default();
            Ok(parse_log(&text)
                .into_iter()
                .map(|(mut commit, files)| {
                    commit.path = files.into_iter().next();
                    commit
                })
                .collect())
        })?;
        Ok(log
            .into_iter()
            .map(|mut c| {
                c.path = Some(format!("{prefix}{}", c.path.as_deref().unwrap_or(&rel)));
                c
            })
            .collect())
    })
    .await
}

/// `git blame --porcelain` of a whole file: who last changed each line, None for lines not committed yet.
fn parse_blame(text: &str) -> Vec<Option<Blame>> {
    let mut infos: HashMap<String, Blame> = HashMap::new();
    let mut lines: Vec<(usize, String)> = Vec::new();
    let mut current: Option<(String, usize)> = None;
    for line in text.lines() {
        if line.starts_with('\t') {
            if let Some(entry) = current.take() {
                lines.push((entry.1, entry.0));
            }
            continue;
        }
        let Some((sha, _)) = &current else {
            let mut parts = line.split(' ');
            let (Some(sha), Some(_), Some(at)) = (parts.next(), parts.next(), parts.next()) else {
                continue;
            };
            let Ok(at) = at.parse::<usize>() else {
                continue;
            };
            infos.entry(sha.to_owned()).or_insert_with(|| Blame {
                hash: sha[..sha.len().min(8)].to_owned(),
                commit: sha.to_owned(),
                author: String::new(),
                email: String::new(),
                time: 0,
                summary: String::new(),
            });
            current = Some((sha.to_owned(), at));
            continue;
        };
        let Some(info) = infos.get_mut(sha) else {
            continue;
        };
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        match key {
            "author" => info.author = value.to_owned(),
            "author-mail" => info.email = value.trim_matches(['<', '>']).to_owned(),
            "author-time" => info.time = value.parse().unwrap_or(0),
            "summary" => info.summary = value.to_owned(),
            _ => {}
        }
    }
    let count = lines.iter().map(|(at, _)| *at).max().unwrap_or(0);
    let mut out = vec![None; count];
    for (at, sha) in lines {
        if at == 0 || sha.chars().all(|c| c == '0') {
            continue;
        }
        out[at - 1] = infos.get(&sha).cloned();
    }
    out
}

/// Who last changed a line (from 1) of the file as saved, and in which commit; None for a line not committed yet. The
/// whole file is blamed once per HEAD and saved version.
#[tauri::command]
pub async fn scm_blame(store: State<'_, Store>, project_id: String, path: String, line: u32) -> Result<Option<Blame>> {
    let (repo, rel, _) = file_in_repo(&store, &project_id, &path)?;
    crate::github::blocking(move || {
        let stamp = head(&repo);
        if stamp.is_empty() {
            return Ok(None);
        }
        let saved = std::fs::metadata(repo.join(&rel))
            .map(|m| format!("{:?}{}", m.modified().ok(), m.len()))
            .unwrap_or_default();
        let key = format!("{}\0{rel}", repo.display());
        let lines = cached(&BLAMES, key, format!("{stamp}{saved}"), || {
            Ok(git(&repo, &["blame", "--porcelain", "--", &rel])
                .map(|t| parse_blame(&t))
                .unwrap_or_default())
        })?;
        Ok(lines.get((line as usize).saturating_sub(1)).cloned().flatten())
    })
    .await
}

/// The commit graph of Source control: the recent commits of every branch, remote and tag, in topological order, with
/// the refs on each. Read again when HEAD or a ref moves.
#[tauri::command]
pub async fn scm_graph(store: State<'_, Store>, project_id: String) -> Result<Vec<Commit>> {
    let focus = crate::repos::focus(&store, &project_id)?;
    crate::github::blocking(move || {
        let root = focus.root;
        let refs = git(
            &root,
            &[
                "for-each-ref",
                "--format=%(objectname)%(refname)",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )
        .unwrap_or_default();
        let stamp = format!("{}{refs}", head(&root));
        cached(&GRAPHS, root.display().to_string(), stamp, || {
            let text = git(
                &root,
                &[
                    "log",
                    "--branches",
                    "--remotes",
                    "--tags",
                    "HEAD",
                    "--topo-order",
                    "--decorate=full",
                    "-n",
                    GRAPH_LIMIT,
                    FORMAT,
                ],
            )
            .unwrap_or_default();
            Ok(parse_log(&text).into_iter().map(|(c, _)| c).collect())
        })
    })
    .await
}

/// `git diff --name-status -z` read into changes: letter, path, and a rename's old path.
fn parse_name_status(text: &str, prefix: &str) -> Vec<Change> {
    let mut out = Vec::new();
    let mut fields = text.split('\0').filter(|f| !f.is_empty());
    while let Some(status) = fields.next() {
        let code = status.as_bytes().first().copied().unwrap_or(b'M');
        let renamed = code == b'R' || code == b'C';
        let from = if renamed { fields.next() } else { None };
        let Some(path) = fields.next() else {
            break;
        };
        let letter = match code {
            b'A' => "A",
            b'D' => "D",
            b'R' | b'C' => "R",
            _ => "M",
        };
        out.push(Change {
            path: format!("{prefix}{path}"),
            letter: letter.into(),
            from: from.map(|f| format!("{prefix}{f}")),
        });
    }
    out
}

/// The files a commit changed, against its first parent (everything, for the first commit).
#[tauri::command]
pub async fn scm_commit_files(store: State<'_, Store>, project_id: String, hash: String) -> Result<Vec<Change>> {
    if !is_rev(&hash) {
        return Err("That is not a commit.".into());
    }
    let focus = crate::repos::focus(&store, &project_id)?;
    crate::github::blocking(move || {
        let parent = format!("{hash}^1");
        let text = if git(&focus.root, &["rev-parse", "--verify", "-q", &parent]).is_ok() {
            git(&focus.root, &["diff", "--name-status", "-z", "-M", &parent, &hash])?
        } else {
            git(
                &focus.root,
                &[
                    "diff-tree",
                    "--root",
                    "--no-commit-id",
                    "-r",
                    "--name-status",
                    "-z",
                    "-M",
                    &hash,
                ],
            )?
        };
        Ok(parse_name_status(&text, &focus.prefix))
    })
    .await
}

/// A revision as the UI sends one: a hash, maybe with `^` or `~n` after it. Never an option.
fn is_rev(rev: &str) -> bool {
    !rev.is_empty()
        && rev.as_bytes()[0].is_ascii_hexdigit()
        && rev.chars().all(|c| c.is_ascii_hexdigit() || c == '^' || c == '~')
}

/// A file's text in a commit (`rev`: a hash, `hash^` for its parent); empty when the file is not there.
#[tauri::command]
pub async fn scm_show_at(store: State<'_, Store>, project_id: String, path: String, rev: String) -> Result<String> {
    if !is_rev(&rev) {
        return Err("That is not a commit.".into());
    }
    let (repo, rel, _) = file_in_repo(&store, &project_id, &path)?;
    crate::github::blocking(move || Ok(git(&repo, &["show", &format!("{rev}:{rel}")]).unwrap_or_default())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_log_with_refs_and_paths() {
        let text = "\x1e8d3a1b2c4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b\x1fa1 b2\x1fAda\x1fada@halden.dev\x1f1765000000\x1fHEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.2\x1f🔀 merge fix\n\nsrc/pay.ts\n\x1e1111111111111111111111111111111111111111\x1f\x1fBo\x1fbo@halden.dev\x1f1764000000\x1f\x1f🎉 first\n\nsrc/old.ts\n";
        let log = parse_log(text);
        assert_eq!(log.len(), 2);
        let (first, files) = &log[0];
        assert_eq!((first.short.as_str(), first.head), ("8d3a1b2", true));
        assert_eq!(first.parents, ["a1", "b2"]);
        assert_eq!(
            first.refs,
            [
                Ref {
                    name: "main".into(),
                    kind: "local"
                },
                Ref {
                    name: "origin/main".into(),
                    kind: "remote"
                },
                Ref {
                    name: "v1.2".into(),
                    kind: "tag"
                }
            ]
        );
        assert_eq!(files, &["src/pay.ts"]);
        assert_eq!((log[1].0.parents.len(), log[1].0.subject.as_str()), (0, "🎉 first"));
        assert_eq!(log[1].1, ["src/old.ts"]);
    }

    #[test]
    fn reads_a_whole_file_blame() {
        let text = "8d3a1b2c4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b 1 1 2\nauthor Ada\nauthor-mail <ada@halden.dev>\nauthor-time 1765000000\nsummary ✨ add pay\nfilename pay.ts\n\tline one\n8d3a1b2c4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b 2 2\n\tline two\n0000000000000000000000000000000000000000 3 3 1\nauthor Not Committed Yet\nauthor-mail <not.committed.yet>\nauthor-time 1765100000\nsummary Version of pay.ts from pay.ts\nfilename pay.ts\n\tnew line\n";
        let lines = parse_blame(text);
        assert_eq!(lines.len(), 3);
        let first = lines[0].as_ref().unwrap();
        assert_eq!(
            (
                first.hash.as_str(),
                first.author.as_str(),
                first.email.as_str(),
                first.time
            ),
            ("8d3a1b2c", "Ada", "ada@halden.dev", 1_765_000_000)
        );
        assert_eq!(lines[1].as_ref().unwrap().summary, "✨ add pay");
        assert!(lines[2].is_none());
    }

    #[test]
    fn reads_a_commits_files_and_checks_revisions() {
        let changes = parse_name_status("M\0src/a.ts\0R087\0old.ts\0new.ts\0A\0b.md\0", "api/");
        let flat: Vec<_> = changes
            .iter()
            .map(|c| (c.letter.as_str(), c.path.as_str(), c.from.as_deref()))
            .collect();
        assert_eq!(
            flat,
            [
                ("M", "api/src/a.ts", None),
                ("R", "api/new.ts", Some("api/old.ts")),
                ("A", "api/b.md", None)
            ]
        );
        assert!(is_rev("8d3a1b2^") && is_rev("8d3a1b2~1") && is_rev("8d3a1b2"));
        assert!(!is_rev("--output=x") && !is_rev("") && !is_rev("HEAD:secret") && !is_rev("^abc"));
    }

    #[test]
    fn follows_a_file_in_a_real_repository() {
        let dir = std::env::temp_dir().join(format!("ava-history-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for args in [
            &["init", "-q"][..],
            &["config", "user.email", "ada@halden.dev"],
            &["config", "user.name", "Ada"],
        ] {
            git(&dir, args).unwrap();
        }
        std::fs::write(dir.join("old.ts"), "a\n").unwrap();
        git(&dir, &["add", "."]).unwrap();
        git(&dir, &["commit", "-q", "-m", "first"]).unwrap();
        git(&dir, &["mv", "old.ts", "new.ts"]).unwrap();
        git(&dir, &["commit", "-q", "-m", "moved"]).unwrap();
        let text = git(&dir, &["log", "--follow", "--name-only", FORMAT, "--", "new.ts"]).unwrap();
        let log = parse_log(&text);
        let files: Vec<_> = log.iter().map(|(c, f)| (c.subject.as_str(), f[0].as_str())).collect();
        assert_eq!(files, [("moved", "new.ts"), ("first", "old.ts")]);
        let blame = parse_blame(&git(&dir, &["blame", "--porcelain", "--", "new.ts"]).unwrap());
        assert_eq!(blame[0].as_ref().unwrap().summary, "first");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
