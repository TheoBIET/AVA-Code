//! The app's data: one JSON file in the app data dir, loaded at start and rewritten after every change.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::agents::{ActiveAccounts, AgentAccount};
use crate::github;
use crate::manifest::{Manifest, Workspace};
use crate::profile::Profile;
use crate::repo::Repo;
use crate::tasks::Task;

/// What a file holds beyond the fields of the struct reading it.
pub type Unknown = serde_json::Map<String, serde_json::Value>;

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
    /// The companion: its AVA and the time spent together.
    #[serde(default)]
    pub companion: crate::companion::Companion,
    /// The integrations connected for every project; each project has its own as well.
    #[serde(default)]
    pub integrations: Vec<crate::integrations::Integration>,
    /// Claude Code's user-scope servers that older versions wrote for global integrations are taken out.
    #[serde(default)]
    pub claude_servers_migrated: bool,
    /// Automations: a trigger and a headless run. Kept here rather than in their project, which a shared board sends
    /// to the team: they run on this Mac only. Global ones (Home's) have no project.
    #[serde(default)]
    pub automations: Vec<crate::automations::Automation>,
    /// Headless runs of an agent, oldest first: the latest few of each project and of Home are kept.
    #[serde(default)]
    pub runs: Vec<crate::runs::Run>,
    /// Work an agent handed to a child agent with a brief (delegations.rs), oldest first.
    #[serde(default)]
    pub delegations: Vec<crate::delegations::Delegation>,
    /// Home's chat: the conversations with the lead, the user's agent across every project.
    #[serde(default)]
    pub home_chats: Vec<crate::home_chat::HomeChat>,
    /// The built-in automations AVA made once (`consolidation`): a deleted one is not made again.
    #[serde(default)]
    pub builtins_made: Vec<String>,
    /// The "needs you" inbox: what the user snoozed or dismissed. Its items are derived (`inbox.rs`).
    #[serde(default)]
    pub inbox: crate::inbox::InboxState,
    /// The pull requests the CI loop watches and their checks (`ci.rs`): this Mac's, not the shared boards'.
    #[serde(default)]
    pub ci: crate::ci::CiState,
    /// What the forge said of the tasks' pull requests after their merge, for the workflow rules (`forge.rs`): this
    /// Mac's, not the shared boards'.
    #[serde(default)]
    pub forge: crate::forge::ForgeState,
    /// The stdio MCP servers each project shares between its sessions (`mcp_share.rs`), by project id: this Mac's.
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub mcp_shared: std::collections::HashMap<String, Vec<String>>,
    /// The Code tab's breakpoints, by project id (`dap_config.rs`): this Mac's, not the shared boards'.
    #[serde(default)]
    pub breakpoints: std::collections::BTreeMap<String, Vec<crate::dap_config::Breakpoint>>,
    /// The exceptions the debugger stops on: the filters turned on, by project id then adapter (`node`, `python`); none
    /// for an adapter whose defaults were never changed.
    #[serde(default)]
    pub exception_breakpoints: std::collections::BTreeMap<String, crate::dap_config::ExceptionFilters>,
    /// The asks agents put to the user (`asks/`), open and settled: this Mac's, not the shared boards'. Read leniently:
    /// an ask a newer AVA wrote in a shape this one cannot read is left out, never a reason not to load.
    #[serde(default, deserialize_with = "crate::asks::model::lenient")]
    pub asks: Vec<crate::asks::model::Ask>,
    /// The agents stopped by a usage limit, and the ones that resume when it resets (`limit_resume.rs`): this Mac's.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub limit_stops: Vec<crate::limit_resume::LimitStop>,
    /// Fields this build does not know, written by a newer AVA or another branch's: kept as they are, so saving
    /// never drops them.
    #[serde(flatten)]
    pub extra: Unknown,
}

/// The user's settings. No secrets: GitHub tokens come from the GitHub CLI when needed.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub github: Option<github::Account>,
    /// GitLab accounts linked through the GitLab CLI, one per host (gitlab.com, self-hosted instances).
    #[serde(default)]
    pub gitlab: Vec<crate::gitlab::Account>,
    /// Coding agent accounts added in Ava; the default ones are not stored.
    #[serde(default)]
    pub agent_accounts: Vec<AgentAccount>,
    #[serde(default)]
    pub active_agents: ActiveAccounts,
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
    /// Fields this build does not know, written by a newer AVA or another branch's: kept as they are, so saving
    /// never drops them.
    #[serde(flatten)]
    pub extra: Unknown,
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
    /// The board's columns, in order (`workflow.rs`); empty for the default eight, and then not written.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workflow: Vec<crate::workflow::Column>,
    /// Its own properties of tasks and services, Notion-style (`properties.rs`); none written when it has none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub properties: Vec<crate::properties::Property>,
    /// Its sprints, when it uses them (`sprints.rs`); nothing written for a project that never turned them on.
    #[serde(default, skip_serializing_if = "crate::sprints::Sprints::is_unused")]
    pub sprints: crate::sprints::Sprints,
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
    /// Its multi-repo sessions: a worktree per repository, on one branch, in one folder (session_groups.rs). Their
    /// worktrees are in `sessions`, with the group's id.
    #[serde(default)]
    pub session_groups: Vec<crate::session_groups::SessionGroup>,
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
    /// The add-ons it has: views beyond its core ones (Railway, Design, Memory…), added from the views' gallery and
    /// removed there, their data kept. `None` is a project from before add-ons, which keeps the views it showed.
    #[serde(default)]
    pub addons: Option<Vec<String>>,
    /// How the Design view starts the project's dev server; `None` guesses it from the project's scripts.
    #[serde(default)]
    pub design_server: Option<crate::design::server::DesignServerConfig>,
    /// Its Overview's pages, for a project without a folder: one with a folder keeps them in it, as
    /// `.ava/pages/<slug>.yaml` (pages.rs).
    #[serde(default)]
    pub pages: Vec<crate::pages::Page>,
    /// The single metrics source of older files: moved into `sources` when the file is read (datasources.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics: Option<crate::metrics::MetricsSource>,
    /// Where its pages' monitoring blocks read: Prometheus APIs, PostgreSQL databases, Grafana instances
    /// (datasources.rs). Their tokens and passwords are kept with the integrations' keys, not here.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<crate::datasources::DataSource>,
    /// Fields this build does not know, written by a newer AVA or another branch's: kept as they are, so saving
    /// never drops them.
    #[serde(flatten)]
    pub extra: Unknown,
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

/// A GitHub organization or user account, or a GitLab group, a project follows. Nothing comes in on its own: its
/// repositories are offered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgLink {
    /// `github` or `gitlab`.
    pub provider: String,
    /// The GitLab instance (`gitlab.com` or a self-hosted one); `None` for GitHub.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// The GitHub account's login, or the GitLab group's full path (`acme/platform`).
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
    /// Where its clone sits below the project's folder when that folder is the parent of its repositories,
    /// `products/shop/web` say: the grouping folders are kept, and a missing clone is cloned back there.
    #[serde(default)]
    pub place: Option<String>,
    /// The URL its clone fetches from, as git has it: any host, or a path on this Mac. What a missing clone is cloned
    /// from, also when the repository is on no host AVA reads (`repo` is `None` then).
    #[serde(default)]
    pub remote: Option<String>,
    /// Its values of the project's properties (`properties.rs`), which its tasks read as their rollup.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub properties: crate::properties::Values,
    /// Fields this build does not know, written by a newer AVA or another branch's: kept as they are, so saving
    /// never drops them.
    #[serde(flatten)]
    pub extra: Unknown,
}

/// An icon picked like in Notion, for a service or a project: a technology's logo, an emoji, a plain symbol, or an
/// uploaded picture.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceIcon {
    /// `tech` (a Simple Icons slug), `emoji`, `symbol` (a `@getnothing/icons` name, or a Lucide one picked before), or
    /// `image` (a `data:image/…` URL, a small square the UI made from the picked file).
    pub kind: String,
    pub value: String,
    /// `#rrggbb`; `None` keeps the logo's own colour, or the text colour for a symbol.
    #[serde(default)]
    pub color: Option<String>,
}

pub struct Store {
    path: PathBuf,
    data: Mutex<Data>,
    /// The file as this instance last read or wrote it. Another AVA on the same file (the installed app and a dev
    /// build) changes it: the data are read again before the next read or write, so neither overwrites the other.
    seen: Mutex<Option<Stamp>>,
    /// Bumped after every save and every reload: a loop can tell that nothing changed since its last pass.
    generation: AtomicU64,
    /// The day (`YYYY-MM-DD`) of the newest backup.
    backed_up: Mutex<String>,
    /// The file could not be read at launch and came back from a backup (or started empty): older than what other
    /// files say of it, such as the shared boards' mirrors.
    restored: bool,
    /// Woken after every save and reload, for a loop that waits on changes (the automations' scheduler).
    changed: Condvar,
    changed_lock: Mutex<()>,
}

/// What tells two versions of the file apart without reading it: a save renames a new file over it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
    inode: u64,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let meta = fs::metadata(path).ok()?;
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(&meta);
    // Windows has no inode at hand: the creation time changes as well when a new file is renamed over it.
    #[cfg(not(unix))]
    let inode = meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64);
    Some(Stamp {
        len: meta.len(),
        modified: meta.modified().ok(),
        inode,
    })
}

/// Backups kept, one a day: the newest week.
const BACKUPS: usize = 7;

/// Brings data read from an older file up to date.
fn prepare(data: &mut Data) {
    crate::tasks::migrate(data);
    // A project's single metrics source becomes the first of its data sources.
    crate::datasources::migrate(data);
    // Global bots are on in every project; older files had them join one by one.
    crate::bots::join_globals(data);
    // Face is a bot's default avatar: older bots without one get theirs, drawn from their id.
    crate::bots::backfill_avatars(data);
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

impl Store {
    /// Loads `path`, or starts empty when it does not exist yet. A file that is not JSON anymore (cut short, garbled) is
    /// kept aside and the newest backup that reads is loaded instead; a file a newer AVA wrote in a shape this one
    /// cannot read stops it, rather than losing what it holds.
    pub fn open(path: PathBuf) -> io::Result<Self> {
        let mut restored = false;
        let mut data = match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(data) => data,
                Err(err) if err.is_syntax() || err.is_eof() => {
                    restored = true;
                    recover(&path, &err)?
                }
                Err(err) => return Err(io::Error::other(err)),
            },
            Err(err) if err.kind() == io::ErrorKind::NotFound => Data::default(),
            Err(err) => return Err(err),
        };
        prepare(&mut data);
        let store = Self {
            seen: Mutex::new(stamp(&path)),
            path,
            data: Mutex::new(data),
            generation: AtomicU64::new(0),
            backed_up: Mutex::new(String::new()),
            restored,
            changed: Condvar::new(),
            changed_lock: Mutex::new(()),
        };
        store.back_up();
        Ok(store)
    }

    /// The app data folder the file is in.
    pub fn dir(&self) -> PathBuf {
        self.path.parent().map(PathBuf::from).unwrap_or_default()
    }

    /// The file came back from a backup at launch.
    pub fn restored(&self) -> bool {
        self.restored
    }

    /// Changes with every save and reload.
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    /// Waits until the data change from generation `seen`, or `timeout` passes: what a loop sleeps on instead of
    /// polling. Returns the generation now.
    pub fn wait_change(&self, seen: u64, timeout: std::time::Duration) -> u64 {
        let guard = self.changed_lock.lock().unwrap_or_else(|e| e.into_inner());
        let _ = self
            .changed
            .wait_timeout_while(guard, timeout, |_| self.generation() == seen);
        self.generation()
    }

    fn bump(&self) {
        self.generation.fetch_add(1, Ordering::Relaxed);
        let _guard = self.changed_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.changed.notify_all();
    }

    pub fn read<T>(&self, f: impl FnOnce(&Data) -> T) -> T {
        let mut data = self.data.lock().unwrap_or_else(|e| e.into_inner());
        self.refresh(&mut data);
        f(&data)
    }

    /// Runs `f` on the data and saves it when `f` succeeds.
    pub fn write<T>(&self, f: impl FnOnce(&mut Data) -> Result<T, String>) -> Result<T, String> {
        let mut data = self.data.lock().unwrap_or_else(|e| e.into_inner());
        self.refresh(&mut data);
        let out = f(&mut data)?;
        self.save(&data)
            .map_err(|e| format!("could not save {}: {e}", self.path.display()))?;
        *self.seen.lock().unwrap_or_else(|e| e.into_inner()) = stamp(&self.path);
        self.bump();
        Ok(out)
    }

    /// Reads the file again when another instance saved it since this one last did.
    fn refresh(&self, data: &mut Data) {
        let now = stamp(&self.path);
        let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
        if now.is_none() || now == *seen {
            return;
        }
        *seen = now;
        let read = fs::read(&self.path)
            .map_err(|e| e.to_string())
            .and_then(|bytes| serde_json::from_slice::<Data>(&bytes).map_err(|e| e.to_string()));
        match read {
            Ok(mut fresh) => {
                prepare(&mut fresh);
                *data = fresh;
                self.bump();
                eprintln!("ava: {} changed on disk, read again", self.path.display());
            }
            // Kept in memory: the next save writes it back whole.
            Err(err) => eprintln!(
                "ava: {} changed on disk but could not be read: {err}",
                self.path.display()
            ),
        }
    }

    /// Writes a temporary file, flushes it to the disk, then renames it: a crash never leaves half a file. Once a day
    /// the file as it was is copied to `backups/` first.
    fn save(&self, data: &Data) -> io::Result<()> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        self.back_up();
        let bytes = serde_json::to_vec_pretty(data).map_err(io::Error::other)?;
        let tmp = self.path.with_extension("json.tmp");
        let mut file = fs::File::create(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(tmp, &self.path)
    }

    /// Copies the file to `backups/ava-<day>.json` once a day, and keeps the newest week of them.
    fn back_up(&self) {
        let day = today();
        let mut last = self.backed_up.lock().unwrap_or_else(|e| e.into_inner());
        if *last == day || !self.path.exists() {
            return;
        }
        let dir = backups_dir(&self.path);
        let target = dir.join(format!("ava-{day}.json"));
        if !target.exists() {
            let copied = fs::create_dir_all(&dir).and_then(|()| fs::copy(&self.path, &target));
            if let Err(err) = copied {
                eprintln!("ava: could not back up {}: {err}", self.path.display());
                return;
            }
        }
        *last = day;
        for old in backups(&dir).into_iter().skip(BACKUPS) {
            let _ = fs::remove_file(old);
        }
    }
}

fn backups_dir(path: &Path) -> PathBuf {
    path.parent().unwrap_or(Path::new(".")).join("backups")
}

/// The backups in `dir`, newest first.
fn backups(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("ava-") && n.ends_with(".json"))
                })
                .collect()
        })
        .unwrap_or_default();
    found.sort();
    found.reverse();
    found
}

/// A file that is not JSON anymore: kept beside as `ava.json.corrupt-<time>`, and the newest backup that reads is
/// loaded instead (empty data when none does).
fn recover(path: &Path, err: &serde_json::Error) -> io::Result<Data> {
    let kept = path.with_extension(format!("json.corrupt-{}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
    fs::rename(path, &kept)?;
    eprintln!(
        "ava: {} could not be read ({err}); kept as {}",
        path.display(),
        kept.display()
    );
    for backup in backups(&backups_dir(path)) {
        if let Ok(data) = fs::read(&backup)
            .map_err(|_| ())
            .and_then(|b| serde_json::from_slice(&b).map_err(|_| ()))
        {
            eprintln!("ava: restored {}", backup.display());
            fs::copy(&backup, path)?;
            return Ok(data);
        }
    }
    eprintln!("ava: no backup could be read, starting empty");
    Ok(Data::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_old_project_without_a_design_server_loads() {
        let old = r#"{"id":"p","name":"Alpha","createdAt":1}"#;
        let project: Project = serde_json::from_str(old).unwrap();
        assert_eq!(project.design_server, None);
        let new = r#"{"id":"p","name":"A","createdAt":1,"designServer":{"command":"pnpm run dev"}}"#;
        let project: Project = serde_json::from_str(new).unwrap();
        assert_eq!(project.design_server.unwrap().command, "pnpm run dev");
    }

    #[test]
    fn a_project_from_before_add_ons_loads_without_a_choice() {
        let old = r#"{"id":"p","name":"Alpha","createdAt":1}"#;
        let project: Project = serde_json::from_str(old).unwrap();
        assert_eq!(project.addons, None);
        let new = r#"{"id":"p","name":"A","createdAt":1,"addons":["railway"]}"#;
        let project: Project = serde_json::from_str(new).unwrap();
        assert_eq!(project.addons, Some(vec!["railway".to_string()]));
    }

    #[test]
    fn saves_and_reloads() {
        let dir = std::env::temp_dir().join(format!("ava-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("ava.json");
        let store = Store::open(path.clone()).unwrap();
        store
            .write(|d| {
                d.projects.push(Project {
                    properties: Default::default(),
                    extra: Default::default(),
                    id: "p".into(),
                    name: "Alpha".into(),
                    description: String::new(),
                    created_at: 1,
                    services: vec![],
                    tasks: vec![],
                    workflow: Vec::new(),
                    sprints: Default::default(),
                    website: None,
                    icon: None,
                    logo: None,
                    path: None,
                    banner: None,
                    sessions: vec![],
                    session_groups: Vec::new(),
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
                    addons: None,
                    design_server: None,
                    pages: Vec::new(),
                    metrics: None,
                    sources: Vec::new(),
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

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir.join("ava.json")
    }

    #[test]
    fn keeps_fields_it_does_not_know() {
        let path = scratch();
        fs::write(
            &path,
            r#"{"future":1,"settings":{"newer":"x"},"projects":[{"id":"p","name":"A","createdAt":1,"later":[1,2],
                "tasks":[{"id":"t","title":"T","createdAt":1,"someday":true}]}]}"#,
        )
        .unwrap();
        let store = Store::open(path.clone()).unwrap();
        store
            .write(|d| {
                d.projects[0].name = "B".into();
                Ok(())
            })
            .unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved["future"], 1);
        assert_eq!(saved["settings"]["newer"], "x");
        assert_eq!(saved["projects"][0]["later"], serde_json::json!([1, 2]));
        assert_eq!(saved["projects"][0]["tasks"][0]["someday"], true);
        assert_eq!(saved["projects"][0]["name"], "B");
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn two_instances_do_not_overwrite_each_other() {
        let path = scratch();
        let one = Store::open(path.clone()).unwrap();
        let two = Store::open(path.clone()).unwrap();
        let project = |id: &str| -> Project {
            serde_json::from_value(serde_json::json!({"id": id, "name": id, "createdAt": 1})).unwrap()
        };
        let before = one.generation();
        one.write(|d| {
            d.projects.push(project("a"));
            Ok(())
        })
        .unwrap();
        assert!(one.generation() > before);
        two.write(|d| {
            d.projects.push(project("b"));
            Ok(())
        })
        .unwrap();
        let ids = |s: &Store| s.read(|d| d.projects.iter().map(|p| p.id.clone()).collect::<Vec<_>>());
        assert_eq!(ids(&one), ["a", "b"]);
        assert_eq!(ids(&Store::open(path.clone()).unwrap()), ["a", "b"]);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_garbled_file_comes_back_from_its_backup() {
        let path = scratch();
        let store = Store::open(path.clone()).unwrap();
        store
            .write(|d| {
                d.projects
                    .push(serde_json::from_str(r#"{"id":"p","name":"Kept","createdAt":1}"#).unwrap());
                Ok(())
            })
            .unwrap();
        drop(store);
        // The day's backup was taken before the file existed: take it now, as the next launch would.
        Store::open(path.clone()).unwrap();
        fs::write(&path, b"{\"projects\":[{\"id\"").unwrap();
        let store = Store::open(path.clone()).unwrap();
        assert_eq!(store.read(|d| d.projects[0].name.clone()), "Kept");
        let dir = path.parent().unwrap();
        assert!(
            fs::read_dir(dir)
                .unwrap()
                .flatten()
                .any(|e| e.file_name().to_string_lossy().contains("corrupt"))
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_of_another_shape_is_not_replaced() {
        let path = scratch();
        fs::write(&path, r#"{"projects":"not a list"}"#).unwrap();
        assert!(Store::open(path.clone()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"projects":"not a list"}"#);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
