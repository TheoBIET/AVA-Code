//! Sessions, like Orca's workspaces: a git worktree on a branch of its own, in `~/ava/sessions/<folder>/<name>`, where
//! an agent works beside the others without touching the project's folder. Git knows the worktrees; AVA keeps only what
//! git cannot tell (the session's name, base, task and agent), and lists the worktrees made elsewhere too.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::agents::{self, AgentKind};
use crate::projects::{find, now, slug};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What AVA remembers of a session it started.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub name: String,
    pub path: String,
    pub branch: String,
    /// The branch it started from: ahead and behind count against it.
    pub base: String,
    pub created_at: u64,
    #[serde(default)]
    pub task_id: Option<String>,
    /// The agent started in it.
    #[serde(default)]
    pub agent: Option<AgentKind>,
    /// The team member working in it (`bots::Member::id`).
    #[serde(default)]
    pub member_id: Option<String>,
}

/// Where a session's branch stands, from local git only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeState {
    /// Its commits are in the default branch, or its upstream is gone after a push: safe to delete.
    Merged,
    /// Not merged, and no commit for a fortnight.
    Stale,
    Active,
}

/// Days without a commit after which an unmerged session is stale.
const STALE_DAYS: u64 = 14;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    /// `None` for a worktree made outside AVA.
    pub id: Option<String>,
    pub name: String,
    pub path: String,
    /// `None` on a detached head.
    pub branch: Option<String>,
    pub base: Option<String>,
    pub created_at: Option<u64>,
    pub task_id: Option<String>,
    pub agent: Option<AgentKind>,
    pub member_id: Option<String>,
    /// Uncommitted changes.
    pub changes: usize,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: Option<Commit>,
    pub state: MergeState,
    /// Its folder is gone: git still lists it until it is pruned.
    pub missing: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub subject: String,
    /// Milliseconds since the Unix epoch.
    pub time: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSessions {
    /// `false` when the folder is not a git repository.
    pub repository: bool,
    /// `false` before the first commit: a session branches off one.
    pub has_commits: bool,
    /// The project folder's branch, the default base.
    pub branch: Option<String>,
    /// The branch merged sessions went into: origin's HEAD, main or master.
    pub default_branch: Option<String>,
    /// Local branches, to start from.
    pub branches: Vec<String>,
    /// Where new sessions go.
    pub root: String,
    pub sessions: Vec<SessionView>,
}

#[tauri::command]
pub async fn project_sessions(store: State<'_, Store>, project_id: String) -> Result<ProjectSessions> {
    let root = folder(&store, &project_id)?;
    let stored = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.sessions.clone())
    });
    let stored = stored.ok_or_else(crate::projects::not_found)?;
    let sessions_root = sessions_root(&root);
    let (overview, kept) = crate::github::blocking(move || Ok(read(&root, &sessions_root, stored))).await?;
    // Sessions removed outside AVA are forgotten.
    if let Some(kept) = kept {
        store.write(|d| {
            let project = find(d, &project_id)?;
            project.sessions.retain(|s| kept.contains(&s.id));
            Ok(())
        })?;
    }
    Ok(overview)
}

/// A new branch, `base` by default the folder's, in its own worktree; the agent, if one is given, starts in it in
/// Terminal, with the task as its first prompt.
#[tauri::command]
pub async fn create_session(
    store: State<'_, Store>,
    project_id: String,
    name: String,
    base: Option<String>,
    task_id: Option<String>,
    agent: Option<AgentKind>,
    member_id: Option<String>,
) -> Result<String> {
    let root = folder(&store, &project_id)?;
    let member_id = member_id.filter(|m| !m.is_empty());
    if let Some(member) = &member_id {
        let known = store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .is_some_and(|p| p.team.members.iter().any(|m| &m.id == member && m.enabled))
        });
        if !known {
            return Err("This member is not in the team, or is disabled.".into());
        }
    }
    let task = match &task_id {
        Some(id) => store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.tasks.iter().find(|t| &t.id == id))
                .map(|t| (t.title.clone(), t.description.clone()))
        }),
        None => None,
    };
    let name = match name.trim() {
        "" => task
            .as_ref()
            .map_or_else(|| "session".to_owned(), |(title, _)| title.clone()),
        n => n.to_owned(),
    };
    let sessions_root = sessions_root(&root);
    let (session, path) = crate::github::blocking(move || {
        if git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
            return Err("Make a first commit in this folder: a session branches off a commit.".to_owned());
        }
        let base = match base.filter(|b| !b.trim().is_empty()) {
            Some(b) => b,
            None => current_branch(&root).unwrap_or_else(|| "HEAD".to_owned()),
        };
        let stem = match slug(&name) {
            s if s.is_empty() => "session".to_owned(),
            s => s,
        };
        let (branch, path) = (1..1000)
            .map(|i| if i == 1 { stem.clone() } else { format!("{stem}-{i}") })
            .map(|b| (sessions_root.join(&b), b))
            .find(|(path, b)| !path.exists() && !branch_exists(&root, b))
            .map(|(path, b)| (b, path))
            .ok_or("No free branch name for this session.")?;
        std::fs::create_dir_all(&sessions_root)
            .map_err(|e| format!("Could not create {}: {e}", sessions_root.display()))?;
        let target = path.to_string_lossy().into_owned();
        git(&root, &["worktree", "add", "--no-track", "-b", &branch, &target, &base])?;
        // An untracked `.mcp.json` (the integrations' servers) is not in the new branch: its agents get it too.
        crate::integrations::servers::copy_untracked(&root, &path);
        let session = Session {
            id: Uuid::new_v4().to_string(),
            name,
            path: target,
            branch,
            base,
            created_at: now(),
            task_id,
            agent,
            member_id,
        };
        Ok((session, path))
    })
    .await?;
    let id = session.id.clone();
    store.write(|d| {
        find(d, &project_id)?.sessions.push(session);
        Ok(())
    })?;
    if let Some(kind) = agent {
        let prompt = task.map(|(title, description)| prompt(&title, &description));
        let args: Vec<&str> = prompt.iter().map(String::as_str).collect();
        agents::open_with_active(&store, kind, &path, &args)?;
    }
    Ok(id)
}

/// Takes worktrees made outside AVA (by hand, by another tool) into AVA's sessions, so AVA can orchestrate them:
/// they get a name, and count ahead and behind against the folder's branch.
#[tauri::command]
pub async fn import_sessions(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = folder(&store, &project_id)?;
    let found = crate::github::blocking(move || {
        let trees = worktrees(&root)?;
        let base = current_branch(&root).unwrap_or_else(|| "HEAD".to_owned());
        Ok(trees
            .into_iter()
            .skip(1)
            .filter(|t| paths.contains(&t.path))
            .map(|t| {
                let name = t.branch.clone().unwrap_or_else(|| {
                    Path::new(&t.path)
                        .file_name()
                        .map_or_else(|| "session".to_owned(), |n| n.to_string_lossy().into_owned())
                });
                Session {
                    id: Uuid::new_v4().to_string(),
                    name,
                    path: t.path,
                    branch: t.branch.unwrap_or_default(),
                    base: base.clone(),
                    created_at: now(),
                    task_id: None,
                    agent: None,
                    member_id: None,
                }
            })
            .collect::<Vec<_>>())
    })
    .await?;
    if found.is_empty() {
        return Err("These worktrees are gone.".into());
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        let known: Vec<String> = project.sessions.iter().map(|s| s.path.clone()).collect();
        project
            .sessions
            .extend(found.into_iter().filter(|s| !known.contains(&s.path)));
        Ok(())
    })
}

/// Gives a session another name; its folder and branch keep theirs.
#[tauri::command]
pub fn rename_session(store: State<'_, Store>, project_id: String, path: String, name: String) -> Result<()> {
    let name = name.trim().to_owned();
    if name.is_empty() {
        return Err("A session needs a name.".into());
    }
    store.write(|d| {
        let session = find(d, &project_id)?
            .sessions
            .iter_mut()
            .find(|s| s.path == path)
            .ok_or("This session is not in AVA anymore.")?;
        session.name = name;
        Ok(())
    })
}

/// Starts the agent in the session, in Terminal.
#[tauri::command]
pub async fn session_agent(store: State<'_, Store>, project_id: String, path: String, kind: AgentKind) -> Result<()> {
    let dir = worktree(&store, &project_id, &path).await?;
    agents::open_with_active(&store, kind, &dir, &[])?;
    store.write(|d| {
        if let Some(s) = find(d, &project_id)?.sessions.iter_mut().find(|s| s.path == path) {
            s.agent = Some(kind);
        }
        Ok(())
    })
}

/// Opens the session's folder in the editor (`editor`) or Terminal (`terminal`).
#[tauri::command]
pub async fn open_session(store: State<'_, Store>, project_id: String, path: String, app: String) -> Result<()> {
    let dir = worktree(&store, &project_id, &path).await?;
    match app.as_str() {
        "terminal" => crate::files::spawn(Command::new("/usr/bin/open").args(["-a", "Terminal"]).arg(&dir)),
        _ => crate::files::open_path(&dir),
    }
}

/// Removes the worktree, with its uncommitted changes, and the branch when `delete_branch`.
#[tauri::command]
pub async fn remove_session(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    delete_branch: bool,
) -> Result<()> {
    let root = folder(&store, &project_id)?;
    let target = path.clone();
    crate::github::blocking(move || {
        let tree = worktrees(&root)?
            .into_iter()
            .skip(1)
            .find(|w| w.path == target)
            .ok_or("This session is not a worktree of the project anymore.")?;
        if tree.prunable || !Path::new(&tree.path).exists() {
            git(&root, &["worktree", "prune"])?;
        } else {
            git(&root, &["worktree", "remove", "--force", &tree.path])?;
        }
        if let (true, Some(branch)) = (delete_branch, &tree.branch) {
            git(&root, &["branch", "-D", branch])?;
        }
        Ok(())
    })
    .await?;
    store.write(|d| {
        find(d, &project_id)?.sessions.retain(|s| s.path != path);
        Ok(())
    })
}

/// Chooses the worktree the explorer, the Code tab and the terminals work in; `None` is the project's folder. Only a
/// worktree git lists for the project is accepted.
#[tauri::command]
pub async fn set_workspace(
    store: State<'_, Store>,
    project_id: String,
    path: Option<String>,
) -> Result<crate::store::Project> {
    let root = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.path.clone())
        })
        .ok_or("Choose the project's folder first.")?;
    let path = match path {
        Some(path) if path != root => {
            let known = tauri::async_runtime::spawn_blocking({
                let root = root.clone();
                move || worktrees(Path::new(&root))
            })
            .await
            .map_err(|e| e.to_string())??;
            if !known.iter().any(|w| w.path == path && !w.prunable) {
                return Err("This folder is not one of the project's sessions.".into());
            }
            Some(path)
        }
        _ => None,
    };
    store.write(|d| {
        let project = d
            .projects
            .iter_mut()
            .find(|p| p.id == project_id)
            .ok_or_else(crate::projects::not_found)?;
        project.workspace = path;
        Ok(project.clone())
    })
}

fn read(root: &Path, sessions_root: &Path, stored: Vec<Session>) -> (ProjectSessions, Option<Vec<String>>) {
    let root_text = sessions_root.to_string_lossy().into_owned();
    let Ok(trees) = worktrees(root) else {
        let overview = ProjectSessions {
            repository: false,
            has_commits: false,
            branch: None,
            default_branch: None,
            branches: Vec::new(),
            root: root_text,
            sessions: Vec::new(),
        };
        return (overview, None);
    };
    let branch = current_branch(root);
    let main = branch.clone().unwrap_or_else(|| "HEAD".to_owned());
    let default = default_branch(root);
    let gone = gone_branches(root);
    let sessions: Vec<SessionView> = trees
        .iter()
        .skip(1)
        .map(|tree| {
            let own = stored.iter().find(|s| s.path == tree.path);
            let dir = Path::new(&tree.path);
            let missing = tree.prunable || !dir.is_dir();
            let base = own.map(|s| s.base.clone()).or_else(|| branch.clone());
            let (behind, ahead) = match (&tree.branch, missing) {
                (Some(b), false) => counts(root, base.as_deref().unwrap_or(&main), b),
                _ => (0, 0),
            };
            let last = if missing { None } else { last_commit(dir) };
            let state = match (&tree.branch, missing) {
                (Some(b), false) => merge_state(root, b, default.as_deref(), &gone, last.as_ref()),
                _ => MergeState::Active,
            };
            SessionView {
                id: own.map(|s| s.id.clone()),
                name: own.map_or_else(
                    || tree.branch.clone().unwrap_or_else(|| name_of(dir)),
                    |s| s.name.clone(),
                ),
                path: tree.path.clone(),
                branch: tree.branch.clone(),
                base,
                created_at: own.map(|s| s.created_at),
                task_id: own.and_then(|s| s.task_id.clone()),
                agent: own.and_then(|s| s.agent),
                member_id: own.and_then(|s| s.member_id.clone()),
                changes: if missing { 0 } else { changes(dir) },
                ahead,
                behind,
                last_commit: last,
                state,
                missing,
            }
        })
        .collect();
    let kept: Vec<String> = stored
        .iter()
        .filter(|s| trees.iter().any(|t| t.path == s.path))
        .map(|s| s.id.clone())
        .collect();
    let forgotten = kept.len() != stored.len();
    let overview = ProjectSessions {
        repository: true,
        has_commits: git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok(),
        branch,
        default_branch: default.map(|d| d.strip_prefix("origin/").unwrap_or(&d).to_owned()),
        branches: git(root, &["branch", "--format=%(refname:short)"])
            .map(|out| out.lines().map(str::to_owned).collect())
            .unwrap_or_default(),
        root: root_text,
        sessions,
    };
    (overview, forgotten.then_some(kept))
}

/// The first worktree git lists is the folder itself.
#[derive(Debug, PartialEq)]
struct Worktree {
    path: String,
    branch: Option<String>,
    prunable: bool,
}

fn worktrees(root: &Path) -> Result<Vec<Worktree>> {
    Ok(parse_worktrees(&git(root, &["worktree", "list", "--porcelain"])?))
}

fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut out = Vec::new();
    for block in text.split("\n\n") {
        let mut tree: Option<Worktree> = None;
        for line in block.lines() {
            if let Some(path) = line.strip_prefix("worktree ") {
                tree = Some(Worktree {
                    path: path.to_owned(),
                    branch: None,
                    prunable: false,
                });
            } else if let Some(t) = tree.as_mut() {
                if let Some(branch) = line.strip_prefix("branch ") {
                    t.branch = Some(branch.trim_start_matches("refs/heads/").to_owned());
                } else if line.starts_with("prunable") {
                    t.prunable = true;
                }
            }
        }
        out.extend(tree);
    }
    out
}

/// Commits `base` has that `branch` lacks, and the other way round.
fn counts(root: &Path, base: &str, branch: &str) -> (u32, u32) {
    git(
        root,
        &["rev-list", "--left-right", "--count", &format!("{base}...{branch}")],
    )
    .ok()
    .and_then(|out| {
        let mut parts = out.split_whitespace().map(|n| n.parse().ok());
        Some((parts.next()??, parts.next()??))
    })
    .unwrap_or((0, 0))
}

/// The branch work lands in: origin's HEAD, else a local main or master, else the project folder's branch.
fn default_branch(root: &Path) -> Option<String> {
    git(
        root,
        &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    )
    .ok()
    .map(|b| b.trim().to_owned())
    .filter(|b| !b.is_empty())
    .or_else(|| {
        ["main", "master"]
            .into_iter()
            .find(|b| branch_exists(root, b))
            .map(str::to_owned)
    })
    .or_else(|| current_branch(root))
}

/// Local branches whose upstream was deleted on the remote, as after a merged pull request.
fn gone_branches(root: &Path) -> Vec<String> {
    git(
        root,
        &[
            "for-each-ref",
            "--format=%(refname:short)%09%(upstream:track)",
            "refs/heads",
        ],
    )
    .map(|out| {
        out.lines()
            .filter_map(|line| line.split_once('\t'))
            .filter(|(_, track)| track.contains("gone"))
            .map(|(name, _)| name.to_owned())
            .collect()
    })
    .unwrap_or_default()
}

fn merge_state(root: &Path, branch: &str, default: Option<&str>, gone: &[String], last: Option<&Commit>) -> MergeState {
    let ancestor = default
        .filter(|d| *d != branch)
        .is_some_and(|d| git(root, &["merge-base", "--is-ancestor", branch, d]).is_ok());
    // A branch that never left its starting point is an ancestor too, but nothing was merged: its reflog starts at
    // another commit once it has commits of its own.
    let own_commits = || {
        let head = git(root, &["rev-parse", &format!("refs/heads/{branch}")]).unwrap_or_default();
        git(
            root,
            &["reflog", "show", "--format=%H", &format!("refs/heads/{branch}")],
        )
        .ok()
        .and_then(|out| out.lines().last().map(|first| first.trim() != head.trim()))
        .unwrap_or(false)
    };
    if (ancestor && own_commits()) || gone.iter().any(|g| g == branch) {
        return MergeState::Merged;
    }
    let old = last.is_some_and(|c| now().saturating_sub(c.time) > STALE_DAYS * 86_400_000);
    if old { MergeState::Stale } else { MergeState::Active }
}

fn changes(dir: &Path) -> usize {
    git(dir, &["status", "--porcelain"]).map_or(0, |out| out.lines().count())
}

fn last_commit(dir: &Path) -> Option<Commit> {
    let out = git(dir, &["log", "-1", "--format=%s%x1f%ct"]).ok()?;
    let (subject, time) = out.trim().split_once('\u{1f}')?;
    Some(Commit {
        subject: subject.to_owned(),
        time: time.parse::<u64>().ok()? * 1000,
    })
}

fn current_branch(root: &Path) -> Option<String> {
    git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|b| b.trim().to_owned())
        .filter(|b| !b.is_empty())
}

fn branch_exists(root: &Path, branch: &str) -> bool {
    git(
        root,
        &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")],
    )
    .is_ok()
}

fn name_of(dir: &Path) -> String {
    dir.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

/// `~/ava/sessions/<folder name>`.
fn sessions_root(root: &Path) -> PathBuf {
    agents::home().join("ava").join("sessions").join(name_of(root))
}

/// The task, as the agent's first message.
fn prompt(title: &str, description: &str) -> String {
    let description = description.trim();
    if description.is_empty() {
        title.to_owned()
    } else {
        format!("{title}\n\n{description}")
    }
}

fn folder(store: &Store, project_id: &str) -> Result<PathBuf> {
    let path = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).map(|p| p.path.clone()))
        .ok_or_else(crate::projects::not_found)?
        .ok_or("Choose the project's folder first.")?;
    let root = PathBuf::from(path);
    if root.is_dir() {
        Ok(root)
    } else {
        Err(format!("{} does not exist anymore.", root.display()))
    }
}

/// The path, if git lists it as one of the project's worktrees: nothing else is opened.
async fn worktree(store: &Store, project_id: &str, path: &str) -> Result<PathBuf> {
    let root = folder(store, project_id)?;
    let path = path.to_owned();
    crate::github::blocking(move || {
        let known = worktrees(&root)?.into_iter().skip(1).any(|w| w.path == path);
        let dir = PathBuf::from(&path);
        if known && dir.is_dir() {
            Ok(dir)
        } else {
            Err("This session's folder is gone.".to_owned())
        }
    })
    .await
}

/// Fetches every remote of the project's repository, quietly: no prompt for credentials (`git.autofetch`).
#[tauri::command]
pub async fn git_fetch(store: State<'_, Store>, project_id: String) -> Result<()> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || {
        let program = agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
        let output = Command::new(program)
            .arg("-C")
            .arg(&root)
            .args(["fetch", "--all", "--prune", "--quiet"])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
            .output()
            .map_err(|e| format!("git did not run: {e}"))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
        }
    })
    .await
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let program = agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let output = Command::new(program)
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| format!("git did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

/// The Codex conversation an agent tab started: Codex takes no id at launch, so the first rollout written in `cwd` at
/// or after `since` (an ISO time, as JavaScript writes it), in any Codex account. `None` when there is none.
#[tauri::command]
pub async fn codex_conversation(store: State<'_, Store>, cwd: String, since: String) -> Result<Option<String>> {
    let added = store.read(|d| d.settings.agent_accounts.clone());
    let homes: Vec<PathBuf> = agents::usage_sources(&added)
        .into_iter()
        .filter(|(_, kind, _)| *kind == AgentKind::Codex)
        .map(|(_, _, home)| home)
        .collect();
    crate::github::blocking(move || Ok(first_rollout(&homes, &cwd, &since))).await
}

/// The earliest Codex rollout in `cwd` started at or after `since`: its id.
fn first_rollout(homes: &[PathBuf], cwd: &str, since: &str) -> Option<String> {
    let mut files = Vec::new();
    for home in homes {
        collect_jsonl(&home.join("sessions"), 0, &mut files);
    }
    files
        .into_iter()
        .filter_map(|file| {
            let line = std::io::BufRead::lines(std::io::BufReader::new(std::fs::File::open(file).ok()?))
                .next()?
                .ok()?;
            let meta: serde_json::Value = serde_json::from_str(&line).ok()?;
            let payload = meta.get("payload")?;
            let started = payload.get("timestamp")?.as_str()?.to_owned();
            (payload.get("cwd")?.as_str()? == cwd && started.as_str() >= since)
                .then(|| Some((started, payload.get("id")?.as_str()?.to_owned())))?
        })
        .min()
        .map(|(_, id)| id)
}

/// `sessions/YYYY/MM/DD/*.jsonl`.
fn collect_jsonl(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if depth < 3 && path.is_dir() {
            collect_jsonl(&path, depth + 1, out);
        } else if path.extension().is_some_and(|e| e == "jsonl") {
            out.push(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_git_worktrees() {
        let text = "worktree /work/app\nHEAD 1111\nbranch refs/heads/main\n\n\
                    worktree /Users/pm/ava/sessions/app/fix-login\nHEAD 2222\nbranch refs/heads/fix/login\n\n\
                    worktree /tmp/gone\nHEAD 3333\ndetached\nprunable gitdir file points to non-existent location\n";
        let trees = parse_worktrees(text);
        assert_eq!(trees.len(), 3);
        assert_eq!(trees[1].branch.as_deref(), Some("fix/login"));
        assert_eq!(trees[2].branch, None);
        assert!(trees[2].prunable);
        assert!(!trees[0].prunable);
    }

    #[test]
    fn finds_the_codex_conversation_a_tab_started() {
        let home = std::env::temp_dir().join(format!("ava-codex-{}", Uuid::new_v4()));
        let day = home.join("sessions/2026/12/09");
        std::fs::create_dir_all(&day).unwrap();
        let rollout = |name: &str, id: &str, cwd: &str, at: &str| {
            let meta =
                serde_json::json!({ "type": "session_meta", "payload": { "id": id, "cwd": cwd, "timestamp": at } });
            std::fs::write(day.join(name), format!("{meta}\n{{}}\n")).unwrap();
        };
        rollout("a.jsonl", "before", "/work/app", "2026-12-09T09:00:00.000Z");
        rollout("b.jsonl", "elsewhere", "/work/other", "2026-12-09T10:00:01.000Z");
        rollout("c.jsonl", "later", "/work/app", "2026-12-09T10:05:00.000Z");
        rollout("d.jsonl", "ours", "/work/app", "2026-12-09T10:00:02.000Z");
        let homes = [home.clone()];
        assert_eq!(
            first_rollout(&homes, "/work/app", "2026-12-09T10:00:00.000Z").as_deref(),
            Some("ours")
        );
        assert_eq!(first_rollout(&homes, "/work/app", "2026-12-09T11:00:00.000Z"), None);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn gives_the_task_as_prompt() {
        assert_eq!(prompt("Fix login", "  "), "Fix login");
        assert_eq!(prompt("Fix login", "The *button*."), "Fix login\n\nThe *button*.");
    }

    /// Creates a repository, a session in it, then removes it, as the commands do.
    #[test]
    fn makes_and_removes_a_worktree() {
        let dir = std::env::temp_dir().join(format!("ava-sessions-{}", Uuid::new_v4()));
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "--quiet", "-b", "main"]).unwrap();
        git(
            &repo,
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "--allow-empty",
                "-qm",
                "first",
            ],
        )
        .unwrap();
        let tree = dir.join("sessions").join("try");
        let target = tree.to_string_lossy().into_owned();
        git(&repo, &["worktree", "add", "--no-track", "-b", "try", &target, "main"]).unwrap();
        std::fs::write(tree.join("new.txt"), "x").unwrap();
        let (overview, _) = read(&repo, &dir.join("sessions"), Vec::new());
        assert_eq!(overview.sessions.len(), 1);
        let session = &overview.sessions[0];
        assert_eq!(session.branch.as_deref(), Some("try"));
        assert_eq!(session.changes, 1);
        assert_eq!((session.ahead, session.behind), (0, 0));
        assert_eq!(session.last_commit.as_ref().map(|c| c.subject.as_str()), Some("first"));
        // Untouched since it was made: not merged, though its head is in main.
        assert_eq!(session.state, MergeState::Active);
        let commit = [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "--allow-empty",
            "-qm",
        ];
        git(&tree, &[commit.as_slice(), &["own"]].concat()).unwrap();
        assert_eq!(
            read(&repo, &dir.join("sessions"), Vec::new()).0.sessions[0].state,
            MergeState::Active
        );
        git(&repo, &["merge", "--ff-only", "-q", "try"]).unwrap();
        assert_eq!(
            read(&repo, &dir.join("sessions"), Vec::new()).0.sessions[0].state,
            MergeState::Merged
        );
        git(&repo, &["worktree", "remove", "--force", &target]).unwrap();
        assert!(!tree.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
