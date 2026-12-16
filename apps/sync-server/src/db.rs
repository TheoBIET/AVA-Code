//! The server's data, in one SQLite file: shared projects, their members and access requests, their tasks (each field
//! with the time it last changed, so the latest write wins field by field) and the claims agents put on tasks. Also
//! the server's own administration: the accounts allowed to use it, its audit log and its admins' sessions.

use std::sync::Mutex;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use serde_json::{Map, Value, json};

/// A claim nobody renewed for this long is free again: AVA renews its agents' claims every few minutes.
pub const CLAIM_TTL_MS: u64 = 15 * 60 * 1000;

/// How long the audit log keeps an entry.
pub const AUDIT_DAYS: u64 = 90;

/// What `set_member` and `remove_member` answer when the change would leave a project without an owner.
pub const LAST_OWNER: &str = "A shared project keeps at least one owner.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Owner,
    Member,
    Viewer,
}

impl Role {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "owner" => Some(Self::Owner),
            "member" => Some(Self::Member),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Owner => "owner",
            Self::Member => "member",
            Self::Viewer => "viewer",
        }
    }

    /// Owners and members write to the board, their agents too; viewers only read.
    pub fn writes(self) -> bool {
        self != Self::Viewer
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub task_id: String,
    pub login: String,
    /// `claude`, `codex`… or empty when a person claimed it.
    pub agent: String,
    /// The branch or worktree the agent works in.
    pub session: String,
    pub at: u64,
    pub heartbeat: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub login: String,
    pub role: Role,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub login: String,
    /// Whether the account can push to the project's repository, which the owners see before they approve.
    pub can_push: bool,
    pub at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub id: String,
    pub name: String,
    pub repo: Option<String>,
    pub auto_accept: bool,
}

pub struct Db(Mutex<Connection>);

pub(crate) type Result<T> = std::result::Result<T, String>;

pub(crate) fn sql(e: rusqlite::Error) -> String {
    format!("database: {e}")
}

impl Db {
    pub fn open(path: &str) -> Result<Self> {
        let conn = Connection::open(path).map_err(sql)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS projects (
               id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT, created_at INTEGER NOT NULL,
               auto_accept INTEGER NOT NULL DEFAULT 0, task_order TEXT NOT NULL DEFAULT '[]');
             CREATE TABLE IF NOT EXISTS members (
               project_id TEXT NOT NULL, login TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (project_id, login));
             CREATE TABLE IF NOT EXISTS requests (
               project_id TEXT NOT NULL, login TEXT NOT NULL, can_push INTEGER NOT NULL, at INTEGER NOT NULL,
               PRIMARY KEY (project_id, login));
             CREATE TABLE IF NOT EXISTS tasks (
               project_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, stamps TEXT NOT NULL,
               deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, id));
             CREATE TABLE IF NOT EXISTS claims (
               project_id TEXT NOT NULL, task_id TEXT NOT NULL, login TEXT NOT NULL, agent TEXT NOT NULL,
               session TEXT NOT NULL, at INTEGER NOT NULL, heartbeat INTEGER NOT NULL,
               PRIMARY KEY (project_id, task_id));
             CREATE TABLE IF NOT EXISTS allowed (
               entry TEXT PRIMARY KEY, added_by TEXT NOT NULL, at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS audit (
               id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
               project_id TEXT, detail TEXT NOT NULL DEFAULT '');
             CREATE INDEX IF NOT EXISTS audit_at ON audit (at);
             CREATE TABLE IF NOT EXISTS admins (
               login TEXT PRIMARY KEY, owner INTEGER NOT NULL DEFAULT 0, added_by TEXT NOT NULL, at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS admin_sessions (
               token_hash TEXT PRIMARY KEY, login TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS member_sessions (
               token_hash TEXT PRIMARY KEY, login TEXT NOT NULL, github TEXT NOT NULL, expires INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS usage (
               project_id TEXT NOT NULL, login TEXT NOT NULL, device TEXT NOT NULL, day TEXT NOT NULL,
               agent TEXT NOT NULL, model TEXT NOT NULL, requests INTEGER NOT NULL, input INTEGER NOT NULL,
               output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost REAL NOT NULL,
               PRIMARY KEY (project_id, login, device, day, agent, model));
             CREATE INDEX IF NOT EXISTS usage_day ON usage (day);
             CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS workflows (project_id TEXT PRIMARY KEY, columns TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS properties (project_id TEXT PRIMARY KEY, properties TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS sprints (project_id TEXT PRIMARY KEY, sprints TEXT NOT NULL);",
        )
        .map_err(sql)?;
        Ok(Self(Mutex::new(conn)))
    }

    pub(crate) fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A new shared project, its tasks as they were on the owner's Mac.
    pub fn create_project(
        &self,
        name: &str,
        repo: Option<&str>,
        owner: &str,
        tasks: &[Value],
        order: &[String],
        now: u64,
    ) -> Result<String> {
        let id = uuid::Uuid::new_v4().to_string();
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        tx.execute(
            "INSERT INTO projects (id, name, repo, created_at, task_order) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, repo, now, json!(order).to_string()],
        )
        .map_err(sql)?;
        tx.execute(
            "INSERT INTO members (project_id, login, role) VALUES (?1, ?2, 'owner')",
            params![id, owner],
        )
        .map_err(sql)?;
        for task in tasks {
            let Some(object) = task.as_object() else { continue };
            let Some(task_id) = object.get("id").and_then(Value::as_str) else {
                continue;
            };
            let stamps: Map<String, Value> = object.keys().map(|k| (k.clone(), json!(now))).collect();
            tx.execute(
                "INSERT OR REPLACE INTO tasks (project_id, id, data, stamps) VALUES (?1, ?2, ?3, ?4)",
                params![id, task_id, task.to_string(), Value::Object(stamps).to_string()],
            )
            .map_err(sql)?;
        }
        tx.commit().map_err(sql)?;
        Ok(id)
    }

    pub fn project(&self, id: &str) -> Result<Option<(ProjectInfo, Vec<String>)>> {
        self.conn()
            .query_row(
                "SELECT id, name, repo, auto_accept, task_order FROM projects WHERE id = ?1",
                [id],
                |row| {
                    let order: String = row.get(4)?;
                    Ok((
                        ProjectInfo {
                            id: row.get(0)?,
                            name: row.get(1)?,
                            repo: row.get(2)?,
                            auto_accept: row.get::<_, i64>(3)? != 0,
                        },
                        serde_json::from_str(&order).unwrap_or_default(),
                    ))
                },
            )
            .optional()
            .map_err(sql)
    }

    /// The shared projects of a repository (`owner/name`, any case).
    pub fn projects_of_repo(&self, repo: &str) -> Result<Vec<ProjectInfo>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT id, name, repo, auto_accept FROM projects WHERE lower(repo) = lower(?1)")
            .map_err(sql)?;
        let rows = stmt
            .query_map([repo], |row| {
                Ok(ProjectInfo {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    repo: row.get(2)?,
                    auto_accept: row.get::<_, i64>(3)? != 0,
                })
            })
            .map_err(sql)?;
        rows.collect::<std::result::Result<_, _>>().map_err(sql)
    }

    pub fn set_auto_accept(&self, id: &str, on: bool) -> Result<()> {
        self.conn()
            .execute("UPDATE projects SET auto_accept = ?2 WHERE id = ?1", params![id, on])
            .map(|_| ())
            .map_err(sql)
    }

    pub fn role(&self, project: &str, login: &str) -> Result<Option<Role>> {
        let role: Option<String> = self
            .conn()
            .query_row(
                "SELECT role FROM members WHERE project_id = ?1 AND login = ?2",
                [project, login],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        Ok(role.as_deref().and_then(Role::parse))
    }

    pub fn members(&self, project: &str) -> Result<Vec<Member>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT login, role FROM members WHERE project_id = ?1 ORDER BY login")
            .map_err(sql)?;
        let rows = stmt
            .query_map([project], |row| {
                let role: String = row.get(1)?;
                Ok(Member {
                    login: row.get(0)?,
                    role: Role::parse(&role).unwrap_or(Role::Viewer),
                })
            })
            .map_err(sql)?;
        rows.collect::<std::result::Result<_, _>>().map_err(sql)
    }

    /// Adds a member or changes their role, and drops their request. The last owner cannot step down: the count and
    /// the write share one transaction, so two owners stepping down at once leave one.
    pub fn set_member(&self, project: &str, login: &str, role: Role) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        if role != Role::Owner && is_last_owner(&tx, project, login)? {
            return Err(LAST_OWNER.into());
        }
        tx.execute(
            "INSERT INTO members (project_id, login, role) VALUES (?1, ?2, ?3)
             ON CONFLICT (project_id, login) DO UPDATE SET role = excluded.role",
            params![project, login, role.as_str()],
        )
        .map_err(sql)?;
        tx.execute(
            "DELETE FROM requests WHERE project_id = ?1 AND login = ?2",
            [project, login],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)
    }

    pub fn remove_member(&self, project: &str, login: &str) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        if is_last_owner(&tx, project, login)? {
            return Err(LAST_OWNER.into());
        }
        tx.execute(
            "DELETE FROM members WHERE project_id = ?1 AND login = ?2",
            [project, login],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)
    }

    /// The latest stamp the data holds, so a server whose clock went back still stamps every change after it.
    pub fn last_stamp(&self) -> Result<u64> {
        self.conn()
            .query_row(
                "SELECT max(stamp) FROM (
                   SELECT max(j.value) AS stamp FROM tasks t, json_each(t.stamps) j WHERE j.type = 'integer'
                   UNION ALL SELECT max(created_at) FROM projects
                   UNION ALL SELECT max(at) FROM requests)",
                [],
                |row| row.get::<_, Option<i64>>(0),
            )
            .map(|stamp| stamp.unwrap_or(0).max(0) as u64)
            .map_err(sql)
    }

    pub fn add_request(&self, project: &str, login: &str, can_push: bool, now: u64) -> Result<()> {
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO requests (project_id, login, can_push, at) VALUES (?1, ?2, ?3, ?4)",
                params![project, login, can_push, now],
            )
            .map(|_| ())
            .map_err(sql)
    }

    pub fn has_request(&self, project: &str, login: &str) -> Result<bool> {
        self.conn()
            .query_row(
                "SELECT 1 FROM requests WHERE project_id = ?1 AND login = ?2",
                [project, login],
                |_| Ok(()),
            )
            .optional()
            .map(|r| r.is_some())
            .map_err(sql)
    }

    pub fn remove_request(&self, project: &str, login: &str) -> Result<()> {
        self.conn()
            .execute(
                "DELETE FROM requests WHERE project_id = ?1 AND login = ?2",
                [project, login],
            )
            .map(|_| ())
            .map_err(sql)
    }

    pub fn requests(&self, project: &str) -> Result<Vec<Request>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT login, can_push, at FROM requests WHERE project_id = ?1 ORDER BY at")
            .map_err(sql)?;
        let rows = stmt
            .query_map([project], |row| {
                Ok(Request {
                    login: row.get(0)?,
                    can_push: row.get::<_, i64>(1)? != 0,
                    at: row.get(2)?,
                })
            })
            .map_err(sql)?;
        rows.collect::<std::result::Result<_, _>>().map_err(sql)
    }

    /// The tasks on the board, deleted ones left out.
    pub fn tasks(&self, project: &str) -> Result<Vec<Value>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare("SELECT data FROM tasks WHERE project_id = ?1 AND deleted = 0")
            .map_err(sql)?;
        let rows = stmt.query_map([project], |row| row.get::<_, String>(0)).map_err(sql)?;
        Ok(rows
            .filter_map(|r| r.ok())
            .filter_map(|text| serde_json::from_str(&text).ok())
            .collect())
    }

    /// Applies the fields `login` changed in a task (a new task when the id is new) and returns the task as it is now,
    /// or `None` when it was deleted in the meantime: a deleted task stays deleted. A new comment or activity entry by
    /// anyone but `login` or its agents is written as one of `login`'s (`attribute`).
    pub fn update_task(
        &self,
        project: &str,
        id: &str,
        fields: &Map<String, Value>,
        login: &str,
        now: u64,
    ) -> Result<Option<Value>> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let row: Option<(String, String, bool)> = tx
            .query_row(
                "SELECT data, stamps, deleted FROM tasks WHERE project_id = ?1 AND id = ?2",
                [project, id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, i64>(2)? != 0)),
            )
            .optional()
            .map_err(sql)?;
        let (mut data, mut stamps) = match row {
            Some((_, _, true)) => return Ok(None),
            Some((data, stamps, false)) => (object(&data), object(&stamps)),
            None => {
                let mut data = Map::new();
                data.insert("id".into(), json!(id));
                (data, Map::new())
            }
        };
        let mut fields = fields.clone();
        attribute(&data, &stamps, &mut fields, login);
        merge(&mut data, &mut stamps, &fields, now);
        let task = Value::Object(data);
        tx.execute(
            "INSERT OR REPLACE INTO tasks (project_id, id, data, stamps, deleted) VALUES (?1, ?2, ?3, ?4, 0)",
            params![project, id, task.to_string(), Value::Object(stamps).to_string()],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(Some(task))
    }

    pub fn delete_task(&self, project: &str, id: &str) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO tasks (project_id, id, data, stamps, deleted) VALUES (?1, ?2, '{}', '{}', 1)
             ON CONFLICT (project_id, id) DO UPDATE SET deleted = 1",
            [project, id],
        )
        .map_err(sql)?;
        conn.execute(
            "DELETE FROM claims WHERE project_id = ?1 AND task_id = ?2",
            [project, id],
        )
        .map_err(sql)?;
        Ok(())
    }

    pub fn set_order(&self, project: &str, order: &[String]) -> Result<()> {
        self.conn()
            .execute(
                "UPDATE projects SET task_order = ?2 WHERE id = ?1",
                params![project, json!(order).to_string()],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The board's columns, as its members' AVA keeps them (`workflow.rs` there): an empty list for the default ones.
    pub fn workflow(&self, project: &str) -> Result<Value> {
        let columns: Option<String> = self
            .conn()
            .query_row(
                "SELECT columns FROM workflows WHERE project_id = ?1",
                params![project],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        Ok(columns
            .and_then(|c| serde_json::from_str(&c).ok())
            .unwrap_or_else(|| json!([])))
    }

    pub fn set_workflow(&self, project: &str, columns: &Value) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO workflows (project_id, columns) VALUES (?1, ?2)
                 ON CONFLICT (project_id) DO UPDATE SET columns = excluded.columns",
                params![project, columns.to_string()],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The project's properties of tasks and services, as its members' AVA keeps them (`properties.rs` there): an
    /// empty list for none.
    pub fn properties(&self, project: &str) -> Result<Value> {
        let properties: Option<String> = self
            .conn()
            .query_row(
                "SELECT properties FROM properties WHERE project_id = ?1",
                params![project],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        Ok(properties
            .and_then(|p| serde_json::from_str(&p).ok())
            .unwrap_or_else(|| json!([])))
    }

    pub fn set_properties(&self, project: &str, properties: &Value) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO properties (project_id, properties) VALUES (?1, ?2)
                 ON CONFLICT (project_id) DO UPDATE SET properties = excluded.properties",
                params![project, properties.to_string()],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The project's sprints, as its members' AVA keeps them (`sprints.rs` there): whether it uses them and the list;
    /// off and empty for none.
    pub fn sprints(&self, project: &str) -> Result<Value> {
        let sprints: Option<String> = self
            .conn()
            .query_row(
                "SELECT sprints FROM sprints WHERE project_id = ?1",
                params![project],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql)?;
        Ok(sprints
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!({ "enabled": false, "list": [] })))
    }

    pub fn set_sprints(&self, project: &str, sprints: &Value) -> Result<()> {
        self.conn()
            .execute(
                "INSERT INTO sprints (project_id, sprints) VALUES (?1, ?2)
                 ON CONFLICT (project_id) DO UPDATE SET sprints = excluded.sprints",
                params![project, sprints.to_string()],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The claims still alive.
    pub fn claims(&self, project: &str, now: u64) -> Result<Vec<Claim>> {
        let conn = self.conn();
        let mut stmt = conn
            .prepare(
                "SELECT task_id, login, agent, session, at, heartbeat FROM claims
                 WHERE project_id = ?1 AND heartbeat >= ?2 ORDER BY at",
            )
            .map_err(sql)?;
        let rows = stmt
            .query_map(params![project, now.saturating_sub(CLAIM_TTL_MS)], |row| {
                Ok(Claim {
                    task_id: row.get(0)?,
                    login: row.get(1)?,
                    agent: row.get(2)?,
                    session: row.get(3)?,
                    at: row.get(4)?,
                    heartbeat: row.get(5)?,
                })
            })
            .map_err(sql)?;
        rows.collect::<std::result::Result<_, _>>().map_err(sql)
    }

    /// Claims a task for a person's agent in a session, in one transaction so two agents never both get it. Taking a
    /// task someone else holds (and renews) fails with their claim.
    pub fn claim(&self, project: &str, mut claim: Claim, now: u64) -> Result<std::result::Result<Claim, Claim>> {
        let mut conn = self.conn();
        let tx = conn.transaction().map_err(sql)?;
        let held: Option<Claim> = tx
            .query_row(
                "SELECT task_id, login, agent, session, at, heartbeat FROM claims
                 WHERE project_id = ?1 AND task_id = ?2",
                [project, &claim.task_id],
                |row| {
                    Ok(Claim {
                        task_id: row.get(0)?,
                        login: row.get(1)?,
                        agent: row.get(2)?,
                        session: row.get(3)?,
                        at: row.get(4)?,
                        heartbeat: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(sql)?;
        if let Some(held) = held {
            let alive = held.heartbeat + CLAIM_TTL_MS >= now;
            let same = held.login == claim.login && held.agent == claim.agent && held.session == claim.session;
            if alive && !same {
                return Ok(Err(held));
            }
            if same {
                claim.at = held.at;
            }
        }
        claim.heartbeat = now;
        tx.execute(
            "INSERT OR REPLACE INTO claims (project_id, task_id, login, agent, session, at, heartbeat)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                project,
                claim.task_id,
                claim.login,
                claim.agent,
                claim.session,
                claim.at,
                claim.heartbeat
            ],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(Ok(claim))
    }

    /// Releases a claim: its holder, or anyone forcing it. Returns whether there was one to release.
    pub fn release(&self, project: &str, task_id: &str, login: &str, force: bool) -> Result<bool> {
        let changed = if force {
            self.conn().execute(
                "DELETE FROM claims WHERE project_id = ?1 AND task_id = ?2",
                [project, task_id],
            )
        } else {
            self.conn().execute(
                "DELETE FROM claims WHERE project_id = ?1 AND task_id = ?2 AND login = ?3",
                [project, task_id, login],
            )
        }
        .map_err(sql)?;
        Ok(changed > 0)
    }

    /// Renews a person's claims in the sessions whose agents still run.
    pub fn heartbeat(&self, project: &str, login: &str, sessions: &[String], now: u64) -> Result<usize> {
        let conn = self.conn();
        let mut renewed = 0;
        for session in sessions {
            renewed += conn
                .execute(
                    "UPDATE claims SET heartbeat = ?4 WHERE project_id = ?1 AND login = ?2 AND session = ?3",
                    params![project, login, session, now],
                )
                .map_err(sql)?;
        }
        Ok(renewed)
    }
}

fn is_last_owner(conn: &Connection, project: &str, login: &str) -> Result<bool> {
    let role: Option<String> = conn
        .query_row(
            "SELECT role FROM members WHERE project_id = ?1 AND login = ?2",
            [project, login],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql)?;
    if role.as_deref() != Some(Role::Owner.as_str()) {
        return Ok(false);
    }
    let owners: i64 = conn
        .query_row(
            "SELECT count(*) FROM members WHERE project_id = ?1 AND role = 'owner'",
            [project],
            |row| row.get(0),
        )
        .map_err(sql)?;
    Ok(owners <= 1)
}

/// Whether `who` is `login` or one of its agents (`login/claude`), whatever the case: the only authors a member may add
/// to a task's comments and activity, so nobody writes as another member.
pub fn is_own(who: &str, login: &str) -> bool {
    let (who, login) = (who.to_lowercase(), login.to_lowercase());
    who == login || who.strip_prefix(&login).is_some_and(|rest| rest.starts_with('/'))
}

/// `who` as one of `login`'s: kept when it is already, else `login/<slug>` ("Code Reviewer" sent by alice is
/// `alice/code-reviewer`). AVA does the same before sending (`real_authors` in the desktop app's `sync.rs`).
pub fn attributed(who: &str, login: &str) -> String {
    if is_own(who, login) {
        return who.to_owned();
    }
    let mut slug = String::new();
    for c in who.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    format!("{login}/{}", if slug.is_empty() { "agent" } else { slug })
}

/// Writes the comments and activity entries new to the task that are by neither `login` nor one of its agents as
/// `login`'s (`attributed`): a member only ever adds their own. Entries the task already has, or comments deleted from
/// it, keep whatever author they have. Comments keep their id.
fn attribute(data: &Map<String, Value>, stamps: &Map<String, Value>, fields: &mut Map<String, Value>, login: &str) {
    let list = |map: &Map<String, Value>, key: &str| -> Vec<Value> {
        map.get(key).and_then(Value::as_array).cloned().unwrap_or_default()
    };
    let rename = |entry: &mut Map<String, Value>, key: &str| {
        let who = entry.entry(key).or_insert(Value::Null);
        let name = who.as_str().unwrap_or_default();
        if !is_own(name, login) {
            *who = json!(attributed(name, login));
        }
    };
    let deleted: Vec<Value> = [list(stamps, "deletedComments"), list(fields, "deletedComments")].concat();
    let comments = list(data, "comments");
    if let Some(Value::Array(sent)) = fields.get_mut("comments") {
        for comment in sent {
            // A comment without an id is never merged.
            let Some(id) = comment.get("id") else { continue };
            let known = deleted.contains(id) || comments.iter().any(|c| c.get("id") == Some(id));
            if !known && let Some(comment) = comment.as_object_mut() {
                rename(comment, "author");
            }
        }
    }
    // The activity merges by the whole entry, as text: the same test here.
    let activity: Vec<String> = list(data, "activity").iter().map(Value::to_string).collect();
    if let Some(Value::Array(sent)) = fields.get_mut("activity") {
        for entry in sent {
            if !activity.contains(&entry.to_string())
                && let Some(entry) = entry.as_object_mut()
            {
                rename(entry, "actor");
            }
        }
    }
}

fn object(text: &str) -> Map<String, Value> {
    serde_json::from_str(text).unwrap_or_default()
}

/// Merges the fields one person sent into a task. Most fields: the latest write wins, field by field. Comments and
/// the activity log only grow (two people commenting at once both keep their comment); `deletedComments` lists the
/// comments their author removed, which stay removed.
pub fn merge(data: &mut Map<String, Value>, stamps: &mut Map<String, Value>, fields: &Map<String, Value>, now: u64) {
    let mut deleted: Vec<String> = stamps
        .get("deletedComments")
        .and_then(Value::as_array)
        .map(|ids| ids.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default();
    if let Some(ids) = fields.get("deletedComments").and_then(Value::as_array) {
        deleted.extend(ids.iter().filter_map(Value::as_str).map(str::to_owned));
        deleted.sort();
        deleted.dedup();
        stamps.insert("deletedComments".into(), json!(deleted));
    }
    for (key, value) in fields {
        match key.as_str() {
            "id" | "deletedComments" => {}
            "comments" => {
                let merged = union(data.get(key), value, |c| c.get("id").map(Value::to_string), "createdAt");
                data.insert(key.clone(), merged);
            }
            "activity" => {
                let merged = union(data.get(key), value, |a| Some(a.to_string()), "at");
                data.insert(key.clone(), merged);
            }
            _ => {
                let stamp = stamps.get(key).and_then(Value::as_u64).unwrap_or(0);
                if now >= stamp {
                    data.insert(key.clone(), value.clone());
                    stamps.insert(key.clone(), json!(now));
                }
            }
        }
    }
    if !deleted.is_empty()
        && let Some(Value::Array(comments)) = data.get_mut("comments")
    {
        comments.retain(|c| {
            !c.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| deleted.iter().any(|d| d == id))
        });
    }
}

/// Every item of both lists once, by `key`, sorted by the `by` field.
fn union(old: Option<&Value>, new: &Value, key: impl Fn(&Value) -> Option<String>, by: &str) -> Value {
    let mut items: Vec<Value> = old.and_then(Value::as_array).cloned().unwrap_or_default();
    for item in new.as_array().into_iter().flatten() {
        let k = key(item);
        if k.is_some() && !items.iter().any(|i| key(i) == k) {
            items.push(item.clone());
        }
    }
    items.sort_by_key(|i| i.get(by).and_then(Value::as_u64).unwrap_or(0));
    Value::Array(items)
}

/// An entry of the allowlist: a GitHub login, or `org:<name>` for everyone in that organisation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Allowed {
    pub entry: String,
    pub added_by: String,
    pub at: u64,
}

/// Something the audit log keeps: who did what, where.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub at: u64,
    pub actor: String,
    pub action: String,
    pub project: Option<String>,
    /// The project's name, while it exists.
    pub project_name: Option<String>,
    pub detail: String,
}

/// One of the server's admins; its owner claimed it with the setup code.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Admin {
    pub login: String,
    pub owner: bool,
    pub added_by: String,
    pub at: u64,
}

/// An admin signed in to the admin page.
#[derive(Debug, Clone)]
pub struct AdminSession {
    pub login: String,
    pub csrf: String,
}

/// A member's session, which their AVA carries instead of a GitHub token.
pub struct MemberSession {
    pub login: String,
    /// The token their sign-in through AVA Code's OAuth App left (`read:org` only): the server checks organisations
    /// with it. For a GitLab account, the grant its sign-in left (`gitlab:{json}`, gitlab.rs), for its groups.
    pub github: String,
    pub expires: u64,
}

impl Db {
    /// The server's owner, once someone claimed it.
    pub fn owner(&self) -> Result<Option<String>> {
        self.conn()
            .query_row("SELECT login FROM admins WHERE owner = 1", [], |row| row.get(0))
            .optional()
            .map_err(sql)
    }

    /// Makes `login` the owner, unless the server has one already: false then.
    pub fn claim_server(&self, login: &str, now: u64) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        let owned: bool = tx
            .query_row("SELECT 1 FROM admins WHERE owner = 1", [], |_| Ok(()))
            .optional()
            .map_err(sql)?
            .is_some();
        if owned {
            return Ok(false);
        }
        tx.execute(
            "INSERT OR REPLACE INTO admins (login, owner, added_by, at) VALUES (?1, 1, ?1, ?2)",
            params![login, now as i64],
        )
        .map_err(sql)?;
        tx.commit().map_err(sql)?;
        Ok(true)
    }

    pub fn admins(&self) -> Result<Vec<Admin>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT login, owner, added_by, at FROM admins ORDER BY owner DESC, login")
            .map_err(sql)?;
        statement
            .query_map([], |row| {
                Ok(Admin {
                    login: row.get(0)?,
                    owner: row.get(1)?,
                    added_by: row.get(2)?,
                    at: row.get::<_, i64>(3)? as u64,
                })
            })
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    pub fn is_admin(&self, login: &str) -> Result<bool> {
        self.conn()
            .query_row("SELECT 1 FROM admins WHERE login = ?1", params![login], |_| Ok(()))
            .optional()
            .map(|found| found.is_some())
            .map_err(sql)
    }

    /// Adds an admin; false when they were one already.
    pub fn add_admin(&self, login: &str, by: &str, now: u64) -> Result<bool> {
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO admins (login, owner, added_by, at) VALUES (?1, 0, ?2, ?3)",
                params![login, by, now as i64],
            )
            .map(|n| n > 0)
            .map_err(sql)
    }

    /// Removes an admin, never the owner; false when there was none to remove.
    pub fn remove_admin(&self, login: &str) -> Result<bool> {
        self.conn()
            .execute("DELETE FROM admins WHERE login = ?1 AND owner = 0", params![login])
            .map(|n| n > 0)
            .map_err(sql)
    }

    pub fn allowed(&self) -> Result<Vec<Allowed>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT entry, added_by, at FROM allowed ORDER BY entry")
            .map_err(sql)?;
        statement
            .query_map([], |row| {
                Ok(Allowed {
                    entry: row.get(0)?,
                    added_by: row.get(1)?,
                    at: row.get::<_, i64>(2)? as u64,
                })
            })
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Whether `entry` (a login, or `org:<name>`) is on the allowlist.
    pub fn is_allowed(&self, entry: &str) -> Result<bool> {
        self.conn()
            .query_row("SELECT 1 FROM allowed WHERE entry = ?1", params![entry], |_| Ok(()))
            .optional()
            .map(|found| found.is_some())
            .map_err(sql)
    }

    /// The organisations on the allowlist, without their `org:` prefix.
    pub fn allowed_orgs(&self) -> Result<Vec<String>> {
        Ok(self
            .allowed()?
            .into_iter()
            .filter_map(|a| a.entry.strip_prefix("org:").map(str::to_owned))
            .collect())
    }

    /// The GitLab groups on the allowlist, without their `group:` prefix.
    pub fn allowed_groups(&self) -> Result<Vec<String>> {
        Ok(self
            .allowed()?
            .into_iter()
            .filter_map(|a| a.entry.strip_prefix("group:").map(str::to_owned))
            .collect())
    }

    /// Adds an entry; false when it was there already.
    pub fn allow(&self, entry: &str, by: &str, now: u64) -> Result<bool> {
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO allowed (entry, added_by, at) VALUES (?1, ?2, ?3)",
                params![entry, by, now as i64],
            )
            .map(|n| n > 0)
            .map_err(sql)
    }

    /// Removes an entry; false when it was not there.
    pub fn disallow(&self, entry: &str) -> Result<bool> {
        self.conn()
            .execute("DELETE FROM allowed WHERE entry = ?1", params![entry])
            .map(|n| n > 0)
            .map_err(sql)
    }

    /// Keeps an entry of the audit log, and forgets those older than [`AUDIT_DAYS`].
    pub fn audit(&self, now: u64, actor: &str, action: &str, project: Option<&str>, detail: &str) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "INSERT INTO audit (at, actor, action, project_id, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![now as i64, actor, action, project, detail],
        )
        .map_err(sql)?;
        let oldest = now.saturating_sub(AUDIT_DAYS * 24 * 3600 * 1000);
        conn.execute("DELETE FROM audit WHERE at < ?1", params![oldest as i64])
            .map_err(sql)?;
        Ok(())
    }

    /// The latest entries of the audit log, newest first.
    pub fn audit_log(&self, limit: usize) -> Result<Vec<AuditEntry>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare(
                "SELECT a.at, a.actor, a.action, a.project_id, p.name, a.detail FROM audit a
                 LEFT JOIN projects p ON p.id = a.project_id ORDER BY a.id DESC LIMIT ?1",
            )
            .map_err(sql)?;
        statement
            .query_map(params![limit as i64], |row| {
                Ok(AuditEntry {
                    at: row.get::<_, i64>(0)? as u64,
                    actor: row.get(1)?,
                    action: row.get(2)?,
                    project: row.get(3)?,
                    project_name: row.get(4)?,
                    detail: row.get(5)?,
                })
            })
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Opens an admin's session; `token_hash` is the hash of the cookie's token, which is never stored itself.
    pub fn open_session(&self, token_hash: &str, login: &str, csrf: &str, expires: u64) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "INSERT OR REPLACE INTO admin_sessions (token_hash, login, csrf, expires) VALUES (?1, ?2, ?3, ?4)",
            params![token_hash, login, csrf, expires as i64],
        )
        .map_err(sql)?;
        Ok(())
    }

    /// The session of a cookie's token hash, while it has not expired.
    pub fn session(&self, token_hash: &str, now: u64) -> Result<Option<AdminSession>> {
        let conn = self.conn();
        conn.execute("DELETE FROM admin_sessions WHERE expires < ?1", params![now as i64])
            .map_err(sql)?;
        conn.query_row(
            "SELECT login, csrf FROM admin_sessions WHERE token_hash = ?1",
            params![token_hash],
            |row| {
                Ok(AdminSession {
                    login: row.get(0)?,
                    csrf: row.get(1)?,
                })
            },
        )
        .optional()
        .map_err(sql)
    }

    pub fn close_session(&self, token_hash: &str) -> Result<()> {
        self.conn()
            .execute("DELETE FROM admin_sessions WHERE token_hash = ?1", params![token_hash])
            .map(|_| ())
            .map_err(sql)
    }

    /// Opens a member's session; `token_hash` is the hash of the token AVA keeps, which is never stored itself.
    pub fn open_member_session(&self, token_hash: &str, login: &str, github: &str, expires: u64) -> Result<()> {
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO member_sessions (token_hash, login, github, expires) VALUES (?1, ?2, ?3, ?4)",
                params![token_hash, login, github, expires as i64],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// The member session of a token hash, while it has not expired.
    pub fn member_session(&self, token_hash: &str, now: u64) -> Result<Option<MemberSession>> {
        let conn = self.conn();
        conn.execute("DELETE FROM member_sessions WHERE expires < ?1", params![now as i64])
            .map_err(sql)?;
        conn.query_row(
            "SELECT login, github, expires FROM member_sessions WHERE token_hash = ?1",
            params![token_hash],
            |row| {
                Ok(MemberSession {
                    login: row.get(0)?,
                    github: row.get(1)?,
                    expires: row.get::<_, i64>(2)? as u64,
                })
            },
        )
        .optional()
        .map_err(sql)
    }

    pub fn renew_member_session(&self, token_hash: &str, expires: u64) -> Result<()> {
        self.conn()
            .execute(
                "UPDATE member_sessions SET expires = ?2 WHERE token_hash = ?1",
                params![token_hash, expires as i64],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// Keeps a session's refreshed GitLab grant, in the place of the one it replaces.
    pub fn set_member_grant(&self, token_hash: &str, grant: &str) -> Result<()> {
        self.conn()
            .execute(
                "UPDATE member_sessions SET github = ?2 WHERE token_hash = ?1",
                params![token_hash, grant],
            )
            .map(|_| ())
            .map_err(sql)
    }

    /// Ends a member's session; whether there was one.
    pub fn close_member_session(&self, token_hash: &str) -> Result<bool> {
        self.conn()
            .execute("DELETE FROM member_sessions WHERE token_hash = ?1", params![token_hash])
            .map(|n| n > 0)
            .map_err(sql)
    }

    /// How much the server holds, for the admin page.
    pub fn counts(&self) -> Result<(u64, u64, u64)> {
        self.conn()
            .query_row(
                "SELECT (SELECT count(*) FROM projects), (SELECT count(DISTINCT login) FROM members),
                        (SELECT count(*) FROM tasks WHERE deleted = 0)",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)? as u64,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)? as u64,
                    ))
                },
            )
            .map_err(sql)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        Db::open(":memory:").unwrap()
    }

    fn fields(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn the_latest_write_wins_field_by_field() {
        let db = db();
        let id = db
            .create_project(
                "Store",
                Some("halden/store"),
                "alice",
                &[json!({"id": "t1", "title": "A", "status": "todo"})],
                &["t1".into()],
                10,
            )
            .unwrap();
        db.update_task(&id, "t1", &fields(json!({"title": "B"})), "alice", 20)
            .unwrap()
            .unwrap();
        let task = db
            .update_task(&id, "t1", &fields(json!({"status": "done"})), "alice", 21)
            .unwrap()
            .unwrap();
        assert_eq!(task["title"], "B", "a change to another field keeps this one");
        assert_eq!(task["status"], "done");
        let stale = db
            .update_task(&id, "t1", &fields(json!({"title": "old"})), "alice", 15)
            .unwrap()
            .unwrap();
        assert_eq!(stale["title"], "B", "an older write loses");
    }

    #[test]
    fn comments_add_up_and_deleted_ones_stay_deleted() {
        let mut data = Map::new();
        let mut stamps = Map::new();
        let a = json!({"id": "c1", "body": "a", "createdAt": 1});
        let b = json!({"id": "c2", "body": "b", "createdAt": 2});
        merge(&mut data, &mut stamps, &fields(json!({"comments": [a]})), 1);
        merge(&mut data, &mut stamps, &fields(json!({"comments": [b]})), 2);
        assert_eq!(
            data["comments"].as_array().unwrap().len(),
            2,
            "both people keep their comment"
        );
        merge(&mut data, &mut stamps, &fields(json!({"deletedComments": ["c1"]})), 3);
        merge(
            &mut data,
            &mut stamps,
            &fields(json!({"comments": [json!({"id": "c1", "createdAt": 1})]})),
            4,
        );
        let ids: Vec<&str> = data["comments"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["c2"]);
    }

    #[test]
    fn a_deleted_task_stays_deleted() {
        let db = db();
        let id = db
            .create_project("P", None, "alice", &[json!({"id": "t1", "title": "A"})], &[], 1)
            .unwrap();
        db.delete_task(&id, "t1").unwrap();
        assert!(
            db.update_task(&id, "t1", &fields(json!({"title": "B"})), "alice", 2)
                .unwrap()
                .is_none()
        );
        assert!(db.tasks(&id).unwrap().is_empty());
    }

    #[test]
    fn one_agent_at_a_time_holds_a_task() {
        let db = db();
        let id = db.create_project("P", None, "alice", &[], &[], 1).unwrap();
        let claim = |login: &str, session: &str| Claim {
            task_id: "t1".into(),
            login: login.into(),
            agent: "claude".into(),
            session: session.into(),
            at: 100,
            heartbeat: 0,
        };
        assert!(db.claim(&id, claim("alice", "feat-a"), 100).unwrap().is_ok());
        let taken = db.claim(&id, claim("bob", "feat-b"), 200).unwrap();
        assert_eq!(taken.unwrap_err().login, "alice", "bob's agent learns who holds it");
        assert!(
            db.claim(&id, claim("alice", "feat-a"), 300).unwrap().is_ok(),
            "claiming again renews"
        );
        // Without a heartbeat for 15 minutes, the task is free again.
        let later = 300 + CLAIM_TTL_MS + 1;
        assert!(db.claims(&id, later).unwrap().is_empty());
        assert!(db.claim(&id, claim("bob", "feat-b"), later).unwrap().is_ok());
        assert!(
            !db.release(&id, "t1", "alice", false).unwrap(),
            "only the holder releases"
        );
        assert!(db.release(&id, "t1", "alice", true).unwrap(), "or anyone forcing it");
    }

    #[test]
    fn heartbeats_keep_claims_alive() {
        let db = db();
        let id = db.create_project("P", None, "alice", &[], &[], 1).unwrap();
        let claim = Claim {
            task_id: "t1".into(),
            login: "alice".into(),
            agent: "codex".into(),
            session: "feat".into(),
            at: 0,
            heartbeat: 0,
        };
        db.claim(&id, claim, 0).unwrap().unwrap();
        assert_eq!(db.heartbeat(&id, "alice", &["feat".into()], CLAIM_TTL_MS).unwrap(), 1);
        assert_eq!(db.claims(&id, CLAIM_TTL_MS * 2 - 1).unwrap().len(), 1);
    }

    #[test]
    fn a_project_keeps_an_owner() {
        let db = db();
        let id = db.create_project("P", None, "alice", &[], &[], 1).unwrap();
        assert!(db.set_member(&id, "alice", Role::Member).is_err());
        assert!(db.remove_member(&id, "alice").is_err());
        db.set_member(&id, "bob", Role::Owner).unwrap();
        db.set_member(&id, "alice", Role::Member).unwrap();
        assert_eq!(db.role(&id, "alice").unwrap(), Some(Role::Member));
    }

    #[test]
    fn owners_stepping_down_at_once_leave_one() {
        let db = db();
        for _ in 0..50 {
            let id = db.create_project("P", None, "alice", &[], &[], 1).unwrap();
            db.set_member(&id, "bob", Role::Owner).unwrap();
            std::thread::scope(|s| {
                s.spawn(|| db.set_member(&id, "alice", Role::Viewer));
                s.spawn(|| db.remove_member(&id, "bob"));
            });
            let members = db.members(&id).unwrap();
            assert_eq!(members.iter().filter(|m| m.role == Role::Owner).count(), 1);
        }
    }

    #[test]
    fn the_last_stamp_is_the_latest_stored() {
        let db = db();
        assert_eq!(db.last_stamp().unwrap(), 0);
        let id = db
            .create_project("P", None, "alice", &[json!({"id": "t1", "title": "A"})], &[], 10)
            .unwrap();
        assert_eq!(db.last_stamp().unwrap(), 10);
        db.update_task(
            &id,
            "t1",
            &fields(json!({"title": "B", "deletedComments": ["c"]})),
            "alice",
            500,
        )
        .unwrap()
        .unwrap();
        assert_eq!(db.last_stamp().unwrap(), 500);
    }

    #[test]
    fn new_entries_are_by_their_sender() {
        let db = db();
        let old = json!({"id": "c0", "author": "carol", "createdAt": 1});
        let id = db
            .create_project("P", None, "alice", &[json!({"id": "t1", "comments": [old]})], &[], 1)
            .unwrap();
        let mine = json!({"comments": [old, {"id": "c1", "author": "Bob", "createdAt": 2}],
            "activity": [{"at": 2, "actor": "bob/claude", "action": "status"}]});
        let task = db.update_task(&id, "t1", &fields(mine), "bob", 2).unwrap().unwrap();
        assert_eq!(
            task["comments"][0]["author"], "carol",
            "an entry already there keeps its author"
        );
        assert_eq!(task["comments"][1]["author"], "Bob");
        assert_eq!(task["activity"][0]["actor"], "bob/claude");
        // Someone else's name, or a name of AVA's an older version sent as is: written as Bob's.
        let forged = json!({"comments": [{"id": "c2", "author": "alice", "createdAt": 3}],
            "activity": [{"at": 3, "actor": "bobby/claude", "action": "status"},
                {"at": 3, "actor": "Code Reviewer", "action": "status"}, {"at": 3, "action": "status"}]});
        let task = db.update_task(&id, "t1", &fields(forged), "bob", 3).unwrap().unwrap();
        assert_eq!(task["comments"][2]["id"], "c2");
        assert_eq!(task["comments"][2]["author"], "bob/alice");
        let actors: Vec<&str> = task["activity"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|a| a["actor"].as_str())
            .collect();
        assert_eq!(
            actors,
            ["bob/claude", "bob/bobby-claude", "bob/code-reviewer", "bob/agent"]
        );
        db.update_task(&id, "t1", &fields(json!({"deletedComments": ["c0"]})), "carol", 4)
            .unwrap()
            .unwrap();
        let stale = json!({"comments": [old, {"id": "c3", "author": "bob", "createdAt": 5}]});
        let task = db.update_task(&id, "t1", &fields(stale), "bob", 5).unwrap().unwrap();
        assert!(
            task["comments"].as_array().unwrap().iter().all(|c| c["id"] != "c0"),
            "a comment deleted meanwhile is not new"
        );
    }
}
