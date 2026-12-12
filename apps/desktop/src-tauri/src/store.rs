//! The app's data: one JSON file in the app data dir, loaded at start and rewritten after every change.

use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::agents::{ActiveAccounts, AgentAccount};
use crate::github;
use crate::manifest::{Manifest, Workspace};
use crate::profile::Profile;
use crate::repo::Repo;
use crate::status::KeepAwake;
use crate::tasks::Task;

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Data {
    #[serde(default)]
    pub projects: Vec<Project>,
    /// The projects rail as arranged: projects and folders of projects, in order (Discord-like).
    #[serde(default)]
    pub rail: Vec<crate::rail::RailEntry>,
    #[serde(default)]
    pub settings: Settings,
    /// The global bots and every project's messages.
    #[serde(default)]
    pub workforce: crate::bots::Workforce,
    /// The companion: its pet, the favourites agents draw theirs from, and the time spent together.
    #[serde(default)]
    pub companion: crate::pets::Companion,
    /// The integrations connected for every project; each project has its own as well.
    #[serde(default)]
    pub integrations: Vec<crate::integrations::Integration>,
    /// Hermes changes AVA could not make yet (it was stopped): made when AVA sees it running.
    #[serde(default)]
    pub hermes_pending: Vec<crate::integrations::hermes::Pending>,
    /// The Hermes installs already cleared of what older versions wrote for integrations.
    #[serde(default)]
    pub hermes_migrated: Vec<String>,
    /// The Hermes installs whose vault is writable and follows the current consolidation rules.
    #[serde(default)]
    pub hermes_vaults_refreshed: Vec<String>,
    /// Claude Code's user-scope servers that older versions wrote for global integrations are taken out.
    #[serde(default)]
    pub claude_servers_migrated: bool,
}

/// The user's settings. No secrets: GitHub tokens come from the GitHub CLI when needed.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub github: Option<github::Account>,
    /// Coding agent accounts added in Ava; the default ones are not stored.
    #[serde(default)]
    pub agent_accounts: Vec<AgentAccount>,
    #[serde(default)]
    pub active_agents: ActiveAccounts,
    /// Set when the user turns Claude quota tracking off; it is on by default.
    #[serde(default)]
    pub claude_quota_off: bool,
    #[serde(default)]
    pub keep_awake: KeepAwake,
    /// The user's page: its layout and the words shown in place of GitHub's.
    #[serde(default)]
    pub profile: Profile,
    /// Home's dashboard: its widgets and who arranged them.
    #[serde(default)]
    pub home: crate::profile::HomeLayout,
    /// Which boards agents may write to through the boards MCP server.
    #[serde(default)]
    pub board_access: crate::board::BoardAccess,
    /// Requests to join shared projects that their owners have not answered yet.
    #[serde(default)]
    pub pending_joins: Vec<crate::sync::PendingJoin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Milliseconds since the Unix epoch.
    pub created_at: u64,
    #[serde(default)]
    pub services: Vec<Service>,
    #[serde(default)]
    pub tasks: Vec<Task>,
    /// The project's website.
    #[serde(default)]
    pub website: Option<String>,
    /// The website's favicon, as a `data:` URL: the project's logo unless one is picked.
    #[serde(default)]
    pub icon: Option<String>,
    /// The logo picked for it (an emoji, a symbol in a colour, a picture); `None` shows the favicon.
    #[serde(default)]
    pub logo: Option<ServiceIcon>,
    /// The project's folder on this Mac, where its agents run and its skills are installed.
    #[serde(default)]
    pub path: Option<String>,
    /// The cover above its overview; `None` draws the default pattern.
    #[serde(default)]
    pub banner: Option<crate::cover::Banner>,
    /// Its sessions: git worktrees where agents work on a branch of their own.
    #[serde(default)]
    pub sessions: Vec<crate::sessions::Session>,
    /// The worktree the explorer, the Code tab and the terminals work in: the project's folder when `None`.
    #[serde(default)]
    pub workspace: Option<String>,
    /// Time spent on the project in AVA: day (`YYYY-MM-DD`, local) → seconds.
    #[serde(default)]
    pub time: std::collections::BTreeMap<String, u64>,
    /// The same time where it went, for the days the Code tab was used: day → language, file and branch → seconds.
    #[serde(default)]
    pub time_detail: std::collections::BTreeMap<String, crate::projects::TimeDetail>,
    /// Settings of this project only, over the user's (same keys as settings.json): its agent, its accounts…
    #[serde(default)]
    pub settings: std::collections::BTreeMap<String, serde_json::Value>,
    /// Saved views of the board.
    #[serde(default)]
    pub views: Vec<crate::tasks::TaskView>,
    /// What changed on the project itself, oldest first: its name, services and settings. The tasks keep their own.
    #[serde(default)]
    pub history: Vec<crate::tasks::Activity>,
    /// Its team: the bots working on it (global ones by reference, and its private ones).
    #[serde(default)]
    pub team: crate::bots::Team,
    /// The Railway project linked in Settings: its tab shows the environments, services and usage.
    #[serde(default)]
    pub railway_project_id: Option<String>,
    /// Its integrations: which services it has and the names of their keys, which live in the keychain.
    #[serde(default)]
    pub integrations: Vec<crate::integrations::Integration>,
    /// Services of its `.mcp.json` it was told to connect in AVA, and said no.
    #[serde(default)]
    pub dismissed_integrations: Vec<String>,
    /// The prefix of its task keys (`STO` in `STO-12`).
    #[serde(default)]
    pub key: String,
    /// The last task number given; numbers are never reused.
    #[serde(default)]
    pub task_seq: u32,
    /// Set for a shared project: its board lives on this sync server, with the team's.
    #[serde(default)]
    pub shared: Option<crate::sync::SharedLink>,
    /// The GitHub organization (or account) it follows: its repositories can be brought in as services.
    #[serde(default)]
    pub org: Option<OrgLink>,
    /// The service whose repository the one-repo views follow (Source control, the branch, Releases) in a project of
    /// several; `None` is the project's folder when it is a repository, else the first clone.
    #[serde(default)]
    pub repo_focus: Option<String>,
    /// Its folder holds the clones of its repositories (a project of several), rather than being one of them.
    #[serde(default)]
    pub parent_folder: bool,
    /// The Cloudflare zone picked in its Cloudflare tab; `None` matches one from its website.
    #[serde(default)]
    pub cloudflare_zone_id: Option<String>,
    /// The order of its views in the sidebar and the ones hidden; `None` is the default, which follows what the
    /// project has (Railway and Cloudflare show once it has one).
    #[serde(default)]
    pub tab_layout: Option<TabLayout>,
}

/// The views of a project (or of Home) as its user arranged them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabLayout {
    /// View ids, first to last.
    #[serde(default)]
    pub order: Vec<String>,
    /// View ids left out of the sidebar.
    #[serde(default)]
    pub hidden: Vec<String>,
}

/// A GitHub organization or user account a project follows. Nothing comes in on its own: its repositories are offered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgLink {
    /// `github`, the only one for now.
    pub provider: String,
    pub login: String,
    /// When it was followed, in milliseconds since the Unix epoch: repositories created after are suggested.
    #[serde(default)]
    pub linked_at: u64,
    /// Repositories (`owner/name`) the user chose not to add: never suggested again.
    #[serde(default)]
    pub dismissed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub repo: Option<Repo>,
    pub created_at: u64,
    /// The service it is part of: a package of that service's monorepo.
    #[serde(default)]
    pub parent_id: Option<String>,
    /// Its folder in the repository, for a package of a monorepo.
    #[serde(default)]
    pub path: Option<String>,
    /// What its manifest says: name, version, description, stack.
    #[serde(default)]
    pub manifest: Option<Manifest>,
    /// The packages, when its repository is a monorepo.
    #[serde(default)]
    pub workspace: Option<Workspace>,
    /// When the repository was last read, in milliseconds since the Unix epoch.
    #[serde(default)]
    pub inspected_at: Option<u64>,
    /// The icon chosen for it; `None` shows the one of its stack.
    #[serde(default)]
    pub icon: Option<ServiceIcon>,
    /// Its repository's clone on this Mac, found under the project's folder or cloned there.
    #[serde(default)]
    pub folder: Option<String>,
}

/// An icon picked like in Notion, for a service or a project: a technology's logo, an emoji, a plain symbol, or an
/// uploaded picture.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceIcon {
    /// `tech` (a Simple Icons slug), `emoji`, `symbol` (a Lucide icon name), or `image` (a `data:image/…` URL, a
    /// small square the UI made from the picked file).
    pub kind: String,
    pub value: String,
    /// `#rrggbb`; `None` keeps the logo's own colour, or the text colour for a symbol.
    #[serde(default)]
    pub color: Option<String>,
}

pub struct Store {
    path: PathBuf,
    data: Mutex<Data>,
}

impl Store {
    /// Loads `path`, or starts empty when it does not exist yet.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let mut data = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other)?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => Data::default(),
            Err(err) => return Err(err),
        };
        crate::tasks::migrate(&mut data);
        // Global bots are on in every project; older files had them join one by one.
        crate::bots::join_globals(&mut data);
        // Face is a bot's default avatar: older bots without one get theirs, drawn from their id.
        crate::bots::backfill_avatars(&mut data);
        Ok(Self {
            path,
            data: Mutex::new(data),
        })
    }

    /// The app data folder the file is in.
    pub fn dir(&self) -> PathBuf {
        self.path.parent().map(PathBuf::from).unwrap_or_default()
    }

    pub fn read<T>(&self, f: impl FnOnce(&Data) -> T) -> T {
        f(&self.data.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// Runs `f` on the data and saves it when `f` succeeds.
    pub fn write<T>(&self, f: impl FnOnce(&mut Data) -> Result<T, String>) -> Result<T, String> {
        let mut data = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let out = f(&mut data)?;
        self.save(&data)
            .map_err(|e| format!("could not save {}: {e}", self.path.display()))?;
        Ok(out)
    }

    /// Writes a temporary file then renames it, so a crash never leaves half a file.
    fn save(&self, data: &Data) -> io::Result<()> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(data).map_err(io::Error::other)?)?;
        fs::rename(tmp, &self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_reloads() {
        let dir = std::env::temp_dir().join(format!("ava-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("ava.json");
        let store = Store::open(path.clone()).unwrap();
        store
            .write(|d| {
                d.projects.push(Project {
                    id: "p".into(),
                    name: "Alpha".into(),
                    description: String::new(),
                    created_at: 1,
                    services: vec![],
                    tasks: vec![],
                    website: None,
                    icon: None,
                    logo: None,
                    path: None,
                    banner: None,
                    sessions: vec![],
                    workspace: None,
                    time: Default::default(),
                    time_detail: Default::default(),
                    shared: None,
                    settings: Default::default(),
                    views: vec![],
                    history: vec![],
                    team: Default::default(),
                    railway_project_id: None,
                    integrations: Vec::new(),
                    dismissed_integrations: Vec::new(),
                    key: String::new(),
                    task_seq: 0,
                    org: None,
                    repo_focus: None,
                    parent_folder: false,
                    cloudflare_zone_id: None,
                    tab_layout: None,
                });
                Ok(())
            })
            .unwrap();
        let reopened = Store::open(path).unwrap();
        assert_eq!(reopened.read(|d| d.projects[0].name.clone()), "Alpha");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn loads_files_missing_new_fields() {
        let data: Data = serde_json::from_str(r#"{"projects":[{"id":"p","name":"A","createdAt":1}]}"#).unwrap();
        assert!(data.projects[0].services.is_empty());
    }

    #[test]
    fn old_files_load_without_shared() {
        let data: Data =
            serde_json::from_str(r#"{"projects":[{"id":"p","name":"A","createdAt":1}],"settings":{}}"#).unwrap();
        assert!(data.projects[0].shared.is_none());
        assert!(data.settings.pending_joins.is_empty());
    }

    #[test]
    fn old_files_load_as_projects_of_one_repository() {
        let data: Data = serde_json::from_str(
            r#"{"projects":[{"id":"p","name":"A","createdAt":1,"path":"/dev/a",
                "services":[{"id":"s","name":"web","createdAt":1,"repo":{"provider":"github","url":"https://github.com/a/web","host":"github.com","path":"a/web"}}],
                "sessions":[{"id":"x","name":"Fix","path":"/s/fix","branch":"fix","base":"main","createdAt":1}]}]}"#,
        )
        .unwrap();
        let p = &data.projects[0];
        assert!(p.org.is_none() && p.repo_focus.is_none());
        assert!(p.services[0].folder.is_none());
        assert!(p.sessions[0].service_id.is_none());
        let org: Project = serde_json::from_str(
            r#"{"id":"p","name":"A","createdAt":1,"org":{"provider":"github","login":"halden"},"repoFocus":"s"}"#,
        )
        .unwrap();
        let link = org.org.unwrap();
        assert_eq!((link.login.as_str(), link.linked_at), ("halden", 0));
        assert!(link.dismissed.is_empty());
        assert_eq!(org.repo_focus.as_deref(), Some("s"));
    }
}
