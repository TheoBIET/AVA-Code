//! Multi-repo sessions: one session over several repositories of a project, for a task that touches a library and the
//! services that use it. Each repository gets an ordinary git worktree, all on the same branch, kept together in one
//! folder, `~/ava/sessions/<project>/<session>/<repo>`; the folder is not a repository and holds no symlinks. Git sees
//! normal worktrees, so changes, merge state, pull requests and CI stay per repository; AVA adds the group: one tile,
//! the agent and terminals at the group's folder, and Source control on the member in `focus`. A member that is a
//! library of another is linked into it while the session lives (session_links.rs).
//!
//! The members are `Session`s with the group's id; the work's own fields (task, agent, member, goal) live on the group.
//! A session of one repository is made, stored and shown as before (sessions.rs).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::agents::{self, AgentKind};
use crate::projects::{find, now, slug};
use crate::repos::RepoRoot;
use crate::session_links;
use crate::sessions::{self, MergeState, Session, SessionView, git};
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// The project's MCP servers, as Claude Code reads them from its folder.
const MCP_FILE: &str = ".mcp.json";

/// A multi-repo session: what AVA remembers of it beyond its members' worktrees.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGroup {
    pub id: String,
    pub name: String,
    /// The group's folder, which holds a worktree per repository.
    pub path: String,
    /// The branch every member is on.
    pub branch: String,
    pub created_at: u64,
    #[serde(default)]
    pub task_id: Option<String>,
    /// The agent started at its folder.
    #[serde(default)]
    pub agent: Option<AgentKind>,
    /// The team member working in it (`bots::Member::id`).
    #[serde(default)]
    pub member_id: Option<String>,
    /// What its agent works toward (goals.rs).
    #[serde(default)]
    pub goal: Option<crate::goals::SessionGoal>,
    /// The service of the member Source control, the branch and the other one-repository views follow; `None` is the
    /// first member.
    #[serde(default)]
    pub focus: Option<String>,
    /// Who started it.
    #[serde(default)]
    pub origin: sessions::SessionOrigin,
}

impl SessionGroup {
    /// The group as one session, for the lookups that find a session by its folder (the inbox, asks, limits).
    pub(crate) fn as_session(&self) -> Session {
        Session {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.clone(),
            branch: self.branch.clone(),
            base: String::new(),
            created_at: self.created_at,
            task_id: self.task_id.clone(),
            agent: self.agent,
            member_id: self.member_id.clone(),
            service_id: None,
            slot: None,
            goal: self.goal.clone(),
            group_id: None,
            origin: self.origin,
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Paths

/// `path` is `folder` or below it.
pub(crate) fn inside(path: &Path, folder: &Path) -> bool {
    !folder.as_os_str().is_empty() && path.starts_with(folder)
}

/// Where a project's multi-repo sessions go: `~/ava/sessions/<project folder>`.
pub(crate) fn groups_root(project_path: &Path) -> PathBuf {
    agents::home()
        .join("ava")
        .join("sessions")
        .join(project_path.file_name().unwrap_or_default())
}

/// A member's folder in the group: the clone's path below the project's folder when it is inside it (`libs/core`), so
/// a grouped layout is kept, else the clone's folder name.
pub(crate) fn member_folder(root: &Path, project_path: Option<&Path>) -> String {
    let below = project_path
        .and_then(|p| root.strip_prefix(p).ok())
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .filter(|rel| !rel.is_empty());
    below.unwrap_or_else(|| {
        root.file_name()
            .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
    })
}

/// The group whose folder holds `path`, in the project.
pub(crate) fn group_at<'a>(project: &'a Project, path: &Path) -> Option<&'a SessionGroup> {
    project.session_groups.iter().find(|g| inside(path, Path::new(&g.path)))
}

/// The members of a group, as stored.
pub(crate) fn members_of<'a>(project: &'a Project, group_id: &str) -> Vec<&'a Session> {
    project
        .sessions
        .iter()
        .filter(|s| s.group_id.as_deref() == Some(group_id))
        .collect()
}

/// The member the one-repository views follow: the one in focus, else the first whose folder is there.
pub(crate) fn focus_member<'a>(project: &'a Project, group: &SessionGroup) -> Option<&'a Session> {
    let members = members_of(project, &group.id);
    let there = |s: &&&Session| Path::new(&s.path).is_dir();
    members
        .iter()
        .filter(there)
        .find(|s| group.focus.is_some() && s.service_id == group.focus)
        .or_else(|| members.iter().find(there))
        .copied()
}

/// The places agents work in, as sessions: the ordinary ones and each group as one (its members left out, since a
/// folder inside a member is inside its group too).
pub(crate) fn places(project: &Project) -> Vec<Session> {
    project
        .sessions
        .iter()
        .filter(|s| s.group_id.is_none())
        .cloned()
        .chain(project.session_groups.iter().map(SessionGroup::as_session))
        .collect()
}

/// The branch of the group whose folder holds `cwd`, in any project: a group's folder is not a repository, so git
/// cannot say it there.
pub(crate) fn branch_at(store: &Store, cwd: &Path) -> Option<String> {
    store.read(|d| {
        d.projects
            .iter()
            .find_map(|p| group_at(p, cwd).map(|g| g.branch.clone()))
    })
}

/// `owner/name` of a service's repository, lower case.
fn repo_name(project: &Project, service_id: Option<&str>) -> Option<String> {
    let service = project.services.iter().find(|s| Some(s.id.as_str()) == service_id)?;
    Some(service.repo.as_ref()?.path.to_ascii_lowercase())
}

/// The session working on `branch` of `repo` (`owner/name`, any repository when `None`): its folder (a group's for a
/// member), its agent and its task. A member of a group is found by its repository, since all members share the branch.
pub(crate) fn on_branch(project: &Project, branch: &str, repo: Option<&str>) -> Option<OnBranch> {
    let repo = repo.map(str::to_ascii_lowercase);
    let matches = |s: &&Session| {
        s.branch == branch
            && (s.group_id.is_none()
                || repo.is_none()
                || repo_name(project, s.service_id.as_deref()).is_none()
                || repo_name(project, s.service_id.as_deref()) == repo)
    };
    let session = project.sessions.iter().find(matches)?;
    match session
        .group_id
        .as_deref()
        .and_then(|id| project.session_groups.iter().find(|g| g.id == id))
    {
        Some(group) => Some(OnBranch {
            folder: group.path.clone(),
            agent: group.agent,
            task_id: group.task_id.clone(),
            name: group.name.clone(),
            group_id: Some(group.id.clone()),
            service_id: session.service_id.clone(),
        }),
        None => Some(OnBranch {
            folder: session.path.clone(),
            agent: session.agent,
            task_id: session.task_id.clone(),
            name: session.name.clone(),
            group_id: None,
            service_id: session.service_id.clone(),
        }),
    }
}

/// See `on_branch`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OnBranch {
    pub folder: String,
    pub agent: Option<AgentKind>,
    pub task_id: Option<String>,
    pub name: String,
    /// The group it is a member of, when it is.
    pub group_id: Option<String>,
    pub service_id: Option<String>,
}

// ---------------------------------------------------------------------------------------------------------------
// Making and removing worktrees (blocking: git runs here)

/// A repository picked for a new group, and the branch its worktree starts from (`None`: its default branch).
pub(crate) struct Pick<'a> {
    pub root: &'a RepoRoot,
    pub base: Option<String>,
}

/// A group made on disk: its branch, its folder and its members, not stored yet.
#[derive(Debug)]
pub(crate) struct Made {
    pub branch: String,
    pub path: PathBuf,
    pub members: Vec<Session>,
}

/// The branch a member starts from by default: the repository's default branch, the local one when there is one.
fn default_base(root: &Path) -> String {
    match sessions::default_branch(root) {
        Some(b) => match b.strip_prefix("origin/") {
            Some(local) if sessions::branch_exists(root, local) => local.to_owned(),
            _ => b,
        },
        None => "HEAD".to_owned(),
    }
}

/// Whether `rev` names a commit in the repository at `root`.
fn resolves(root: &Path, rev: &str) -> bool {
    git(
        root,
        &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")],
    )
    .is_ok()
}

/// A worktree of `root` at `target` on `branch`: the branch checked out when the repository has it already (a group
/// that grows after a push), else made off `base`.
fn add_worktree(root: &Path, target: &Path, branch: &str, base: Option<&str>) -> Result<String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let text = target.to_string_lossy().into_owned();
    if sessions::branch_exists(root, branch) {
        git(root, &["worktree", "add", &text, branch])?;
        Ok(base.map_or_else(|| default_base(root), str::to_owned))
    } else {
        let base = base
            .map(str::to_owned)
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| default_base(root));
        git(root, &["worktree", "add", "--no-track", "-b", branch, &text, &base])?;
        Ok(base)
    }
}

/// Removes a member's worktree (with its uncommitted changes, as a session's removal does) and its branch when
/// `delete_branch`.
pub(crate) fn remove_worktree(root: &Path, path: &str, delete_branch: bool) -> Result<()> {
    let trees = sessions::worktrees(root)?;
    let Some(tree) = trees.iter().find(|t| t.path == path) else {
        // Gone already.
        return Ok(());
    };
    if Path::new(&tree.path) == root {
        return Err("This is the repository itself, not a session.".into());
    }
    if tree.prunable || !Path::new(&tree.path).exists() {
        git(root, &["worktree", "prune"])?;
    } else {
        git(root, &["worktree", "remove", "--force", &tree.path])?;
    }
    if let (true, Some(branch)) = (delete_branch, &tree.branch) {
        git(root, &["branch", "-D", branch])?;
    }
    Ok(())
}

/// Makes a group under `parent`: a branch named after `name` (`-2`, `-3`… when taken in any of the repositories or
/// when the folder is), and a worktree per repository on it. When one fails, the worktrees made are removed with their
/// branches and the folder with them: nothing is left half made.
pub(crate) fn make(
    parent: &Path,
    project_path: Option<&Path>,
    name: &str,
    picks: &[Pick],
    group_id: &str,
) -> Result<Made> {
    if picks.is_empty() {
        return Err("Pick the repositories of the session.".into());
    }
    for pick in picks {
        if git(&pick.root.path, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
            return Err(format!(
                "Make a first commit in {}: a session branches off a commit.",
                pick.root.name
            ));
        }
    }
    let folders: Vec<String> = picks
        .iter()
        .map(|p| member_folder(&p.root.path, project_path))
        .collect();
    let mut sorted = folders.clone();
    sorted.sort();
    sorted.dedup();
    if sorted.len() != folders.len() || folders.iter().any(String::is_empty) {
        return Err("Two of these repositories would share a folder in the session.".into());
    }
    let stem = match slug(name) {
        s if s.is_empty() => "session".to_owned(),
        s => s,
    };
    let (branch, path) = (1..1000)
        .map(|i| if i == 1 { stem.clone() } else { format!("{stem}-{i}") })
        .map(|b| (parent.join(&b), b))
        .find(|(path, b)| !path.exists() && picks.iter().all(|p| !sessions::branch_exists(&p.root.path, b)))
        .map(|(path, b)| (b, path))
        .ok_or("No free branch name for this session.")?;
    std::fs::create_dir_all(&path).map_err(|e| format!("Could not create {}: {e}", path.display()))?;
    // The agent starts at the group's folder, where Claude Code reads `.mcp.json`: the project folder's servers, as an
    // agent there has them.
    if let Some(file) = project_path.map(|p| p.join(MCP_FILE)).filter(|f| f.is_file()) {
        use crate::logging::LogErr;
        std::fs::copy(&file, path.join(MCP_FILE)).log_err(format!("could not copy {MCP_FILE} to the session"));
    }
    let mut members: Vec<Session> = Vec::new();
    for (pick, folder) in picks.iter().zip(&folders) {
        let target = path.join(folder);
        match add_worktree(&pick.root.path, &target, &branch, pick.base.as_deref()) {
            Ok(base) => {
                crate::integrations::servers::copy_untracked(&pick.root.path, &target);
                members.push(member(pick.root, folder, &target, &branch, base, group_id));
            }
            Err(e) => {
                for (made, pick) in members.iter().zip(picks) {
                    let _ = remove_worktree(&pick.root.path, &made.path, true);
                }
                let _ = std::fs::remove_dir_all(&path);
                return Err(format!("{}: {e}", pick.root.name));
            }
        }
    }
    Ok(Made { branch, path, members })
}

fn member(root: &RepoRoot, folder: &str, target: &Path, branch: &str, base: String, group_id: &str) -> Session {
    Session {
        id: Uuid::new_v4().to_string(),
        name: folder.to_owned(),
        path: target.to_string_lossy().into_owned(),
        branch: branch.to_owned(),
        base,
        created_at: now(),
        task_id: None,
        agent: None,
        member_id: None,
        service_id: root.service_id.clone(),
        slot: None,
        goal: None,
        group_id: Some(group_id.to_owned()),
        origin: sessions::SessionOrigin::default(),
    }
}

/// A repository added to a running group: a worktree on the group's branch in its folder.
pub(crate) fn grow(
    group: &SessionGroup,
    root: &RepoRoot,
    project_path: Option<&Path>,
    base: Option<&str>,
) -> Result<Session> {
    if git(&root.path, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        return Err(format!(
            "Make a first commit in {}: a session branches off a commit.",
            root.name
        ));
    }
    let folder = member_folder(&root.path, project_path);
    let target = Path::new(&group.path).join(&folder);
    if folder.is_empty() || target.exists() {
        return Err(format!("{} is taken in this session.", target.display()));
    }
    let base = add_worktree(&root.path, &target, &group.branch, base)?;
    crate::integrations::servers::copy_untracked(&root.path, &target);
    Ok(Session {
        origin: group.origin,
        ..member(root, &folder, &target, &group.branch, base, &group.id)
    })
}

/// What removing a group's members did: the ones removed, and the others with why they stay.
#[derive(Debug, Default)]
pub(crate) struct Removal {
    pub removed: Vec<String>,
    pub failed: Vec<(String, String)>,
}

/// Removes each member's worktree (and its branch when `delete_branch`), then the group's folder once every member is
/// gone. A member that cannot be removed stays, and the folder with it.
pub(crate) fn remove_members(
    roots: &[RepoRoot],
    group_path: &Path,
    members: &[Session],
    delete_branch: bool,
) -> Removal {
    let mut out = Removal::default();
    for member in members {
        let owner = sessions::owner_of(roots, &member.path).map(|(root, _)| root);
        let done = match owner {
            Ok(root) => remove_worktree(&root, &member.path, delete_branch),
            // Not a worktree anymore: only its folder may be left.
            Err(_) if !Path::new(&member.path).exists() => Ok(()),
            Err(e) => Err(e),
        };
        match done {
            Ok(()) => out.removed.push(member.path.clone()),
            Err(e) => out.failed.push((member.name.clone(), e)),
        }
    }
    if out.failed.is_empty()
        && group_path.exists()
        && let Err(e) = std::fs::remove_dir_all(group_path)
    {
        out.failed.push((name_of(group_path), e.to_string()));
    }
    out
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------------------------------------------
// Listing

/// One tile for each group in `views`: its members taken out of the list and put inside it, where its first member was.
/// A worktree below a group's folder is a member even when AVA does not know it as one.
pub(crate) fn gather(views: Vec<SessionView>, groups: &[SessionGroup]) -> Vec<SessionView> {
    let mut out: Vec<SessionView> = Vec::new();
    let mut members: BTreeMap<usize, Vec<SessionView>> = BTreeMap::new();
    let mut slot: BTreeMap<usize, usize> = BTreeMap::new();
    for view in views {
        match groups
            .iter()
            .position(|g| inside(Path::new(&view.path), Path::new(&g.path)))
        {
            Some(i) => {
                slot.entry(i).or_insert_with(|| {
                    out.push(placeholder());
                    out.len() - 1
                });
                members.entry(i).or_default().push(view);
            }
            None => out.push(view),
        }
    }
    for (i, at) in slot {
        let list = members.remove(&i).unwrap_or_default();
        out[at] = aggregate(&groups[i], list);
    }
    out
}

fn placeholder() -> SessionView {
    aggregate(
        &SessionGroup {
            id: String::new(),
            name: String::new(),
            path: String::new(),
            branch: String::new(),
            created_at: 0,
            task_id: None,
            agent: None,
            member_id: None,
            goal: None,
            focus: None,
            origin: sessions::SessionOrigin::default(),
        },
        Vec::new(),
    )
}

/// The group's numbers from its members': changes and ahead summed, behind the largest, the newest commit; merged only
/// when every member is, stale when every member is, else active.
pub(crate) fn aggregate(group: &SessionGroup, members: Vec<SessionView>) -> SessionView {
    let present: Vec<&SessionView> = members.iter().filter(|m| !m.missing).collect();
    let every = |state: MergeState| !present.is_empty() && present.iter().all(|m| m.state == state);
    let state = if every(MergeState::Merged) {
        MergeState::Merged
    } else if every(MergeState::Stale) {
        MergeState::Stale
    } else {
        MergeState::Active
    };
    let last_commit = present
        .iter()
        .filter_map(|m| m.last_commit.as_ref())
        .max_by_key(|c| c.time)
        .map(|c| sessions::Commit {
            subject: c.subject.clone(),
            time: c.time,
        });
    SessionView {
        id: Some(group.id.clone()),
        name: group.name.clone(),
        path: group.path.clone(),
        branch: Some(group.branch.clone()),
        base: None,
        created_at: Some(group.created_at),
        task_id: group.task_id.clone(),
        agent: group.agent,
        member_id: group.member_id.clone(),
        service_id: None,
        changes: present.iter().map(|m| m.changes).sum(),
        ahead: present.iter().map(|m| m.ahead).sum(),
        behind: present.iter().map(|m| m.behind).max().unwrap_or(0),
        last_commit,
        state,
        missing: !Path::new(&group.path).is_dir(),
        misplaced: false,
        goal: group.goal.clone(),
        focus: group.focus.clone(),
        origin: group.origin,
        // The newest change of any member.
        touched_at: present.iter().filter_map(|m| m.touched_at).max(),
        members,
        links: Vec::new(),
    }
}

/// The groups still there: their folder is, and a member AVA keeps.
pub(crate) fn kept(groups: &[SessionGroup], sessions: &[Session]) -> Vec<String> {
    groups
        .iter()
        .filter(|g| {
            Path::new(&g.path).is_dir() && sessions.iter().any(|s| s.group_id.as_deref() == Some(g.id.as_str()))
        })
        .map(|g| g.id.clone())
        .collect()
}

// ---------------------------------------------------------------------------------------------------------------
// Commands

/// A new multi-repo session over `service_ids` (two or more), the task's services by default; `bases` maps a service
/// to the branch its worktree starts from. The agent, if one is given, starts at the group's folder. Its id.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn create(
    app: &tauri::AppHandle,
    store: &Store,
    project_id: &str,
    name: String,
    service_ids: Vec<String>,
    bases: BTreeMap<String, String>,
    task_id: Option<String>,
    agent: Option<AgentKind>,
    member_id: Option<String>,
    prompt: Option<String>,
) -> Result<String> {
    let (roots, _) = sessions::roots_of(store, project_id)?;
    let project_path = project_path(store, project_id)?;
    let picked: Vec<RepoRoot> = service_ids
        .iter()
        .map(|id| {
            roots
                .iter()
                .find(|r| r.service_id.as_deref() == Some(id))
                .cloned()
                .ok_or_else(|| "One of these repositories is not on this Mac yet: clone it first.".to_owned())
        })
        .collect::<Result<_>>()?;
    let id = Uuid::new_v4().to_string();
    let parent = groups_root(&project_path);
    let made = {
        let (id, name, project_path) = (id.clone(), name.clone(), project_path.clone());
        crate::github::blocking(move || {
            let picks: Vec<Pick> = picked
                .iter()
                .map(|root| Pick {
                    root,
                    base: root.service_id.as_ref().and_then(|s| bases.get(s)).cloned(),
                })
                .collect();
            make(&parent, Some(project_path.as_path()), &name, &picks, &id)
        })
        .await?
    };
    let group = SessionGroup {
        id: id.clone(),
        name,
        path: made.path.to_string_lossy().into_owned(),
        branch: made.branch,
        created_at: now(),
        task_id,
        agent,
        origin: if member_id.is_some() {
            sessions::SessionOrigin::Member
        } else {
            sessions::SessionOrigin::User
        },
        member_id,
        goal: None,
        focus: made.members.first().and_then(|m| m.service_id.clone()),
    };
    let paths: Vec<String> = made.members.iter().map(|m| m.path.clone()).collect();
    store.write(|d| {
        let project = find(d, project_id)?;
        // Its repositories were started by whoever started it.
        project.sessions.extend(made.members.into_iter().map(|m| Session {
            origin: group.origin,
            ..m
        }));
        project.session_groups.push(group.clone());
        Ok(())
    })?;
    for path in &paths {
        isolate(store, path);
    }
    // Before the agent starts: the note on what is linked is in its folder.
    relink(store, project_id, &id);
    if let Some(kind) = agent {
        let args: Vec<&str> = prompt.iter().map(String::as_str).collect();
        agents::open_for_project(app, store, project_id, kind, Path::new(&group.path), &args)?;
    }
    Ok(id)
}

/// A group for an agent AVA starts on its own (a headless run, an automation, a delegation), over `service_ids`, off
/// `base` in each repository when given. Blocking: git runs here.
#[allow(clippy::too_many_arguments)]
pub(crate) fn start(
    store: &Store,
    project_id: &str,
    name: &str,
    service_ids: &[String],
    base: Option<String>,
    task_id: Option<&str>,
    agent: AgentKind,
    member_id: Option<String>,
    origin: sessions::SessionOrigin,
) -> Result<(SessionGroup, Vec<Session>)> {
    let (roots, _) = sessions::roots_of(store, project_id)?;
    let project_path = project_path(store, project_id)?;
    let picks: Vec<Pick> = service_ids
        .iter()
        .filter_map(|id| roots.iter().find(|r| r.service_id.as_deref() == Some(id)))
        .map(|root| Pick {
            root,
            // A lead at the project's folder gives its own branch, which the other repositories may not have: they
            // start from their default one.
            base: base.clone().filter(|b| resolves(&root.path, b)),
        })
        .collect();
    let id = Uuid::new_v4().to_string();
    let made = make(
        &groups_root(&project_path),
        Some(project_path.as_path()),
        name,
        &picks,
        &id,
    )?;
    let group = SessionGroup {
        id,
        name: name.to_owned(),
        path: made.path.to_string_lossy().into_owned(),
        branch: made.branch,
        created_at: now(),
        task_id: task_id.map(str::to_owned),
        agent: Some(agent),
        member_id,
        goal: None,
        focus: made.members.first().and_then(|m| m.service_id.clone()),
        origin,
    };
    let members: Vec<Session> = made.members.into_iter().map(|m| Session { origin, ..m }).collect();
    store.write(|d| {
        let project = find(d, project_id)?;
        project.sessions.extend(members.iter().cloned());
        project.session_groups.push(group.clone());
        Ok(())
    })?;
    for member in &members {
        isolate(store, &member.path);
    }
    relink(store, project_id, &group.id);
    Ok((group, members))
}

fn project_path(store: &Store, project_id: &str) -> Result<PathBuf> {
    store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).map(|p| p.path.clone()))
        .ok_or_else(crate::projects::not_found)?
        .map(PathBuf::from)
        .ok_or_else(|| "Choose the project's folder first.".to_owned())
}

fn group_of(store: &Store, project_id: &str, path: &str) -> Result<(SessionGroup, Vec<Session>)> {
    store
        .read(|d| {
            let project = d.projects.iter().find(|p| p.id == project_id)?;
            let group = project.session_groups.iter().find(|g| g.path == path)?;
            Some((
                group.clone(),
                members_of(project, &group.id).into_iter().cloned().collect(),
            ))
        })
        .ok_or_else(|| "This multi-repo session is not in AVA anymore.".to_owned())
}

/// Whether `path` is one of the project's groups.
pub(crate) fn is_group(store: &Store, project_id: &str, path: &str) -> bool {
    store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .is_some_and(|p| p.session_groups.iter().any(|g| g.path == path))
    })
}

/// Removes a group: every member's worktree (and its branch when `delete_branch`), then its folder. A member that
/// cannot be removed stays with its group, and the error says which and why.
pub(crate) async fn remove(
    app: &tauri::AppHandle,
    store: &Store,
    project_id: &str,
    path: &str,
    delete_branch: bool,
) -> Result<()> {
    let (roots, _) = sessions::roots_of(store, project_id)?;
    let (group, members) = group_of(store, project_id, path)?;
    let handle = app.clone();
    let removal = crate::github::blocking(move || {
        crate::design::forget_folder(&handle, Path::new(&group.path));
        for member in &members {
            crate::design::forget_folder(&handle, Path::new(&member.path));
        }
        // The links go first, so nothing removing a folder follows one into a library; an editable install is undone
        // where its consumer stays and its library went.
        let pairs = session_links::detect(&link_members(&group, &members));
        let (node, python): (Vec<_>, Vec<_>) = pairs.into_iter().partition(|p| p.kind == session_links::LinkKind::Node);
        session_links::undo(&node);
        let removal = remove_members(&roots, Path::new(&group.path), &members, delete_branch);
        let orphans: Vec<_> = python
            .into_iter()
            .filter(|p| p.consumer_root.exists() && !p.library_root.exists())
            .collect();
        session_links::undo(&orphans);
        Ok(removal)
    })
    .await?;
    let group_path = path.to_owned();
    let failed = removal.failed.clone();
    store.write(|d| {
        let project = find(d, project_id)?;
        project.sessions.retain(|s| !removal.removed.contains(&s.path));
        if failed.is_empty() {
            project.session_groups.retain(|g| g.path != group_path);
            if project.workspace.as_deref() == Some(group_path.as_str()) {
                project.workspace = None;
            }
        }
        Ok(())
    })?;
    changed(app, store, project_id);
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "Some repositories stay in the session: {}",
            failed
                .iter()
                .map(|(name, why)| format!("{name} ({why})"))
                .collect::<Vec<_>>()
                .join("; ")
        ))
    }
}

/// Adds a repository of the project to a running multi-repo session: a worktree on its branch, in its folder.
#[tauri::command]
pub async fn add_session_repo(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    path: String,
    service_id: String,
    base: Option<String>,
) -> Result<()> {
    let (roots, _) = sessions::roots_of(&store, &project_id)?;
    let project_path = project_path(&store, &project_id)?;
    let (group, members) = group_of(&store, &project_id, &path)?;
    if members
        .iter()
        .any(|m| m.service_id.as_deref() == Some(service_id.as_str()))
    {
        return Err("This repository is in the session already.".into());
    }
    let root = roots
        .iter()
        .find(|r| r.service_id.as_deref() == Some(service_id.as_str()))
        .cloned()
        .ok_or("This repository is not on this Mac yet: clone it first.")?;
    let group_id = group.id.clone();
    let made =
        crate::github::blocking(move || grow(&group, &root, Some(project_path.as_path()), base.as_deref())).await?;
    store.write(|d| {
        find(d, &project_id)?.sessions.push(made);
        Ok(())
    })?;
    // Every member's `.env.ava` names the others' ports: the new one's too.
    reisolate(&store, &project_id, &group_id);
    relink(&store, &project_id, &group_id);
    changed(&app, &store, &project_id);
    Ok(())
}

/// Drops a repository from a multi-repo session: its worktree, and its branch when `delete_branch`. The group stays,
/// even with one repository left.
#[tauri::command]
pub async fn remove_session_repo(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    path: String,
    member: String,
    delete_branch: bool,
) -> Result<()> {
    let (roots, _) = sessions::roots_of(&store, &project_id)?;
    let (group, members) = group_of(&store, &project_id, &path)?;
    let gone = members
        .into_iter()
        .find(|m| m.path == member)
        .ok_or("This repository is not in the session.")?;
    if store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .is_some_and(|p| members_of(p, &group.id).len() < 2)
    }) {
        return Err("A session keeps one repository at least: remove the session instead.".into());
    }
    let target = gone.path.clone();
    let folder = group.path.clone();
    let handle = app.clone();
    // The links of the library that goes, in the members that stay: undone once it is gone.
    let orphans: Vec<session_links::Pair> =
        session_links::detect(&link_members(&group, &members_now(&store, &project_id, &group.id)))
            .into_iter()
            .filter(|p| p.library_root == Path::new(&gone.path) && p.consumer_root != Path::new(&gone.path))
            .collect();
    crate::github::blocking(move || {
        crate::design::forget_folder(&handle, Path::new(&target));
        match sessions::owner_of(&roots, &target).map(|(root, _)| root) {
            Ok(root) => remove_worktree(&root, &target, delete_branch)?,
            // Not a worktree anymore: only its folder may be left.
            Err(_) if !Path::new(&target).exists() => {}
            Err(e) => return Err(e),
        }
        // `libs/core` gone leaves `libs` empty: it goes too.
        let mut dir = Path::new(&target).parent();
        while let Some(d) = dir.filter(|d| *d != Path::new(&folder) && d.starts_with(&folder)) {
            if std::fs::remove_dir(d).is_err() {
                break;
            }
            dir = d.parent();
        }
        session_links::undo(&orphans);
        Ok(())
    })
    .await?;
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.sessions.retain(|s| s.path != gone.path);
        if let Some(g) = project.session_groups.iter_mut().find(|g| g.id == group.id)
            && g.focus.is_some()
            && g.focus == gone.service_id
        {
            g.focus = None;
        }
        Ok(())
    })?;
    reisolate(&store, &project_id, &group.id);
    relink(&store, &project_id, &group.id);
    changed(&app, &store, &project_id);
    Ok(())
}

/// Tells the UI the project changed: Source control's repository switcher lists the group's members from it.
fn changed(app: &tauri::AppHandle, store: &Store, project_id: &str) {
    use tauri::Emitter;
    if let Some(project) = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned()) {
        let _ = app.emit("project-changed", &project);
    }
}

/// Writes every member's `.env.ava` again, after the group grew or shrank.
fn reisolate(store: &Store, project_id: &str, group_id: &str) {
    let paths: Vec<String> = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| members_of(p, group_id).into_iter().map(|m| m.path.clone()).collect())
            .unwrap_or_default()
    });
    for path in &paths {
        isolate(store, path);
    }
}

/// The group's members as linking sees them: their folder in the group and their worktree, the ones still there.
fn link_members(group: &SessionGroup, members: &[Session]) -> Vec<session_links::Member> {
    members
        .iter()
        .filter(|m| m.group_id.as_deref() == Some(group.id.as_str()) && Path::new(&m.path).is_dir())
        .map(|m| session_links::Member {
            folder: Path::new(&m.path)
                .strip_prefix(&group.path)
                .map_or_else(|_| m.name.clone(), |rel| rel.to_string_lossy().replace('\\', "/")),
            path: PathBuf::from(&m.path),
        })
        .collect()
}

/// Links the group's libraries into the members that use them, and says where each stands (session_links.rs).
/// `sessions` holds its members, among others.
pub(crate) fn link(group: &SessionGroup, sessions: &[Session]) -> Vec<session_links::LinkView> {
    session_links::reconcile(Path::new(&group.path), &group.branch, &link_members(group, sessions))
}

fn members_now(store: &Store, project_id: &str, group_id: &str) -> Vec<Session> {
    store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| members_of(p, group_id).into_iter().cloned().collect())
            .unwrap_or_default()
    })
}

/// Links the stored group's libraries again, after it was made, grew or shrank.
fn relink(store: &Store, project_id: &str, group_id: &str) {
    let group = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)?
            .session_groups
            .iter()
            .find(|g| g.id == group_id)
            .cloned()
    });
    if let Some(group) = group {
        link(&group, &members_now(store, project_id, group_id));
    }
}

fn isolate(store: &Store, path: &str) {
    use crate::logging::LogErr;
    crate::isolation::prepare(store, path).log_err(format!("could not isolate the session {path}"));
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::repos::tests::git as run;

    /// A temp folder of small repositories, each with a local bare remote: one library and two consumers.
    pub(crate) struct Sample {
        pub dir: PathBuf,
        pub roots: Vec<RepoRoot>,
    }

    impl Sample {
        pub(crate) fn new() -> Self {
            let tmp = std::fs::canonicalize(std::env::temp_dir()).unwrap();
            let dir = tmp.join(format!("ava-groups-{}", Uuid::new_v4()));
            let mut roots = Vec::new();
            for (id, rel) in [("core", "libs/core"), ("api", "api"), ("web", "web")] {
                let bare = dir.join("remotes").join(format!("{id}.git"));
                std::fs::create_dir_all(&bare).unwrap();
                run(&bare, &["init", "--quiet", "--bare", "-b", "main"]);
                let repo = dir.join("work").join(rel);
                std::fs::create_dir_all(&repo).unwrap();
                run(&repo, &["init", "--quiet", "-b", "main"]);
                std::fs::write(repo.join("README.md"), format!("# {id}\n")).unwrap();
                run(&repo, &["add", "."]);
                run(
                    &repo,
                    &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"],
                );
                run(&repo, &["remote", "add", "origin", &bare.to_string_lossy()]);
                run(&repo, &["push", "--quiet", "-u", "origin", "main"]);
                run(&repo, &["remote", "set-head", "origin", "main"]);
                roots.push(RepoRoot {
                    service_id: Some(id.into()),
                    name: id.into(),
                    path: repo,
                });
            }
            Self { dir, roots }
        }

        pub(crate) fn work(&self) -> PathBuf {
            self.dir.join("work")
        }

        pub(crate) fn parent(&self) -> PathBuf {
            self.dir.join("sessions").join("work")
        }

        pub(crate) fn picks(&self, ids: &[&str]) -> Vec<Pick<'_>> {
            ids.iter()
                .map(|id| Pick {
                    root: self
                        .roots
                        .iter()
                        .find(|r| r.service_id.as_deref() == Some(*id))
                        .unwrap(),
                    base: None,
                })
                .collect()
        }
    }

    impl Drop for Sample {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn group(made: &Made) -> SessionGroup {
        SessionGroup {
            id: "g".into(),
            name: "Shared auth".into(),
            path: made.path.to_string_lossy().into_owned(),
            branch: made.branch.clone(),
            created_at: 1,
            task_id: Some("t".into()),
            agent: Some(AgentKind::Claude),
            member_id: None,
            goal: None,
            focus: None,
            origin: sessions::SessionOrigin::Delegation,
        }
    }

    #[test]
    fn makes_a_group_of_worktrees_in_one_folder() {
        let sample = Sample::new();
        let work = sample.work();
        std::fs::write(work.join(MCP_FILE), r#"{"mcpServers":{}}"#).unwrap();
        let made = make(
            &sample.parent(),
            Some(work.as_path()),
            "Shared auth",
            &sample.picks(&["core", "api"]),
            "g",
        )
        .unwrap();
        assert_eq!(made.branch, "shared-auth");
        assert_eq!(made.path, sample.parent().join("shared-auth"));
        // The grouped layout is kept: libs/core.
        let names: Vec<&str> = made.members.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["libs/core", "api"]);
        for m in &made.members {
            assert_eq!(
                sessions::current_branch(Path::new(&m.path)).as_deref(),
                Some("shared-auth")
            );
            assert_eq!(m.base, "main");
            assert_eq!(m.group_id.as_deref(), Some("g"));
        }
        // The folder is no repository, and its agent gets the project's MCP servers.
        assert!(!made.path.join(".git").exists());
        assert!(made.path.join(MCP_FILE).is_file());
        // The name is taken in one repository: both move on to -2.
        run(&sample.roots[2].path, &["branch", "other-work"]);
        let again = make(
            &sample.parent(),
            Some(work.as_path()),
            "Other work",
            &sample.picks(&["api", "web"]),
            "h",
        )
        .unwrap();
        assert_eq!(again.branch, "other-work-2");
        // A lead's branch is a child's base only where it is.
        assert!(resolves(&sample.roots[0].path, "shared-auth"));
        assert!(!resolves(&sample.roots[2].path, "shared-auth"));
    }

    #[test]
    fn a_failure_leaves_nothing_behind() {
        let sample = Sample::new();
        let work = sample.work();
        let mut picks = sample.picks(&["core", "api"]);
        picks[1].base = Some("no-such-branch".into());
        let err = make(&sample.parent(), Some(work.as_path()), "Broken", &picks, "g").unwrap_err();
        assert!(err.starts_with("api:"), "{err}");
        assert!(!sample.parent().join("broken").exists());
        assert!(!sessions::branch_exists(&sample.roots[0].path, "broken"));
        assert_eq!(sessions::worktrees(&sample.roots[0].path).unwrap().len(), 1);
        // A repository without a commit is refused before anything is made.
        let empty = sample.dir.join("work/empty");
        std::fs::create_dir_all(&empty).unwrap();
        run(&empty, &["init", "--quiet", "-b", "main"]);
        let root = RepoRoot {
            service_id: Some("empty".into()),
            name: "empty".into(),
            path: empty,
        };
        let picks = [
            Pick {
                root: &sample.roots[0],
                base: None,
            },
            Pick {
                root: &root,
                base: None,
            },
        ];
        assert!(
            make(&sample.parent(), Some(work.as_path()), "x", &picks, "g")
                .unwrap_err()
                .contains("first commit")
        );
        assert!(!sample.parent().join("x").exists());
    }

    #[test]
    fn lists_a_group_as_one_session() {
        let sample = Sample::new();
        let work = sample.work();
        let made = make(
            &sample.parent(),
            Some(work.as_path()),
            "Shared auth",
            &sample.picks(&["core", "api"]),
            "g",
        )
        .unwrap();
        let g = group(&made);
        // A change in one, a commit in the other.
        std::fs::write(Path::new(&made.members[0].path).join("new.txt"), "x").unwrap();
        run(
            Path::new(&made.members[1].path),
            &[
                "-c",
                "user.name=t",
                "-c",
                "user.email=t@t",
                "commit",
                "--allow-empty",
                "-qm",
                "api work",
            ],
        );
        let mut views = Vec::new();
        for root in &sample.roots {
            let (overview, _) = sessions::read(
                &root.path,
                &sample.parent(),
                made.members.clone(),
                &[sample.dir.join("sessions")],
            );
            views.extend(overview.sessions);
        }
        let listed = gather(views, std::slice::from_ref(&g));
        assert_eq!(listed.len(), 1);
        let tile = &listed[0];
        assert_eq!(tile.path, g.path);
        assert_eq!(tile.members.len(), 2);
        assert_eq!((tile.changes, tile.ahead, tile.behind), (1, 1, 0));
        assert_eq!(tile.task_id.as_deref(), Some("t"));
        // Who started it, and its newest change on disk: the one member with a change.
        assert_eq!(tile.origin, sessions::SessionOrigin::Delegation);
        assert!(tile.touched_at.is_some());
        assert_eq!(tile.touched_at, tile.members.iter().filter_map(|m| m.touched_at).max());
        assert_eq!(tile.state, MergeState::Active);
        assert_eq!(tile.last_commit.as_ref().map(|c| c.subject.as_str()), Some("api work"));
        // Merged only when every member is.
        let mut merged = tile.members.clone();
        merged[0].state = MergeState::Merged;
        assert_eq!(aggregate(&g, merged.clone()).state, MergeState::Active);
        merged[1].state = MergeState::Merged;
        assert_eq!(aggregate(&g, merged).state, MergeState::Merged);
        // Kept while its folder and a member are.
        assert_eq!(kept(std::slice::from_ref(&g), &made.members), ["g"]);
        assert!(kept(std::slice::from_ref(&g), &[]).is_empty());
    }

    #[test]
    fn grows_shrinks_and_removes() {
        let sample = Sample::new();
        let work = sample.work();
        let made = make(
            &sample.parent(),
            Some(work.as_path()),
            "Shared auth",
            &sample.picks(&["core", "api"]),
            "g",
        )
        .unwrap();
        let g = group(&made);
        // Grow: the web app joins on the same branch.
        let web = grow(&g, &sample.roots[2], Some(work.as_path()), None).unwrap();
        assert_eq!(web.name, "web");
        assert_eq!(
            sessions::current_branch(Path::new(&web.path)).as_deref(),
            Some("shared-auth")
        );
        assert!(
            grow(&g, &sample.roots[2], Some(work.as_path()), None).is_err(),
            "only once"
        );
        // Shrink: the API leaves, its branch with it.
        remove_worktree(&sample.roots[1].path, &made.members[1].path, true).unwrap();
        assert!(!Path::new(&made.members[1].path).exists());
        assert!(!sessions::branch_exists(&sample.roots[1].path, "shared-auth"));
        // Remove: every member, then the folder; the branches stay unless asked.
        let members = vec![made.members[0].clone(), web];
        let removal = remove_members(&sample.roots, &made.path, &members, false);
        assert!(removal.failed.is_empty(), "{:?}", removal.failed);
        assert_eq!(removal.removed.len(), 2);
        assert!(!made.path.exists());
        assert!(sessions::branch_exists(&sample.roots[0].path, "shared-auth"));
    }

    #[test]
    fn a_member_that_cannot_go_keeps_its_group() {
        let sample = Sample::new();
        let work = sample.work();
        let made = make(
            &sample.parent(),
            Some(work.as_path()),
            "Locked",
            &sample.picks(&["core", "api"]),
            "g",
        )
        .unwrap();
        // A locked worktree refuses `git worktree remove --force` (it takes two).
        run(&sample.roots[1].path, &["worktree", "lock", &made.members[1].path]);
        let removal = remove_members(&sample.roots, &made.path, &made.members, true);
        assert_eq!(removal.removed, [made.members[0].path.clone()]);
        assert_eq!(removal.failed.len(), 1);
        assert_eq!(removal.failed[0].0, "api");
        assert!(made.path.exists() && Path::new(&made.members[1].path).exists());
    }

    #[test]
    fn finds_the_session_of_a_branch_by_repository() {
        let mut project: Project = serde_json::from_str(r#"{"id":"p","name":"Halden","createdAt":1}"#).unwrap();
        project.services = vec![
            crate::repos::tests::service("core", "halden/core"),
            crate::repos::tests::service("api", "halden/api"),
        ];
        let member = |id: &str, service: &str| Session {
            id: id.into(),
            name: service.into(),
            path: format!("/s/shared/{service}"),
            branch: "shared".into(),
            base: "main".into(),
            created_at: 0,
            task_id: None,
            agent: None,
            member_id: None,
            service_id: Some(service.into()),
            slot: None,
            goal: None,
            group_id: Some("g".into()),
            origin: sessions::SessionOrigin::default(),
        };
        project.sessions = vec![member("a", "core"), member("b", "api")];
        project.session_groups = vec![SessionGroup {
            id: "g".into(),
            name: "Shared".into(),
            path: "/s/shared".into(),
            branch: "shared".into(),
            created_at: 0,
            task_id: Some("t".into()),
            agent: Some(AgentKind::Codex),
            member_id: None,
            goal: None,
            focus: Some("api".into()),
            origin: sessions::SessionOrigin::default(),
        }];
        let found = on_branch(&project, "shared", Some("Halden/API")).unwrap();
        assert_eq!(found.folder, "/s/shared");
        assert_eq!(found.service_id.as_deref(), Some("api"));
        assert_eq!(found.task_id.as_deref(), Some("t"));
        assert_eq!(found.agent, Some(AgentKind::Codex));
        assert!(on_branch(&project, "other", None).is_none());
        // Lookups by folder see the group, not its members.
        let places = places(&project);
        assert_eq!(places.len(), 1);
        assert_eq!(places[0].path, "/s/shared");
        assert!(group_at(&project, Path::new("/s/shared/core/src")).is_some());
        assert!(group_at(&project, Path::new("/s/sharedx")).is_none());
        assert_eq!(
            member_folder(Path::new("/w/libs/core"), Some(Path::new("/w"))),
            "libs/core"
        );
        assert_eq!(member_folder(Path::new("/elsewhere/api"), Some(Path::new("/w"))), "api");
    }
}
