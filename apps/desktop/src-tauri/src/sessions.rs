//! Sessions, like Orca's workspaces: a git worktree on a branch of its own, in `~/ava/sessions/<folder>/<name>`, where
//! an agent works beside the others without touching the project's folder. Git knows the worktrees; AVA keeps only what
//! git cannot tell (the session's name, base, task and agent), and lists the worktrees made elsewhere too.

use crate::wsl::Command;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::agents::{self, AgentKind};
use crate::projects::{find, now, slug};
use crate::repos::RepoRoot;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Who started a session: the user, or AVA on an agent's behalf. Sessions from before it was recorded, and worktrees
/// brought in, count as the user's.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionOrigin {
    #[default]
    User,
    /// A team member's, started for it (`start_member`, a task given to it).
    Member,
    /// A delegation's child (delegations.rs).
    Delegation,
    /// A headless run's, or an automation's (runs.rs).
    Run,
    /// An agent fixing a failing CI (ci.rs).
    Ci,
}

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
    /// The service whose repository it is a worktree of, in a project of several.
    #[serde(default)]
    pub service_id: Option<String>,
    /// Its block of ports (isolation.rs), unique on this Mac.
    #[serde(default)]
    pub slot: Option<u32>,
    /// What its agent works toward (goals.rs).
    #[serde(default)]
    pub goal: Option<crate::goals::SessionGoal>,
    /// The multi-repo session it is a member of (`SessionGroup::id`, session_groups.rs).
    #[serde(default)]
    pub group_id: Option<String>,
    #[serde(default)]
    pub origin: SessionOrigin,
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

#[derive(Debug, Clone, Serialize)]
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
    /// The service whose repository it is a worktree of; `None` for the project's folder when no service names it.
    pub service_id: Option<String>,
    /// Uncommitted changes.
    pub changes: usize,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: Option<Commit>,
    pub state: MergeState,
    /// Its folder is gone: git still lists it until it is pruned.
    pub missing: bool,
    /// A worktree outside `~/ava/sessions/<folder>` (and the temp dir): where agents made it, not where AVA keeps them.
    pub misplaced: bool,
    pub goal: Option<crate::goals::SessionGoal>,
    /// A multi-repo session's repositories, each a worktree on its branch (session_groups.rs); empty for a session of
    /// one repository.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<SessionView>,
    /// A multi-repo session: the service of the member Source control follows.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus: Option<String>,
    /// A multi-repo session: its libraries linked into the members that use them (session_links.rs).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<crate::session_links::LinkView>,
    pub origin: SessionOrigin,
    /// The newest change on disk not yet committed (the latest modified of its changed files), in milliseconds.
    pub touched_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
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
    /// Each repository sessions can start in: one for a project of one repository, its clones for one of several.
    pub repos: Vec<SessionRepo>,
}

/// A repository of the project, as New session offers it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRepo {
    pub service_id: Option<String>,
    pub name: String,
    pub path: String,
    pub has_commits: bool,
    pub branch: Option<String>,
    pub branches: Vec<String>,
    /// Where its new sessions go.
    pub root: String,
}

/// The project's repositories, at least its folder, and the sessions AVA keeps.
pub(crate) fn roots_of(store: &Store, project_id: &str) -> Result<(Vec<RepoRoot>, Vec<Session>)> {
    let found = store.read(|d| {
        d.projects.iter().find(|p| p.id == project_id).map(|p| {
            (
                p.path.clone(),
                crate::repos::roots(p.path.as_deref(), &p.services),
                p.sessions.clone(),
            )
        })
    });
    let (path, mut roots, stored) = found.ok_or_else(crate::projects::not_found)?;
    let path = PathBuf::from(path.ok_or("Choose the project's folder first.")?);
    if !path.is_dir() {
        return Err(format!("{} does not exist anymore.", path.display()));
    }
    if roots.is_empty() {
        roots.push(RepoRoot {
            service_id: None,
            name: name_of(&path),
            path,
        });
    }
    Ok((roots, stored))
}

/// The repository a new session starts in: the one asked for, else the task's service's, else the first.
fn pick<'a>(roots: &'a [RepoRoot], service_id: Option<&str>, task_service: Option<&str>) -> Result<&'a RepoRoot> {
    let of = |id: &str| roots.iter().find(|r| r.service_id.as_deref() == Some(id));
    match service_id {
        Some(id) => of(id).ok_or_else(|| "This repository is not on this Mac yet: clone it first.".to_owned()),
        None => task_service
            .and_then(of)
            .or(roots.first())
            .ok_or_else(|| "Choose the project's folder first.".to_owned()),
    }
}

/// The repository that lists `path` among its worktrees, and that worktree.
pub(crate) fn owner_of(roots: &[RepoRoot], path: &str) -> Result<(PathBuf, Worktree)> {
    for root in roots {
        let Ok(trees) = worktrees(&root.path) else {
            continue;
        };
        if let Some(tree) = trees.into_iter().find(|w| w.path == path) {
            return Ok((root.path.clone(), tree));
        }
    }
    Err("This session is not a worktree of the project anymore.".into())
}

#[tauri::command]
pub async fn project_sessions(store: State<'_, Store>, project_id: String) -> Result<ProjectSessions> {
    let (roots, stored) = roots_of(&store, &project_id)?;
    let groups = groups_of(&store, &project_id);
    let total = stored.len();
    let group_count = groups.len();
    let (overview, kept) = crate::github::blocking(move || {
        let (mut overview, kept) = read_all(&roots, &stored, &groups);
        let groups_kept = kept.as_ref().map(|k| {
            let left: Vec<Session> = stored.iter().filter(|s| k.contains(&s.id)).cloned().collect();
            crate::session_groups::kept(&groups, &left)
        });
        overview.sessions = crate::session_groups::gather(std::mem::take(&mut overview.sessions), &groups);
        // Each multi-repo session's libraries linked into its members, again after an install replaced a link.
        for view in &mut overview.sessions {
            if let Some(group) = groups.iter().find(|g| g.path == view.path) {
                view.links = crate::session_groups::link(group, &stored);
            }
        }
        Ok((overview, kept.zip(groups_kept)))
    })
    .await?;
    // Sessions removed outside AVA are forgotten, and the multi-repo sessions left with no folder or no member.
    if let Some((kept, groups_kept)) = kept.filter(|(k, g)| k.len() != total || g.len() != group_count) {
        store.write(|d| {
            let project = find(d, &project_id)?;
            project.sessions.retain(|s| kept.contains(&s.id));
            project.session_groups.retain(|g| groups_kept.contains(&g.id));
            Ok(())
        })?;
    }
    Ok(overview)
}

/// The project's multi-repo sessions, as stored.
fn groups_of(store: &Store, project_id: &str) -> Vec<crate::session_groups::SessionGroup> {
    store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.session_groups.clone())
            .unwrap_or_default()
    })
}

/// Every repository's sessions in one list; the first repository answers for the rest (its branch, its branches).
/// The ids of the stored sessions still there, unless a repository could not be read.
fn read_all(
    roots: &[RepoRoot],
    stored: &[Session],
    groups: &[crate::session_groups::SessionGroup],
) -> (ProjectSessions, Option<Vec<String>>) {
    let keep: Vec<PathBuf> = groups.iter().map(|g| PathBuf::from(&g.path)).collect();
    let mut kept: Option<Vec<String>> = Some(Vec::new());
    let mut all: Option<ProjectSessions> = None;
    for root in roots {
        let (mut overview, ids) = read(&root.path, &sessions_root(&root.path), stored.to_vec(), &keep);
        match (&mut kept, ids) {
            (Some(k), Some(ids)) => k.extend(ids),
            _ => kept = None,
        }
        for session in &mut overview.sessions {
            let own = stored.iter().find(|s| s.path == session.path);
            session.service_id = own
                .and_then(|s| s.service_id.clone())
                .or_else(|| root.service_id.clone());
        }
        let repo = SessionRepo {
            service_id: root.service_id.clone(),
            name: root.name.clone(),
            path: root.path.to_string_lossy().into_owned(),
            has_commits: overview.has_commits,
            branch: overview.branch.clone(),
            branches: overview.branches.clone(),
            root: overview.root.clone(),
        };
        match all.as_mut() {
            None => {
                overview.repos.push(repo);
                all = Some(overview);
            }
            Some(all) => {
                all.repository |= overview.repository;
                all.has_commits |= overview.has_commits;
                all.sessions.extend(overview.sessions);
                all.repos.push(repo);
            }
        }
    }
    let overview = all.unwrap_or_else(|| ProjectSessions {
        repository: false,
        has_commits: false,
        branch: None,
        default_branch: None,
        branches: Vec::new(),
        root: String::new(),
        sessions: Vec::new(),
        repos: Vec::new(),
    });
    (overview, kept)
}

/// A new branch, `base` by default the folder's, in its own worktree; the agent, if one is given, starts in it in
/// Terminal, with the task as its first prompt. Several repositories (`service_ids`, by default the task's services
/// when it has several on this Mac) make a multi-repo session (session_groups.rs), each off its `bases` entry or its
/// default branch.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_session(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    name: String,
    base: Option<String>,
    task_id: Option<String>,
    agent: Option<AgentKind>,
    member_id: Option<String>,
    service_id: Option<String>,
    service_ids: Option<Vec<String>>,
    bases: Option<std::collections::BTreeMap<String, String>>,
) -> Result<String> {
    let (roots, _) = roots_of(&store, &project_id)?;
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
                .map(|t| {
                    let service = t.service_ids.first().cloned().or_else(|| t.service_id.clone());
                    (t.title.clone(), t.description.clone(), service, t.service_ids.clone())
                })
        }),
        None => None,
    };
    // Several repositories asked for, or a task over several of the project's clones: one session over all of them.
    let mut several: Vec<String> = match (&service_ids, &service_id) {
        (Some(ids), _) => ids.clone(),
        (None, None) => task.as_ref().map(|t| t.3.clone()).unwrap_or_default(),
        (None, Some(_)) => Vec::new(),
    };
    several.retain(|id| roots.iter().any(|r| r.service_id.as_deref() == Some(id)));
    let mut seen = Vec::new();
    several.retain(|id| {
        let new = !seen.contains(id);
        seen.push(id.clone());
        new
    });
    let service_id = service_id.or_else(|| match (service_ids.as_deref(), several.as_slice()) {
        (Some(_), [only]) => Some(only.clone()),
        _ => None,
    });
    if several.len() > 1 {
        let name = match name.trim() {
            "" => task.as_ref().map_or_else(|| "session".to_owned(), |t| t.0.clone()),
            n => n.to_owned(),
        };
        let prompt = task.map(|(title, description, _, _)| prompt(&title, &description));
        return crate::session_groups::create(
            &app,
            &store,
            &project_id,
            name,
            several,
            bases.unwrap_or_default(),
            task_id,
            agent,
            member_id,
            prompt,
        )
        .await;
    }
    let root = pick(
        &roots,
        service_id.as_deref(),
        task.as_ref().and_then(|t| t.2.as_deref()),
    )?;
    let service_id = root.service_id.clone();
    let root = root.path.clone();
    let task = task.map(|(title, description, _, _)| (title, description));
    let name = match name.trim() {
        "" => task
            .as_ref()
            .map_or_else(|| "session".to_owned(), |(title, _)| title.clone()),
        n => n.to_owned(),
    };
    let sessions_root = sessions_root(&root);
    let (session, path) = crate::github::blocking(move || {
        let (branch, path, base) = add_worktree(&root, &sessions_root, &name, base)?;
        // An untracked `.mcp.json` (the integrations' servers) is not in the new branch: its agents get it too.
        crate::integrations::servers::copy_untracked(&root, &path);
        let session = Session {
            id: Uuid::new_v4().to_string(),
            name,
            path: path.to_string_lossy().into_owned(),
            branch,
            base,
            created_at: now(),
            task_id,
            agent,
            origin: if member_id.is_some() {
                SessionOrigin::Member
            } else {
                SessionOrigin::User
            },
            member_id,
            service_id,
            slot: None,
            goal: None,
            group_id: None,
        };
        Ok((session, path))
    })
    .await?;
    let id = session.id.clone();
    let session_path = session.path.clone();
    store.write(|d| {
        find(d, &project_id)?.sessions.push(session);
        Ok(())
    })?;
    isolate(&store, &session_path);
    if let Some(kind) = agent {
        let prompt = task.map(|(title, description)| prompt(&title, &description));
        let args: Vec<&str> = prompt.iter().map(String::as_str).collect();
        agents::open_for_project(&app, &store, &project_id, kind, &path, &args)?;
    }
    Ok(id)
}

/// Where an agent AVA starts on its own works: a session's worktree, or a multi-repo session's folder with its members
/// (their folder below it, and their worktree), each on `branch`.
#[derive(Debug, Clone)]
pub(crate) struct Started {
    pub path: String,
    pub branch: String,
    pub base: String,
    /// A multi-repo session's members: their folder in the group, and their worktree. Empty for one repository.
    pub members: Vec<(String, String)>,
}

impl From<Session> for Started {
    fn from(session: Session) -> Self {
        Self {
            path: session.path,
            branch: session.branch,
            base: session.base,
            members: Vec::new(),
        }
    }
}

/// A new session for a headless run (no terminal opens): a worktree on a branch of its own off the folder's branch,
/// in the repository of the task's service when it has one; a multi-repo session when the task has several services on
/// this Mac. Blocking: git runs here.
pub(crate) fn session_for_run(
    store: &Store,
    project_id: &str,
    name: &str,
    task_id: Option<&str>,
    agent: AgentKind,
) -> Result<Started> {
    session_off(store, project_id, name, task_id, agent, None, None, SessionOrigin::Run)
}

/// A new session for a delegation's child (delegations.rs): as `session_for_run`, off `base` (the lead's branch) when
/// given, and run by `member_id` when the child is a team member. A lead in a multi-repo session gets a child over the
/// same repositories. Blocking: git runs here.
pub(crate) fn session_for_delegation(
    store: &Store,
    project_id: &str,
    name: &str,
    task_id: Option<&str>,
    agent: AgentKind,
    base: Option<String>,
    member_id: Option<String>,
) -> Result<Started> {
    session_off(
        store,
        project_id,
        name,
        task_id,
        agent,
        base,
        member_id,
        SessionOrigin::Delegation,
    )
}

/// The repositories a session AVA starts on its own covers: the lead's group's when `base` is a group's branch, else
/// (no lead) the task's services on this Mac. Fewer than two: an ordinary session.
fn services_for(
    store: &Store,
    project_id: &str,
    roots: &[RepoRoot],
    task_id: Option<&str>,
    base: Option<&str>,
) -> Vec<String> {
    let mut ids: Vec<String> = store.read(|d| {
        let Some(p) = d.projects.iter().find(|p| p.id == project_id) else {
            return Vec::new();
        };
        let lead = base.and_then(|b| p.session_groups.iter().find(|g| g.branch == b));
        // A lead in a session of one repository: its child works in that repository, as before.
        let in_session = base.is_some_and(|b| p.sessions.iter().any(|s| s.group_id.is_none() && s.branch == b));
        match lead {
            Some(group) => crate::session_groups::members_of(p, &group.id)
                .iter()
                .filter_map(|m| m.service_id.clone())
                .collect(),
            None if in_session => Vec::new(),
            // No lead session (a lead at the project's folder, a run, an automation): the task's services.
            None => task_id
                .and_then(|id| p.tasks.iter().find(|t| t.id == id))
                .map(|t| t.service_ids.clone())
                .unwrap_or_default(),
        }
    });
    ids.retain(|id| roots.iter().any(|r| r.service_id.as_deref() == Some(id)));
    let mut seen = Vec::new();
    ids.retain(|id| {
        let new = !seen.contains(id);
        seen.push(id.clone());
        new
    });
    ids
}

#[allow(clippy::too_many_arguments)]
fn session_off(
    store: &Store,
    project_id: &str,
    name: &str,
    task_id: Option<&str>,
    agent: AgentKind,
    base: Option<String>,
    member_id: Option<String>,
    origin: SessionOrigin,
) -> Result<Started> {
    let (roots, _) = roots_of(store, project_id)?;
    let several = services_for(store, project_id, &roots, task_id, base.as_deref());
    if several.len() > 1 {
        let (group, members) = crate::session_groups::start(
            store, project_id, name, &several, base, task_id, agent, member_id, origin,
        )?;
        let below = |path: &str| {
            Path::new(path)
                .strip_prefix(&group.path)
                .map_or_else(|_| path.to_owned(), |rel| rel.to_string_lossy().into_owned())
        };
        return Ok(Started {
            members: members.iter().map(|m| (below(&m.path), m.path.clone())).collect(),
            path: group.path,
            branch: group.branch,
            base: members.first().map(|m| m.base.clone()).unwrap_or_default(),
        });
    }
    let task_service = task_id.and_then(|id| {
        store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.tasks.iter().find(|t| t.id == id))
                .and_then(|t| t.service_ids.first().cloned().or_else(|| t.service_id.clone()))
        })
    });
    let root = pick(&roots, None, task_service.as_deref())?;
    let (service_id, root) = (root.service_id.clone(), root.path.clone());
    let (branch, path, base) = add_worktree(&root, &sessions_root(&root), name, base)?;
    crate::integrations::servers::copy_untracked(&root, &path);
    let session = Session {
        id: Uuid::new_v4().to_string(),
        name: name.to_owned(),
        path: path.to_string_lossy().into_owned(),
        branch,
        base,
        created_at: now(),
        task_id: task_id.map(str::to_owned),
        agent: Some(agent),
        member_id,
        service_id,
        slot: None,
        goal: None,
        group_id: None,
        origin,
    };
    store.write(|d| {
        find(d, project_id)?.sessions.push(session.clone());
        Ok(())
    })?;
    isolate(store, &session.path);
    Ok(session.into())
}

/// The folder where `branch` is checked out, for an agent to fix it (the CI loop): its session, the project's folder
/// when on it, a worktree git already has on it, else a new session on it (fetched from `origin` when only there).
/// `repo` (`owner/name`, or a GitLab project's path) picks the clone whose `origin` it is, in a project of several. Blocking: git runs here.
pub(crate) fn folder_on_branch(
    store: &Store,
    project_id: &str,
    branch: &str,
    repo: Option<&str>,
    task_id: Option<&str>,
    agent: AgentKind,
) -> Result<PathBuf> {
    let (roots, _) = roots_of(store, project_id)?;
    // Its session; in a multi-repo session, the group's folder with Source control on the pull request's repository.
    let found = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| crate::session_groups::on_branch(p, branch, repo))
    });
    if let Some(found) = found.filter(|f| Path::new(&f.folder).is_dir()) {
        if let (Some(group), Some(service)) = (&found.group_id, &found.service_id) {
            store.write(|d| {
                if let Some(g) = find(d, project_id)?.session_groups.iter_mut().find(|g| &g.id == group) {
                    g.focus = Some(service.clone());
                }
                Ok(())
            })?;
        }
        return Ok(PathBuf::from(found.folder));
    }
    let origin_of = |root: &RepoRoot| {
        git(&root.path, &["remote", "get-url", "origin"])
            .map(|url| {
                url.trim()
                    .trim_end_matches('/')
                    .trim_end_matches(".git")
                    .to_ascii_lowercase()
            })
            .unwrap_or_default()
    };
    let root = repo
        .map(str::to_ascii_lowercase)
        .and_then(|repo| {
            // `https://host/owner/repo` or `git@host:owner/repo` (a GitLab project's full path alike).
            roots.iter().find(|r| {
                let origin = origin_of(r);
                origin.ends_with(&format!("/{repo}")) || origin.ends_with(&format!(":{repo}"))
            })
        })
        .or(roots.first())
        .ok_or("Choose the project's folder first.")?;
    if current_branch(&root.path).as_deref() == Some(branch) {
        return Ok(root.path.clone());
    }
    if let Some(tree) = worktrees(&root.path)?
        .into_iter()
        .find(|t| t.branch.as_deref() == Some(branch) && !t.prunable && Path::new(&t.path).is_dir())
    {
        return Ok(PathBuf::from(tree.path));
    }
    // The branch may be only on GitHub: an agent pushed it from elsewhere.
    let _ = git(&root.path, &["fetch", "--quiet", "origin", branch]);
    let sessions_root = sessions_root(&root.path);
    let stem = match slug(branch) {
        s if s.is_empty() => "session".to_owned(),
        s => s,
    };
    let path = (1..1000)
        .map(|i| {
            if i == 1 {
                sessions_root.join(&stem)
            } else {
                sessions_root.join(format!("{stem}-{i}"))
            }
        })
        .find(|p| !p.exists())
        .ok_or("No free folder for this session.")?;
    std::fs::create_dir_all(&sessions_root)
        .map_err(|e| format!("Could not create {}: {e}", sessions_root.display()))?;
    let target = path.to_string_lossy().into_owned();
    if branch_exists(&root.path, branch) {
        git(&root.path, &["worktree", "add", &target, branch])?;
    } else {
        let remote = format!("origin/{branch}");
        git(
            &root.path,
            &["worktree", "add", "--track", "-b", branch, &target, &remote],
        )?;
    }
    crate::integrations::servers::copy_untracked(&root.path, &path);
    let session = Session {
        id: Uuid::new_v4().to_string(),
        name: branch.to_owned(),
        path: target,
        branch: branch.to_owned(),
        base: current_branch(&root.path).unwrap_or_else(|| "HEAD".to_owned()),
        created_at: now(),
        task_id: task_id.map(str::to_owned),
        agent: Some(agent),
        member_id: None,
        service_id: root.service_id.clone(),
        slot: None,
        goal: None,
        group_id: None,
        origin: SessionOrigin::Ci,
    };
    store.write(|d| {
        find(d, project_id)?.sessions.push(session);
        Ok(())
    })?;
    isolate(store, &path.to_string_lossy());
    Ok(path)
}

/// A new branch off `base` (the folder's branch by default) checked out in its own folder under `sessions_root`, named
/// after `name`, with `-2`, `-3`… when taken. The branch, the folder and the base.
fn add_worktree(
    root: &Path,
    sessions_root: &Path,
    name: &str,
    base: Option<String>,
) -> Result<(String, PathBuf, String)> {
    if git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        return Err("Make a first commit in this folder: a session branches off a commit.".to_owned());
    }
    let base = match base.filter(|b| !b.trim().is_empty()) {
        Some(b) => b,
        None => current_branch(root).unwrap_or_else(|| "HEAD".to_owned()),
    };
    let stem = match slug(name) {
        s if s.is_empty() => "session".to_owned(),
        s => s,
    };
    let (branch, path) = (1..1000)
        .map(|i| if i == 1 { stem.clone() } else { format!("{stem}-{i}") })
        .map(|b| (sessions_root.join(&b), b))
        .find(|(path, b)| !path.exists() && !branch_exists(root, b))
        .map(|(path, b)| (b, path))
        .ok_or("No free branch name for this session.")?;
    std::fs::create_dir_all(sessions_root).map_err(|e| format!("Could not create {}: {e}", sessions_root.display()))?;
    let target = path.to_string_lossy().into_owned();
    git(root, &["worktree", "add", "--no-track", "-b", &branch, &target, &base])?;
    Ok((branch, path, base))
}

/// Takes worktrees made outside AVA (by hand, by another tool) into AVA's sessions, so AVA can orchestrate them:
/// they get a name, and count ahead and behind against the folder's branch.
#[tauri::command]
pub async fn import_sessions(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let (roots, _) = roots_of(&store, &project_id)?;
    let found = crate::github::blocking(move || {
        let mut found = Vec::new();
        for root in &roots {
            let Ok(trees) = worktrees(&root.path) else {
                continue;
            };
            let base = current_branch(&root.path).unwrap_or_else(|| "HEAD".to_owned());
            found.extend(imported(trees, &paths, &base, root.service_id.as_ref()));
        }
        Ok(found)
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

/// The worktrees among `paths`, as sessions of the repository (its first worktree is the repository itself).
fn imported(trees: Vec<Worktree>, paths: &[String], base: &str, service_id: Option<&String>) -> Vec<Session> {
    trees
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
                base: base.to_owned(),
                created_at: now(),
                task_id: None,
                agent: None,
                member_id: None,
                service_id: service_id.cloned(),
                slot: None,
                goal: None,
                group_id: None,
                origin: SessionOrigin::User,
            }
        })
        .collect()
}

/// Gives a session another name; its folder and branch keep theirs.
#[tauri::command]
pub fn rename_session(store: State<'_, Store>, project_id: String, path: String, name: String) -> Result<()> {
    let name = name.trim().to_owned();
    if name.is_empty() {
        return Err("A session needs a name.".into());
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        if let Some(group) = project.session_groups.iter_mut().find(|g| g.path == path) {
            group.name = name;
            return Ok(());
        }
        let session = project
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
pub async fn session_agent(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    path: String,
    kind: AgentKind,
) -> Result<()> {
    let dir = worktree(&store, &project_id, &path).await?;
    agents::open_for_project(&app, &store, &project_id, kind, &dir, &[])?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        if let Some(g) = project.session_groups.iter_mut().find(|g| g.path == path) {
            g.agent = Some(kind);
        }
        if let Some(s) = project.sessions.iter_mut().find(|s| s.path == path) {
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
        "terminal" => crate::files::open_terminal(&dir),
        _ => crate::files::open_path(&dir),
    }
}

/// Removes the worktree, with its uncommitted changes, and the branch when `delete_branch`.
#[tauri::command]
pub async fn remove_session(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    path: String,
    delete_branch: bool,
) -> Result<()> {
    if crate::session_groups::is_group(&store, &project_id, &path) {
        return crate::session_groups::remove(&app, &store, &project_id, &path, delete_branch).await;
    }
    let (roots, _) = roots_of(&store, &project_id)?;
    let target = path.clone();
    crate::github::blocking(move || {
        let (root, tree) = owner_of(&roots, &target)?;
        if Path::new(&tree.path) == root {
            return Err("This is the repository itself, not a session.".into());
        }
        // Its design server runs in a terminal of the session: stopped before the folder goes. Its open canvas is
        // forgotten, so that a new session made later at the same path starts with its own.
        crate::design::forget_folder(&app, Path::new(&target));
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

/// What a move into `~/ava` did.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveReport {
    pub moved: Vec<Moved>,
    pub skipped: Vec<Skipped>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moved {
    pub name: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub name: String,
    pub path: String,
    pub reason: String,
}

/// Moves the project's worktrees made elsewhere (by agents, next to the repository) into `~/ava/sessions/<folder>`,
/// with `git worktree move`: a locked one, or one a terminal of AVA's is open in, stays and says why. The sessions
/// AVA keeps, and the project's chosen workspace, follow their folder.
#[tauri::command]
pub async fn move_worktrees_into_ava(
    store: State<'_, Store>,
    terminals: State<'_, crate::terminal::Terminals>,
    project_id: String,
) -> Result<MoveReport> {
    let (roots, _) = roots_of(&store, &project_id)?;
    let open = terminals.cwds();
    let keep: Vec<PathBuf> = groups_of(&store, &project_id)
        .iter()
        .map(|g| PathBuf::from(&g.path))
        .collect();
    let report = crate::github::blocking(move || {
        let mut report = MoveReport::default();
        for root in &roots {
            let destination = sessions_root(&root.path);
            move_misplaced(&root.path, &destination, &open, &keep, true, &mut report);
        }
        Ok(report)
    })
    .await?;
    if !report.moved.is_empty() {
        store.write(|d| {
            let project = find(d, &project_id)?;
            for moved in &report.moved {
                for session in project.sessions.iter_mut().filter(|s| s.path == moved.from) {
                    session.path.clone_from(&moved.to);
                }
                if project.workspace.as_deref() == Some(moved.from.as_str()) {
                    project.workspace = Some(moved.to.clone());
                }
            }
            Ok(())
        })?;
    }
    Ok(report)
}

/// Whether `path` is a worktree left in the user's projects folder: beside the repository (in the folder that holds
/// it), not inside it, and not in `~/ava/sessions/<folder>`. Worktrees other tools keep elsewhere (Orca's
/// `~/orca/workspaces`, Claude Code's `.claude/worktrees` inside the repository) and the system temp dir are left alone.
fn is_misplaced(path: &Path, repo: &Path, sessions_root: &Path, keep_temp: bool) -> bool {
    let canonical = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let (own, here, repo) = (canonical(sessions_root), canonical(path), canonical(repo));
    if path.starts_with(sessions_root) || here.starts_with(&own) || here.starts_with(&repo) {
        return false;
    }
    if !repo.parent().is_some_and(|projects| here.starts_with(projects)) {
        return false;
    }
    if !keep_temp {
        return true;
    }
    let temp = [
        std::env::temp_dir(),
        PathBuf::from("/tmp"),
        PathBuf::from("/var/folders"),
    ];
    !temp
        .iter()
        .any(|t| path.starts_with(t) || here.starts_with(canonical(t)))
}

/// Moves each worktree of `repo` that is misplaced into `destination`, a folder of its own name there (`-2`… when
/// taken).
/// A worktree below one of `keep` (a multi-repo session's folder) is in its place.
fn move_misplaced(
    repo: &Path,
    destination: &Path,
    open: &[String],
    keep: &[PathBuf],
    keep_temp: bool,
    report: &mut MoveReport,
) {
    let Ok(trees) = worktrees(repo) else {
        return;
    };
    for tree in trees.into_iter().skip(1) {
        let dir = Path::new(&tree.path);
        let name = name_of(dir);
        let skip = |reason: String| Skipped {
            name: name.clone(),
            path: tree.path.clone(),
            reason,
        };
        if tree.prunable
            || !dir.is_dir()
            || keep.iter().any(|k| dir.starts_with(k))
            || !is_misplaced(dir, repo, destination, keep_temp)
        {
            continue;
        }
        if tree.locked {
            report.skipped.push(skip("it is locked".into()));
            continue;
        }
        if let Some(cwd) = open.iter().find(|c| {
            let c = Path::new(c);
            c.starts_with(dir) || c.canonicalize().is_ok_and(|c| c.starts_with(dir))
        }) {
            report
                .skipped
                .push(skip(format!("a terminal of AVA is open in {}", shorten(cwd))));
            continue;
        }
        if let Err(e) = std::fs::create_dir_all(destination) {
            report
                .skipped
                .push(skip(format!("could not create {}: {e}", destination.display())));
            continue;
        }
        let target = (1..)
            .map(|n| {
                if n == 1 {
                    destination.join(&name)
                } else {
                    destination.join(format!("{name}-{n}"))
                }
            })
            .find(|t| !t.exists())
            .unwrap_or_else(|| destination.join(&name));
        let target_text = target.to_string_lossy().into_owned();
        match git(repo, &["worktree", "move", &tree.path, &target_text]) {
            Ok(_) => report.moved.push(Moved {
                name: name.clone(),
                from: tree.path.clone(),
                to: target_text,
            }),
            Err(e) => report.skipped.push(skip(e)),
        }
    }
}

/// `~/…` for a path in the home folder.
fn shorten(path: &str) -> String {
    let home = agents::home();
    Path::new(path)
        .strip_prefix(&home)
        .map_or_else(|_| path.to_owned(), |rest| format!("~/{}", rest.display()))
}

/// The rule every agent AVA starts is told: where worktrees and scratch files go. The user's projects folder stays
/// clean; `~/ava` is where AVA's sessions already live.
pub(crate) fn placement_rule(project_path: Option<&str>, project_name: &str) -> String {
    let folder = project_path.map_or_else(|| slug(project_name), |p| name_of(Path::new(p)));
    format!(
        "Keep the user's projects folder clean. Make git worktrees only under ~/ava/sessions/{folder}/<name> (the \
         folder AVA's sessions use), never next to the repository or anywhere in the projects folder; never copy or \
         clone a repository beside it. Put screenshots, scratch files and backups in ~/ava/var/{folder}/ (or your own \
         temp dir), never in the repository or its parent. In a multi-repo session (a folder of AVA's holding one \
         git worktree per repository, all on the same branch), each repository is its own folder: commit in each one \
         you change and open one pull request per repository; AVA links a library there into the repositories that \
         use it (the session folder's AGENTS.md says what is linked), so never point a manifest or a lock file at a \
         sibling's folder."
    )
}

/// What every agent AVA starts in a project is told: the placement rule, then how to ask the user with `ask_user`
/// where it runs (`seat`).
pub(crate) fn agent_rules(project_path: Option<&str>, project_name: &str, seat: crate::asks::Seat) -> String {
    format!(
        "{}\n\n{}",
        placement_rule(project_path, project_name),
        crate::asks::ask_rule(seat)
    )
}

/// Adds the agent's rules (`agent_rules`) to its own flags: to the system prompt it already has, or as one of its own. Cursor
/// and the like take none.
pub(crate) fn with_placement_rule(kind: AgentKind, args: &mut Vec<String>, rule: &str) {
    match kind {
        // OpenCode and Kilo take it the same way inside AVA: opencode/ makes it their `instructions`.
        AgentKind::Claude | AgentKind::Kilo | AgentKind::Opencode => {
            if let Some(i) = args.iter().position(|a| a == "--append-system-prompt")
                && let Some(prompt) = args.get_mut(i + 1)
            {
                prompt.push_str("\n\n");
                prompt.push_str(rule);
            } else {
                args.extend(["--append-system-prompt".into(), rule.to_owned()]);
            }
        }
        AgentKind::Codex => {
            let own = |a: &String| a.starts_with("developer_instructions=");
            if let Some(i) = args.iter().position(own) {
                let old = args[i].trim_start_matches("developer_instructions=");
                let text: String = serde_json::from_str(old).unwrap_or_default();
                let text = serde_json::to_string(&format!("{text}\n\n{rule}")).unwrap_or_default();
                args[i] = format!("developer_instructions={text}");
            } else {
                let text = serde_json::to_string(rule).unwrap_or_default();
                args.extend(["-c".into(), format!("developer_instructions={text}")]);
            }
        }
        AgentKind::Cursor | AgentKind::Antigravity => {}
    }
}

/// Chooses the worktree the explorer, the Code tab and the terminals work in; `None` is the project's folder. Only a
/// worktree git lists for the project is accepted.
#[tauri::command]
pub async fn set_workspace(
    store: State<'_, Store>,
    project_id: String,
    path: Option<String>,
) -> Result<crate::store::Project> {
    let (roots, _) = roots_of(&store, &project_id)?;
    let root = store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .and_then(|p| p.path.clone())
        })
        .ok_or("Choose the project's folder first.")?;
    let path = match path {
        Some(path) if path != root && crate::session_groups::is_group(&store, &project_id, &path) => Some(path),
        Some(path) if path != root => {
            let known = crate::github::blocking({
                let path = path.clone();
                move || Ok(owner_of(&roots, &path).is_ok_and(|(_, w)| !w.prunable))
            })
            .await?;
            if !known {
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

/// The repository's worktrees as sessions. `keep` holds the multi-repo sessions' folders: a worktree there is in its
/// place.
pub(crate) fn read(
    root: &Path,
    sessions_root: &Path,
    stored: Vec<Session>,
    keep: &[PathBuf],
) -> (ProjectSessions, Option<Vec<String>>) {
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
            repos: Vec::new(),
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
            let (changes, touched_at) = if missing { (0, None) } else { changes(dir) };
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
                service_id: own.and_then(|s| s.service_id.clone()),
                changes,
                touched_at,
                ahead,
                behind,
                last_commit: last,
                state,
                missing,
                misplaced: !missing
                    && !keep.iter().any(|k| dir.starts_with(k))
                    && is_misplaced(Path::new(&tree.path), root, sessions_root, true),
                goal: own.and_then(|s| s.goal.clone()),
                members: Vec::new(),
                focus: None,
                links: Vec::new(),
                origin: own.map(|s| s.origin).unwrap_or_default(),
            }
        })
        .collect();
    let kept: Vec<String> = stored
        .iter()
        .filter(|s| trees.iter().any(|t| t.path == s.path))
        .map(|s| s.id.clone())
        .collect();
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
        repos: Vec::new(),
    };
    (overview, Some(kept))
}

/// The first worktree git lists is the folder itself.
#[derive(Debug, PartialEq)]
pub(crate) struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub prunable: bool,
    pub locked: bool,
}

pub(crate) fn worktrees(root: &Path) -> Result<Vec<Worktree>> {
    Ok(parse_worktrees(&git(root, &["worktree", "list", "--porcelain"])?))
}

fn parse_worktrees(text: &str) -> Vec<Worktree> {
    let mut out = Vec::new();
    for block in text.split("\n\n") {
        let mut tree: Option<Worktree> = None;
        for line in block.lines() {
            if let Some(path) = line.strip_prefix("worktree ") {
                tree = Some(Worktree {
                    // Windows: git printed the Linux path, in WSL.
                    path: crate::wsl::native_path(path).to_string_lossy().into_owned(),
                    branch: None,
                    prunable: false,
                    locked: false,
                });
            } else if let Some(t) = tree.as_mut() {
                if let Some(branch) = line.strip_prefix("branch ") {
                    t.branch = Some(branch.trim_start_matches("refs/heads/").to_owned());
                } else if line.starts_with("prunable") {
                    t.prunable = true;
                } else if line == "locked" || line.starts_with("locked ") {
                    t.locked = true;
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
pub(crate) fn default_branch(root: &Path) -> Option<String> {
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

/// Files a session's changes touch at most, to date them: enough to see an agent still at work.
const TOUCHED_FILES: usize = 64;

/// Uncommitted changes, and when the newest of them was made on disk (deleted files left out).
fn changes(dir: &Path) -> (usize, Option<u64>) {
    let Ok(out) = git(dir, &["status", "--porcelain"]) else {
        return (0, None);
    };
    let touched = out
        .lines()
        .take(TOUCHED_FILES)
        .filter_map(changed_path)
        .filter_map(|file| std::fs::metadata(dir.join(file)).ok()?.modified().ok())
        .filter_map(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .max();
    (out.lines().count(), touched)
}

/// The file a line of `git status --porcelain` names: the new name of a rename, unquoted.
fn changed_path(line: &str) -> Option<&str> {
    let path = line.get(3..)?;
    let path = path.rsplit_once(" -> ").map_or(path, |(_, to)| to);
    Some(path.trim_matches('"').trim_end_matches('/'))
}

fn last_commit(dir: &Path) -> Option<Commit> {
    let out = git(dir, &["log", "-1", "--format=%s%x1f%ct"]).ok()?;
    let (subject, time) = out.trim().split_once('\u{1f}')?;
    Some(Commit {
        subject: subject.to_owned(),
        time: time.parse::<u64>().ok()? * 1000,
    })
}

pub(crate) fn current_branch(root: &Path) -> Option<String> {
    git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .map(|b| b.trim().to_owned())
        .filter(|b| !b.is_empty())
}

pub(crate) fn branch_exists(root: &Path, branch: &str) -> bool {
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
pub(crate) fn sessions_root(root: &Path) -> PathBuf {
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

/// The path, if git lists it as one of the project's worktrees: nothing else is opened.
async fn worktree(store: &Store, project_id: &str, path: &str) -> Result<PathBuf> {
    if crate::session_groups::is_group(store, project_id, path) {
        let dir = PathBuf::from(path);
        return if dir.is_dir() {
            Ok(dir)
        } else {
            Err("This session's folder is gone.".to_owned())
        };
    }
    let (roots, _) = roots_of(store, project_id)?;
    let path = path.to_owned();
    crate::github::blocking(move || {
        let known = owner_of(&roots, &path).is_ok_and(|(root, _)| Path::new(&path) != root);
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
    let root = crate::repos::focus(&store, &project_id)?.root;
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

/// The session's own ports and database, in `.env.ava`, before its agent starts; a failure is only logged.
fn isolate(store: &Store, path: &str) {
    use crate::logging::LogErr;
    crate::isolation::prepare(store, path).log_err(format!("could not isolate the session {path}"));
}

pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<String> {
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
pub(crate) fn collect_jsonl(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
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

    fn run(dir: &Path, args: &[&str]) {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn moves_a_sibling_worktree_into_ava() {
        let base = std::env::temp_dir().join(format!("ava-move-{}", Uuid::new_v4()));
        let repo = base.join("app");
        std::fs::create_dir_all(&repo).unwrap();
        run(&repo, &["init", "-q", "-b", "main"]);
        run(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
        let sibling = base.join("app-fix");
        run(
            &repo,
            &["worktree", "add", "-q", "-b", "fix", &sibling.to_string_lossy()],
        );
        let inside = base.join("sessions").join("app");
        // The test's folders are in the temp dir, which a real move leaves alone: here it does not.
        let mut report = MoveReport::default();
        move_misplaced(&repo, &inside, &[], &[], false, &mut report);
        assert_eq!(report.moved.len(), 1, "{:?}", report.skipped);
        assert_eq!(report.moved[0].to, inside.join("app-fix").to_string_lossy());
        assert!(!sibling.exists());
        run(&inside.join("app-fix"), &["status"]);
        assert_eq!(worktrees(&repo).unwrap().len(), 2);
        // Open in a terminal: stays.
        let other = base.join("app-wip");
        run(&repo, &["worktree", "add", "-q", "-b", "wip", &other.to_string_lossy()]);
        let mut report = MoveReport::default();
        move_misplaced(
            &repo,
            &inside,
            &[other.to_string_lossy().into_owned()],
            &[],
            false,
            &mut report,
        );
        assert!(report.moved.is_empty());
        assert!(report.skipped[0].reason.contains("terminal"));
        assert!(other.exists());
        // Kept by another tool outside the projects folder (Orca's workspaces), or inside the repository (Claude Code's
        // .claude/worktrees): not offered.
        let elsewhere = std::env::temp_dir()
            .join(format!("ava-orca-{}", Uuid::new_v4()))
            .join("ws");
        run(
            &repo,
            &["worktree", "add", "-q", "-b", "orca", &elsewhere.to_string_lossy()],
        );
        let nested = repo.join(".claude").join("worktrees").join("x");
        run(
            &repo,
            &["worktree", "add", "-q", "-b", "claude-x", &nested.to_string_lossy()],
        );
        let mut report = MoveReport::default();
        move_misplaced(
            &repo,
            &inside,
            &[other.to_string_lossy().into_owned()],
            &[],
            false,
            &mut report,
        );
        assert!(report.moved.is_empty(), "{:?}", report.moved);
        assert!(elsewhere.exists() && nested.exists());
        std::fs::remove_dir_all(elsewhere.parent().unwrap()).unwrap();
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn rule_reaches_each_runtime() {
        let rule = placement_rule(Some("/Users/pm/Development/app"), "App");
        assert!(rule.contains("~/ava/sessions/app/<name>") && rule.contains("~/ava/var/app/"));
        let mut claude = vec!["--append-system-prompt".to_owned(), "You are X.".to_owned()];
        with_placement_rule(AgentKind::Claude, &mut claude, &rule);
        assert!(claude[1].starts_with("You are X.\n\n") && claude[1].ends_with(&rule));
        let mut codex = Vec::new();
        with_placement_rule(AgentKind::Codex, &mut codex, &rule);
        assert_eq!(codex[0], "-c");
        let mut again = codex.clone();
        with_placement_rule(AgentKind::Codex, &mut again, "More.");
        assert!(again[1].contains("More.") && again[1].contains("~/ava/sessions"));
        assert_eq!(again.len(), 2);
    }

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
    fn reads_the_changed_files_paths() {
        assert_eq!(changed_path(" M src/main.rs"), Some("src/main.rs"));
        assert_eq!(changed_path("?? notes/"), Some("notes"));
        assert_eq!(changed_path("R  old.rs -> new.rs"), Some("new.rs"));
        assert_eq!(changed_path("?? \"a b.txt\""), Some("a b.txt"));
        assert_eq!(changed_path("M"), None);
    }

    /// Sessions saved before their origin was recorded load as the user's.
    #[test]
    fn old_sessions_count_as_the_users() {
        let old = r#"{"id":"s","name":"n","path":"/p","branch":"b","base":"main","createdAt":1}"#;
        let session: Session = serde_json::from_str(old).unwrap();
        assert_eq!(session.origin, SessionOrigin::User);
        let saved = serde_json::to_value(Session {
            origin: SessionOrigin::Ci,
            ..session
        })
        .unwrap();
        assert_eq!(saved["origin"], "ci");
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
        let (overview, _) = read(&repo, &dir.join("sessions"), Vec::new(), &[]);
        assert_eq!(overview.sessions.len(), 1);
        let session = &overview.sessions[0];
        assert_eq!(session.branch.as_deref(), Some("try"));
        assert_eq!(session.changes, 1);
        // Dated by its newest change on disk; a worktree AVA did not make counts as the user's.
        let written = std::fs::metadata(tree.join("new.txt")).unwrap().modified().unwrap();
        let written = u64::try_from(written.duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()).unwrap();
        assert_eq!(session.touched_at, Some(written));
        assert_eq!(session.origin, SessionOrigin::User);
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
            read(&repo, &dir.join("sessions"), Vec::new(), &[]).0.sessions[0].state,
            MergeState::Active
        );
        git(&repo, &["merge", "--ff-only", "-q", "try"]).unwrap();
        assert_eq!(
            read(&repo, &dir.join("sessions"), Vec::new(), &[]).0.sessions[0].state,
            MergeState::Merged
        );
        git(&repo, &["worktree", "remove", "--force", &target]).unwrap();
        assert!(!tree.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Two clones under a project's parent folder: a session starts in the task's repository and is listed under it.
    #[test]
    fn starts_sessions_in_the_repository_of_the_task() {
        use crate::repos::tests::{project, repo_at, service};
        let tmp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let dir = tmp.join(format!("ava-multi-{}", Uuid::new_v4()));
        repo_at(&dir.join("tidewater-app"), "halden/tidewater-app");
        repo_at(&dir.join("bookings-api"), "halden/bookings-api");
        let mut p = project(
            &dir,
            vec![
                service("app", "halden/tidewater-app"),
                service("api", "halden/bookings-api"),
                service("push", "halden/tidewater-push"),
            ],
        );
        crate::repos::locate(&mut p);
        let roots = crate::repos::roots(p.path.as_deref(), &p.services);
        assert_eq!(roots.len(), 2);
        // The repository asked for, else the task's service's, else the first; one not cloned is refused.
        let root = pick(&roots, None, Some("api")).unwrap();
        assert_eq!(root.service_id.as_deref(), Some("api"));
        assert_eq!(pick(&roots, Some("app"), Some("api")).unwrap().name, "tidewater-app");
        assert_eq!(pick(&roots, None, None).unwrap().service_id.as_deref(), Some("app"));
        assert!(pick(&roots, Some("push"), None).is_err());

        let (branch, path, base) =
            add_worktree(&root.path, &dir.join("sessions/bookings-api"), "Offline bookings", None).unwrap();
        assert_eq!((branch.as_str(), base.as_str()), ("offline-bookings", "main"));
        let path = path.to_string_lossy().into_owned();
        let stored = vec![Session {
            id: "s".into(),
            name: "Offline bookings".into(),
            path: path.clone(),
            branch,
            base,
            created_at: 0,
            task_id: None,
            agent: None,
            member_id: None,
            service_id: Some("api".into()),
            slot: None,
            goal: None,
            group_id: None,
            origin: SessionOrigin::Run,
        }];
        let (overview, kept) = read_all(&roots, &stored, &[]);
        assert_eq!(overview.sessions[0].origin, SessionOrigin::Run);
        assert_eq!(overview.repos.len(), 2);
        assert_eq!(overview.repos[1].branches, ["main", "offline-bookings"]);
        assert_eq!(overview.sessions.len(), 1);
        assert_eq!(overview.sessions[0].service_id.as_deref(), Some("api"));
        assert_eq!(kept.as_deref(), Some(&["s".to_owned()][..]));
        assert_eq!(owner_of(&roots, &path).unwrap().0, dir.join("bookings-api"));
        git(&dir.join("bookings-api"), &["worktree", "remove", "--force", &path]).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn agent_rules_carry_the_placement_and_the_ask_rule() {
        use crate::asks::{ASK_RULE, ASK_RULE_CHAT, ASK_RULE_RUN, Seat};
        let placement = placement_rule(Some("/Users/x/Development/shop"), "Shop");
        for (seat, ask) in [
            (Seat::Terminal, ASK_RULE),
            (Seat::Chat, ASK_RULE_CHAT),
            (Seat::Run, ASK_RULE_RUN),
        ] {
            let r = agent_rules(Some("/Users/x/Development/shop"), "Shop", seat);
            assert!(r.contains("~/ava/sessions/shop") && r.contains("ask_user"), "{r}");
            assert_eq!(r, format!("{placement}\n\n{ask}"), "{seat:?}");
        }
        // Only a terminal is told the answer is typed into it.
        assert!(agent_rules(None, "Shop", Seat::Terminal).contains("into this terminal"));
        assert!(!agent_rules(None, "Shop", Seat::Chat).contains("into this terminal"));
        assert!(!agent_rules(None, "Shop", Seat::Run).contains("into this terminal"));
    }
}
