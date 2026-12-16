//! Each session its own dev-server ports and its own database, so two agents can run the app side by side without
//! fighting over port 3000 or migrating the same database. A session gets a slot (stored on it, unique on this Mac);
//! the slot gives it a block of ports: `PORT`, `VITE_PORT`, then every other `*_PORT` the project's env files name
//! (database and cache ports stay: they point at shared servers). A local Postgres, MySQL or SQLite database (from
//! `DATABASE_URL` in `.env`, `.env.local` or `.env.example`, or a Postgres/MySQL service in docker-compose) gets a name
//! of its own. Written to `.env.ava` in the worktree (kept out of git through `.git/info/exclude`) and given as
//! variables to the session's terminals, chats and headless runs.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The first session's first port; a block of `BLOCK` ports per slot after it.
const BASE_PORT: u32 = 41_000;
const BLOCK: u32 = 20;
/// Slots stay under port 65 000.
const MAX_SLOT: u32 = (65_000 - BASE_PORT) / BLOCK - 1;
pub const FILE: &str = ".env.ava";
/// The env files read for port names and the database, in the order a value is taken.
const ENV_FILES: [&str; 4] = [".env.local", ".env", ".env.development", ".env.example"];
const COMPOSE_FILES: [&str; 4] = [
    "docker-compose.yml",
    "docker-compose.yaml",
    "compose.yml",
    "compose.yaml",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortVar {
    pub name: String,
    pub port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DbKind {
    Postgres,
    Mysql,
    Sqlite,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Database {
    pub kind: DbKind,
    /// The variable rewritten: `DATABASE_URL` mostly.
    pub variable: String,
    /// The session's own URL.
    pub url: String,
    /// The database's (or the file's) name in the session.
    pub name: String,
    /// The project's own name for it.
    pub original: String,
    /// Where it was found: `.env`, `docker-compose.yml`…
    pub source: String,
}

/// What a session runs with of its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Isolation {
    pub slot: u32,
    pub ports: Vec<PortVar>,
    pub database: Option<Database>,
    /// `.env.ava` in the worktree.
    pub file: String,
    /// Every variable, as written.
    pub env: Vec<(String, String)>,
}

// ---------------------------------------------------------------------------------------------------------------
// Pure parts

/// The lowest slot no other session holds.
pub(crate) fn free_slot(used: &[u32]) -> u32 {
    (0..=MAX_SLOT).find(|s| !used.contains(s)).unwrap_or(MAX_SLOT)
}

/// `KEY=value` lines of a dotenv file: `export`, quotes and comments taken off.
pub(crate) fn parse_env(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.starts_with('#') {
                return None;
            }
            let line = line.strip_prefix("export ").unwrap_or(line);
            let (key, value) = line.split_once('=')?;
            let key = key.trim();
            if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return None;
            }
            let value = value.trim();
            let value = if let Some(inner) = value.strip_prefix('"').and_then(|v| v.split_once('"')) {
                inner.0.to_owned()
            } else if let Some(inner) = value.strip_prefix('\'').and_then(|v| v.split_once('\'')) {
                inner.0.to_owned()
            } else {
                value.split(" #").next().unwrap_or_default().trim().to_owned()
            };
            Some((key.to_owned(), value))
        })
        .collect()
}

/// A port of a shared server (a database, a cache): the session keeps the project's.
fn is_service_port(name: &str) -> bool {
    const SHARED: [&str; 10] = [
        "DB", "DATABASE", "POSTGRES", "PG", "MYSQL", "REDIS", "MONGO", "SMTP", "MAIL", "RABBIT",
    ];
    name.split('_').any(|part| SHARED.contains(&part))
}

/// The ports a session gets: `PORT` and `VITE_PORT`, then the other `*_PORT` names, each once, in a stable order.
pub(crate) fn port_names(keys: &[String]) -> Vec<String> {
    let mut names = vec!["PORT".to_owned(), "VITE_PORT".to_owned()];
    let mut others: Vec<String> = keys
        .iter()
        .filter(|k| k.ends_with("_PORT") && !is_service_port(k) && !names.contains(k))
        .cloned()
        .collect();
    others.sort();
    others.dedup();
    names.extend(others);
    names.truncate(BLOCK as usize);
    names
}

pub(crate) fn ports_for(slot: u32, names: &[String]) -> Vec<PortVar> {
    let base = BASE_PORT + slot.min(MAX_SLOT) * BLOCK;
    names
        .iter()
        .enumerate()
        .map(|(i, name)| PortVar {
            name: name.clone(),
            port: u16::try_from(base + u32::try_from(i).unwrap_or(0)).unwrap_or(u16::MAX),
        })
        .collect()
}

/// A name safe in a database name or a file name: `fix-login` → `fix_login`.
pub(crate) fn db_suffix(session: &str) -> String {
    let mut out: String = session
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    while out.contains("__") {
        out = out.replace("__", "_");
    }
    let out = out.trim_matches('_');
    let out: String = out.chars().take(32).collect();
    if out.is_empty() { "session".to_owned() } else { out }
}

fn is_local_host(host: &str, services: &[String]) -> bool {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    matches!(
        host,
        "localhost" | "127.0.0.1" | "::1" | "0.0.0.0" | "host.docker.internal"
    ) || services.iter().any(|s| s == host)
}

/// A local database URL rewritten for the session (`app` → `app_fix_login`, `dev.db` → `dev-fix_login.db`); `None`
/// for a remote one, which the session keeps as it is.
pub(crate) fn rewrite_url(url: &str, suffix: &str, services: &[String]) -> Option<(DbKind, String, String, String)> {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("file:")
        || lower.starts_with("sqlite:")
        || lower.ends_with(".db")
        || lower.ends_with(".sqlite")
    {
        // `file:./dev.db`, `sqlite:///./app.sqlite`, `sqlite://app.db`, `./data/app.db`.
        let (prefix, path) = if let Some(rest) = url.strip_prefix("sqlite:///") {
            ("sqlite:///", rest)
        } else if let Some(rest) = url.strip_prefix("sqlite://") {
            ("sqlite://", rest)
        } else if let Some(rest) = url.strip_prefix("sqlite:") {
            ("sqlite:", rest)
        } else if let Some(rest) = url.strip_prefix("file:") {
            ("file:", rest)
        } else {
            ("", url)
        };
        let (path, query) = path.split_once('?').map_or((path, None), |(p, q)| (p, Some(q)));
        if path.is_empty() || path == ":memory:" {
            return None;
        }
        let (dir, file) = path.rsplit_once('/').map_or(("", path), |(d, f)| (d, f));
        let (stem, extension) = file.rsplit_once('.').map_or((file, ""), |(s, e)| (s, e));
        let renamed = if extension.is_empty() {
            format!("{stem}-{suffix}")
        } else {
            format!("{stem}-{suffix}.{extension}")
        };
        let path = if dir.is_empty() {
            renamed.clone()
        } else {
            format!("{dir}/{renamed}")
        };
        let query = query.map(|q| format!("?{q}")).unwrap_or_default();
        return Some((
            DbKind::Sqlite,
            format!("{prefix}{path}{query}"),
            renamed,
            file.to_owned(),
        ));
    }
    let (scheme, rest) = url.split_once("://")?;
    let kind = match scheme.to_ascii_lowercase().split('+').next()? {
        "postgres" | "postgresql" => DbKind::Postgres,
        "mysql" | "mariadb" => DbKind::Mysql,
        _ => return None,
    };
    let (authority, path) = rest.split_once('/')?;
    let host_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().unwrap_or_default().trim_start_matches('[')
    } else {
        host_port.split(':').next().unwrap_or_default()
    };
    if !is_local_host(host, services) {
        return None;
    }
    let (name, query) = path.split_once('?').map_or((path, None), |(n, q)| (n, Some(q)));
    if name.is_empty() {
        return None;
    }
    let renamed = format!("{name}_{suffix}");
    let query = query.map(|q| format!("?{q}")).unwrap_or_default();
    Some((
        kind,
        format!("{scheme}://{authority}/{renamed}{query}"),
        renamed,
        name.to_owned(),
    ))
}

/// A docker-compose service as read so far: its name, the database its image runs, its environment and published port.
type ComposeService = (String, Option<DbKind>, Vec<(String, String)>, Option<u16>);
/// A file's name and its text.
type NamedText = (String, String);

/// A Postgres or MySQL service of a docker-compose file, as a URL to localhost: its image, its user, password and
/// database variables, and the port it publishes. Read line by line: enough for the usual files.
pub(crate) fn compose_database(text: &str) -> Option<(String, Vec<String>)> {
    let mut services = Vec::new();
    let mut found: Option<String> = None;
    let mut current: Option<ComposeService> = None;
    let mut in_services = false;
    let finish = |current: &mut Option<ComposeService>, found: &mut Option<String>| {
        let Some((_, Some(kind), vars, port)) = current.take() else {
            return;
        };
        if found.is_some() {
            return;
        }
        let var = |names: &[&str]| {
            vars.iter()
                .find(|(k, _)| names.contains(&k.as_str()))
                .map(|(_, v)| v.clone())
        };
        let url = match kind {
            DbKind::Postgres => {
                let user = var(&["POSTGRES_USER"]).unwrap_or_else(|| "postgres".into());
                let password = var(&["POSTGRES_PASSWORD"]).unwrap_or_default();
                let db = var(&["POSTGRES_DB"]).unwrap_or_else(|| user.clone());
                let port = port.unwrap_or(5432);
                let auth = if password.is_empty() {
                    user
                } else {
                    format!("{user}:{password}")
                };
                format!("postgresql://{auth}@localhost:{port}/{db}")
            }
            DbKind::Mysql => {
                let user = var(&["MYSQL_USER", "MARIADB_USER"]).unwrap_or_else(|| "root".into());
                let password = if user == "root" {
                    var(&["MYSQL_ROOT_PASSWORD", "MARIADB_ROOT_PASSWORD"])
                } else {
                    var(&["MYSQL_PASSWORD", "MARIADB_PASSWORD"])
                }
                .unwrap_or_default();
                let db = var(&["MYSQL_DATABASE", "MARIADB_DATABASE"]).unwrap_or_else(|| "app".into());
                let port = port.unwrap_or(3306);
                let auth = if password.is_empty() {
                    user
                } else {
                    format!("{user}:{password}")
                };
                format!("mysql://{auth}@localhost:{port}/{db}")
            }
            DbKind::Sqlite => return,
        };
        *found = Some(url);
    };
    for line in text.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        let trimmed = line.trim();
        if indent == 0 {
            finish(&mut current, &mut found);
            in_services = trimmed == "services:";
            continue;
        }
        if !in_services {
            continue;
        }
        // A service: the first indented key under `services:`.
        if indent <= 2 && trimmed.ends_with(':') && !trimmed.starts_with('-') {
            finish(&mut current, &mut found);
            let name = trimmed.trim_end_matches(':').trim_matches('"').to_owned();
            services.push(name.clone());
            current = Some((name, None, Vec::new(), None));
            continue;
        }
        let Some((_, kind, vars, port)) = current.as_mut() else {
            continue;
        };
        if let Some(image) = trimmed.strip_prefix("image:") {
            let image = image.trim().trim_matches('"').trim_matches('\'').to_ascii_lowercase();
            let name = image.rsplit('/').next().unwrap_or(&image);
            if name.starts_with("postgres") || name.starts_with("postgis") || name.starts_with("pgvector") {
                *kind = Some(DbKind::Postgres);
            } else if name.starts_with("mysql") || name.starts_with("mariadb") {
                *kind = Some(DbKind::Mysql);
            }
            continue;
        }
        // `- "5433:5432"` under `ports:`, or `POSTGRES_DB: app` / `- POSTGRES_DB=app` under `environment:`.
        let item = trimmed
            .trim_start_matches('-')
            .trim()
            .trim_matches('"')
            .trim_matches('\'');
        if let Some((key, value)) = item.split_once('=').or_else(|| item.split_once(": ")) {
            let key = key.trim();
            if key
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                && !key.is_empty()
            {
                vars.push((
                    key.to_owned(),
                    value.trim().trim_matches('"').trim_matches('\'').to_owned(),
                ));
                continue;
            }
        }
        if trimmed.starts_with('-') && port.is_none() {
            let parts: Vec<&str> = item.split(':').collect();
            if parts.len() >= 2
                && let (Ok(host), Ok(inner)) = (
                    parts[parts.len() - 2].parse::<u16>(),
                    parts[parts.len() - 1]
                        .split('/')
                        .next()
                        .unwrap_or_default()
                        .parse::<u16>(),
                )
                && matches!(inner, 5432 | 3306)
            {
                *port = Some(host);
            }
        }
    }
    finish(&mut current, &mut found);
    found.map(|url| (url, services))
}

/// What a session runs with, from the project's env files and compose file as read.
pub(crate) fn plan(
    slot: u32,
    session: &str,
    env_files: &[(String, String)],
    compose: Option<&(String, String)>,
) -> Isolation {
    let vars: Vec<(String, String, String)> = env_files
        .iter()
        .flat_map(|(file, text)| parse_env(text).into_iter().map(move |(k, v)| (file.clone(), k, v)))
        .collect();
    let keys: Vec<String> = vars.iter().map(|(_, k, _)| k.clone()).collect();
    let ports = ports_for(slot, &port_names(&keys));
    let compose_db =
        compose.and_then(|(file, text)| compose_database(text).map(|(url, services)| (file, url, services)));
    let services = compose_db.as_ref().map(|(_, _, s)| s.clone()).unwrap_or_default();
    let suffix = db_suffix(session);
    let from_env = [
        "DATABASE_URL",
        "DB_URL",
        "POSTGRES_URL",
        "MYSQL_URL",
        "SQLITE_PATH",
        "DATABASE_PATH",
    ]
    .iter()
    .find_map(|name| {
        vars.iter()
            .find(|(_, k, v)| k == name && !v.is_empty())
            .and_then(|(file, k, v)| {
                let (kind, url, renamed, original) = rewrite_url(v, &suffix, &services)?;
                Some(Database {
                    kind,
                    variable: k.clone(),
                    url,
                    name: renamed,
                    original,
                    source: file.clone(),
                })
            })
    });
    let database = from_env.or_else(|| {
        let (file, url, services) = compose_db?;
        let (kind, url, renamed, original) = rewrite_url(&url, &suffix, &services)?;
        Some(Database {
            kind,
            variable: "DATABASE_URL".to_owned(),
            url,
            name: renamed,
            original,
            source: file.clone(),
        })
    });
    let mut env: Vec<(String, String)> = ports.iter().map(|p| (p.name.clone(), p.port.to_string())).collect();
    if let Some(db) = &database {
        env.push((db.variable.clone(), db.url.clone()));
    }
    Isolation {
        slot,
        ports,
        database,
        file: String::new(),
        env,
    }
}

/// `.env.ava`'s text.
pub(crate) fn file_text(isolation: &Isolation, session: &str) -> String {
    let mut text = format!(
        "# Written by AVA Code for the session \"{session}\": its own ports and database.\n\
         # Its terminals, chats and runs get these variables. Kept out of git (.git/info/exclude).\n"
    );
    for (key, value) in &isolation.env {
        text.push_str(&format!("{key}={value}\n"));
    }
    text
}

// ---------------------------------------------------------------------------------------------------------------
// The session's folder

fn read_inputs(root: &Path) -> (Vec<NamedText>, Option<NamedText>) {
    let env = ENV_FILES
        .iter()
        .filter_map(|name| Some(((*name).to_owned(), std::fs::read_to_string(root.join(name)).ok()?)))
        .collect();
    let compose = COMPOSE_FILES
        .iter()
        .find_map(|name| Some(((*name).to_owned(), std::fs::read_to_string(root.join(name)).ok()?)));
    (env, compose)
}

/// The repository's `.git/info/exclude` (shared by its worktrees); `None` outside a repository.
fn exclude_file(worktree: &Path) -> Option<std::path::PathBuf> {
    let common = crate::sessions::git(worktree, &["rev-parse", "--git-common-dir"]).ok()?;
    let common = crate::wsl::native_path(common.trim());
    let common = if common.is_absolute() {
        common
    } else {
        worktree.join(common)
    };
    Some(common.join("info").join("exclude"))
}

/// `entry` in `.git/info/exclude` of the repository (shared by its worktrees), once.
pub(crate) fn exclude_entry(worktree: &Path, entry: &str) {
    let Some(file) = exclude_file(worktree) else {
        return;
    };
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    if text
        .lines()
        .any(|l| l.trim() == entry || l.trim() == format!("/{entry}"))
    {
        return;
    }
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let joined = if text.is_empty() || text.ends_with('\n') {
        format!("{text}{entry}\n")
    } else {
        format!("{text}\n{entry}\n")
    };
    let _ = std::fs::write(&file, joined);
}

/// Narrows an entry of `.git/info/exclude` that AVA wrote wider than it now wants (`.ava/` → `.ava/design/`), so what
/// it no longer means to hide (a project's pages, `.ava/pages/`) shows to git again. Lines the user wrote stay.
pub(crate) fn narrow_exclude(worktree: &Path, wide: &str, narrow: &str) {
    let Some(file) = exclude_file(worktree) else {
        return;
    };
    let Ok(text) = std::fs::read_to_string(&file) else {
        return;
    };
    let rooted = format!("/{wide}");
    if !text.lines().any(|l| l.trim() == wide || l.trim() == rooted) {
        return;
    }
    let mut lines: Vec<String> = text
        .lines()
        .map(|l| {
            if l.trim() == wide || l.trim() == rooted {
                narrow.to_owned()
            } else {
                l.to_owned()
            }
        })
        .collect();
    lines.dedup();
    let _ = std::fs::write(&file, format!("{}\n", lines.join("\n")));
}

/// The session at `path` (or above it) in any project: its project, name and slot.
fn session_at(store: &Store, path: &Path) -> Option<(String, String, String, Option<u32>)> {
    store.read(|d| {
        d.projects.iter().find_map(|p| {
            p.sessions
                .iter()
                .filter(|s| !s.path.is_empty() && path.starts_with(&s.path))
                .max_by_key(|s| s.path.len())
                .map(|s| (p.id.clone(), s.path.clone(), s.name.clone(), s.slot))
        })
    })
}

/// The session's slot, given one when it has none yet.
fn slot_of(store: &Store, session_path: &str) -> Result<u32> {
    store.write(|d| {
        let used: Vec<u32> = d
            .projects
            .iter()
            .flat_map(|p| p.sessions.iter())
            .filter(|s| s.path != session_path)
            .filter_map(|s| s.slot)
            .collect();
        let session = d
            .projects
            .iter_mut()
            .flat_map(|p| p.sessions.iter_mut())
            .find(|s| s.path == session_path)
            .ok_or("This session is not one AVA keeps.")?;
        if let Some(slot) = session.slot.filter(|s| !used.contains(s)) {
            return Ok(slot);
        }
        let slot = free_slot(&used);
        session.slot = Some(slot);
        Ok(slot)
    })
}

/// A multi-repo session member's name in its variables: `libs/core` → `CORE`, `bookings-api` → `BOOKINGS_API`.
pub(crate) fn member_prefix(folder: &str) -> String {
    let last = folder.rsplit('/').next().unwrap_or(folder);
    format!("AVA_{}", db_suffix(last).to_ascii_uppercase())
}

/// A member's ports as the other members of its session see them: `PORT` → `AVA_CORE_PORT`, `API_PORT` →
/// `AVA_CORE_API_PORT`.
pub(crate) fn prefixed(folder: &str, ports: &[PortVar]) -> Vec<PortVar> {
    let prefix = member_prefix(folder);
    ports
        .iter()
        .map(|p| PortVar {
            name: format!("{prefix}_{}", p.name),
            port: p.port,
        })
        .collect()
}

/// The multi-repo session whose folder holds `path`: its members' folder names and worktrees.
fn group_members(store: &Store, path: &Path) -> Option<(String, Vec<(String, String)>)> {
    store.read(|d| {
        d.projects.iter().find_map(|p| {
            let group = crate::session_groups::group_at(p, path)?;
            let members = crate::session_groups::members_of(p, &group.id)
                .into_iter()
                .map(|m| (m.name.clone(), m.path.clone()))
                .collect();
            Some((group.path.clone(), members))
        })
    })
}

/// The ports of a member, as its own `.env.ava` names them.
fn member_ports(store: &Store, path: &str) -> Vec<PortVar> {
    let Ok(slot) = slot_of(store, path) else {
        return Vec::new();
    };
    let (env, _) = read_inputs(Path::new(path));
    let keys: Vec<String> = env
        .iter()
        .flat_map(|(_, text)| parse_env(text))
        .map(|(k, _)| k)
        .collect();
    ports_for(slot, &port_names(&keys))
}

/// The other members' ports, prefixed, for a member of a multi-repo session (or every member's, at the group's folder).
fn others_ports(store: &Store, path: &Path) -> Vec<PortVar> {
    let Some((_, members)) = group_members(store, path) else {
        return Vec::new();
    };
    members
        .iter()
        .filter(|(_, member)| !path.starts_with(member))
        .flat_map(|(folder, member)| prefixed(folder, &member_ports(store, member)))
        .collect()
}

/// What a process started at a multi-repo session's folder (not inside a member) gets: every member's ports, prefixed,
/// and no bare `PORT`. Its slot is its first member's.
fn group_isolation(store: &Store, path: &Path) -> Result<Isolation> {
    let (_, members) = group_members(store, path).ok_or("This session is not one AVA keeps.")?;
    let slot = members
        .first()
        .and_then(|(_, m)| slot_of(store, m).ok())
        .unwrap_or_default();
    let ports = others_ports(store, path);
    Ok(Isolation {
        slot,
        env: ports.iter().map(|p| (p.name.clone(), p.port.to_string())).collect(),
        ports,
        database: None,
        file: String::new(),
    })
}

/// Works out the session's ports and database and writes `.env.ava`; a member of a multi-repo session also names the
/// other members' ports there. Blocking: git runs here.
pub(crate) fn prepare(store: &Store, session_path: &str) -> Result<Isolation> {
    let root = Path::new(session_path);
    if !root.is_dir() {
        return Err("This session's folder is gone.".into());
    }
    let Some((_, _, name, _)) = session_at(store, root) else {
        return group_isolation(store, root);
    };
    let slot = slot_of(store, session_path)?;
    let (env, compose) = read_inputs(root);
    let mut isolation = plan(slot, &name, &env, compose.as_ref());
    for other in others_ports(store, root) {
        isolation.env.push((other.name, other.port.to_string()));
    }
    let file = root.join(FILE);
    let text = file_text(&isolation, &name);
    if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&file, text).map_err(|e| format!("Could not write {FILE}: {e}"))?;
    }
    exclude_entry(root, FILE);
    isolation.file = file.to_string_lossy().into_owned();
    Ok(isolation)
}

/// The variables a process started in `cwd` gets when `cwd` is in a session: its ports and database. Nothing for the
/// project's own folder. Reads the session's `.env.ava` (written when the session was made or first shown), else works
/// it out.
pub(crate) fn env_for(store: &Store, cwd: &Path) -> Vec<crate::agents::EnvChange> {
    let Some((_, path, _, slot)) = session_at(store, cwd) else {
        // At a multi-repo session's folder: every member's ports, prefixed.
        return group_isolation(store, cwd)
            .map(|i| i.env)
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k, Some(v)))
            .collect();
    };
    let file = Path::new(&path).join(FILE);
    let pairs = match (slot, std::fs::read_to_string(&file)) {
        (Some(_), Ok(text)) => parse_env(&text),
        _ => prepare(store, &path).map(|i| i.env).unwrap_or_default(),
    };
    pairs.into_iter().map(|(k, v)| (k, Some(v))).collect()
}

/// The session's ports and database, `.env.ava` written again.
#[tauri::command]
pub async fn session_isolation(app: AppHandle, path: String) -> Result<Isolation> {
    crate::github::blocking(move || prepare(&app.state::<Store>(), &path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_other_members_ports() {
        assert_eq!(member_prefix("libs/core"), "AVA_CORE");
        assert_eq!(member_prefix("bookings-api"), "AVA_BOOKINGS_API");
        let names = port_names(&["API_PORT".to_owned()]);
        let ports = prefixed("libs/core", &ports_for(1, &names));
        assert_eq!(
            ports.iter().map(|p| (p.name.as_str(), p.port)).collect::<Vec<_>>(),
            [
                ("AVA_CORE_PORT", 41_020),
                ("AVA_CORE_VITE_PORT", 41_021),
                ("AVA_CORE_API_PORT", 41_022)
            ]
        );
    }

    #[test]
    fn hands_out_the_lowest_free_slot() {
        assert_eq!(free_slot(&[]), 0);
        assert_eq!(free_slot(&[0, 1, 3]), 2);
        assert_eq!(free_slot(&[1]), 0);
    }

    #[test]
    fn gives_each_session_a_block_of_ports() {
        let keys: Vec<String> = [
            "API_PORT",
            "DB_PORT",
            "PORT",
            "STORYBOOK_PORT",
            "REDIS_PORT",
            "API_PORT",
        ]
        .map(String::from)
        .to_vec();
        let names = port_names(&keys);
        assert_eq!(names, ["PORT", "VITE_PORT", "API_PORT", "STORYBOOK_PORT"]);
        let ports = ports_for(2, &names);
        assert_eq!(
            ports[0],
            PortVar {
                name: "PORT".into(),
                port: 41_040
            }
        );
        assert_eq!(ports[3].port, 41_043);
        // Two sessions never share a port.
        let other = ports_for(3, &names);
        assert!(ports.iter().all(|p| other.iter().all(|o| o.port != p.port)));
    }

    #[test]
    fn reads_dotenv_files() {
        let vars = parse_env(
            "# comment\nexport PORT=3000\nDATABASE_URL=\"postgresql://u:p@localhost:5432/halden?schema=public\"\nNAME='x y' \nAPI_PORT=4000 # the API\nbad line\n",
        );
        assert_eq!(
            vars,
            [
                ("PORT".to_owned(), "3000".to_owned()),
                (
                    "DATABASE_URL".to_owned(),
                    "postgresql://u:p@localhost:5432/halden?schema=public".to_owned()
                ),
                ("NAME".to_owned(), "x y".to_owned()),
                ("API_PORT".to_owned(), "4000".to_owned()),
            ]
        );
    }

    #[test]
    fn rewrites_local_databases_only() {
        let none: Vec<String> = Vec::new();
        let (kind, url, name, original) = rewrite_url(
            "postgresql://u:p@localhost:5432/halden?schema=public",
            "fix_login",
            &none,
        )
        .unwrap();
        assert_eq!(kind, DbKind::Postgres);
        assert_eq!(url, "postgresql://u:p@localhost:5432/halden_fix_login?schema=public");
        assert_eq!((name.as_str(), original.as_str()), ("halden_fix_login", "halden"));
        assert_eq!(
            rewrite_url("mysql://root@127.0.0.1/shop", "a", &none).unwrap().1,
            "mysql://root@127.0.0.1/shop_a"
        );
        // A compose service's host is local too.
        assert!(rewrite_url("postgres://u@db:5432/app", "a", &["db".to_owned()]).is_some());
        assert!(rewrite_url("postgres://u@db.example.com:5432/app", "a", &none).is_none());
        assert_eq!(rewrite_url("file:./dev.db", "s1", &none).unwrap().1, "file:./dev-s1.db");
        assert_eq!(
            rewrite_url("sqlite:///./data/app.sqlite", "s1", &none).unwrap().1,
            "sqlite:///./data/app-s1.sqlite"
        );
        assert!(rewrite_url("file::memory:", "s", &none).is_none() || rewrite_url(":memory:", "s", &none).is_none());
        assert!(rewrite_url("redis://localhost:6379", "s", &none).is_none());
    }

    #[test]
    fn finds_a_database_in_docker_compose() {
        let compose = "services:\n  db:\n    image: postgres:16\n    environment:\n      POSTGRES_USER: halden\n      POSTGRES_PASSWORD: secret\n      POSTGRES_DB: ledger\n    ports:\n      - \"5433:5432\"\n  web:\n    image: node:22\n";
        let (url, services) = compose_database(compose).unwrap();
        assert_eq!(url, "postgresql://halden:secret@localhost:5433/ledger");
        assert_eq!(services, ["db", "web"]);
        let mysql = "services:\n  mysql:\n    image: mariadb:11\n    environment:\n      - MARIADB_DATABASE=shop\n      - MARIADB_ROOT_PASSWORD=pw\n";
        assert_eq!(
            compose_database(mysql).unwrap().0,
            "mysql://root:pw@localhost:3306/shop"
        );
        assert!(compose_database("services:\n  web:\n    image: node\n").is_none());
    }

    #[test]
    fn plans_a_session() {
        let env = vec![(
            ".env.example".to_owned(),
            "PORT=3000\nADMIN_PORT=3001\nDATABASE_URL=postgresql://localhost/halden\n".to_owned(),
        )];
        let isolation = plan(1, "Fix login!", &env, None);
        assert_eq!(
            isolation.env,
            [
                ("PORT".to_owned(), "41020".to_owned()),
                ("VITE_PORT".to_owned(), "41021".to_owned()),
                ("ADMIN_PORT".to_owned(), "41022".to_owned()),
                (
                    "DATABASE_URL".to_owned(),
                    "postgresql://localhost/halden_fix_login".to_owned()
                ),
            ]
        );
        let db = isolation.database.as_ref().unwrap();
        assert_eq!(
            (db.source.as_str(), db.name.as_str()),
            (".env.example", "halden_fix_login")
        );
        // Without DATABASE_URL, compose's database.
        let compose = (
            "compose.yml".to_owned(),
            "services:\n  pg:\n    image: postgres\n".to_owned(),
        );
        let isolation = plan(0, "a", &[], Some(&compose));
        assert_eq!(
            isolation.database.unwrap().url,
            "postgresql://postgres@localhost:5432/postgres_a"
        );
        assert!(file_text(&plan(0, "a", &[], None), "a").contains("PORT=41000\n"));
    }
}
