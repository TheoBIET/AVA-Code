//! The admin console's API, `/api/admin/*`: what the web console (`apps/console`, served at `/`) shows and changes.
//!
//! The same sessions as the admin pages: an `HttpOnly` cookie, and the session's CSRF token in an `X-CSRF-Token`
//! header on every change. A development server (fixed tokens, open to all) has no admin: its console is open, as
//! `dev`, and says so.
//!
//! What it reads is the server's own: projects, members, tasks and their activity, claims, the audit log, and the
//! agents' usage when the server collects it. Never a task's content beyond its title.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::header::SET_COOKIE;
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures::Stream;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use crate::admin::{self, Provider, Purpose, SignedIn, Start, Step};
use crate::db::{Db, sql};
use crate::usage::{UsageFilter, UsageRow};
use crate::{ApiError, AppState};

type Shared = State<Arc<AppState>>;
type ApiResult = Result<Json<Value>, ApiError>;

/// Activity items one request returns, at most.
const ACTIVITY_MAX: usize = 500;
/// The days the overview's costs cover.
const COST_DAYS: u64 = 30;
const DAY_MS: u64 = 24 * 3600 * 1000;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/admin/state", get(state))
        .route("/api/admin/setup", post(setup))
        .route("/api/admin/login", post(login))
        .route("/api/admin/device", get(device))
        .route("/api/admin/logout", post(logout))
        .route("/api/admin/overview", get(overview))
        .route("/api/admin/projects", get(projects))
        .route("/api/admin/projects/{id}", get(project))
        .route("/api/admin/people", get(people))
        .route("/api/admin/costs", get(costs))
        .route("/api/admin/activity", get(activity))
        .route("/api/admin/settings", get(settings).put(set_settings))
        .route("/api/admin/allowed", post(allow).delete(disallow))
        .route("/api/admin/admins", post(add_admin).delete(remove_admin))
        .route("/api/admin/usage", axum::routing::delete(delete_usage))
        .route("/api/admin/events", get(events))
}

/// The admin a request comes from.
struct Admin {
    login: String,
    csrf: String,
}

fn unauthorized() -> ApiError {
    ApiError::coded(StatusCode::UNAUTHORIZED, "Sign in to the console.", "signed-out")
}

/// The signed-in admin; anyone on a development server.
fn admin(s: &AppState, headers: &HeaderMap) -> Result<Admin, ApiError> {
    if s.access.open {
        return Ok(Admin {
            login: "dev".into(),
            csrf: "dev".into(),
        });
    }
    let session = admin::session(s, headers).ok_or_else(unauthorized)?;
    Ok(Admin {
        login: session.login,
        csrf: session.csrf,
    })
}

/// The signed-in admin, for a change: the request carries the session's CSRF token.
fn changing(s: &AppState, headers: &HeaderMap) -> Result<Admin, ApiError> {
    let admin = admin(s, headers)?;
    let sent = headers.get("x-csrf-token").and_then(|v| v.to_str().ok());
    if sent != Some(admin.csrf.as_str()) {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "This page is stale: reload it."));
    }
    Ok(admin)
}

fn internal(e: String) -> ApiError {
    ApiError::internal(e)
}

/// A day, `YYYY-MM-DD`, in UTC.
fn day(ms: u64) -> String {
    admin::utc(ms)[..10].to_owned()
}

// Signing in.

/// Where the console stands: `dev` (open, no admin), `setup` (waiting for its owner), `signin` or `admin`.
async fn state(State(s): Shared, headers: HeaderMap) -> Json<Value> {
    let version = env!("CARGO_PKG_VERSION");
    if s.access.open {
        return Json(json!({ "mode": "dev", "login": "dev", "csrf": "dev", "owner": null, "version": version }));
    }
    if s.setup_code().is_some() {
        return Json(json!({ "mode": "setup", "version": version, "gitlab": gitlab_host(&s) }));
    }
    match admin::session(&s, &headers) {
        Some(session) => Json(json!({
            "mode": "admin",
            "login": session.login,
            "csrf": session.csrf,
            "owner": s.db.owner().ok().flatten(),
            "version": version,
        })),
        None => Json(json!({ "mode": "signin", "version": version, "gitlab": gitlab_host(&s) })),
    }
}

/// The GitLab instance admins may sign in with, when the server has an application on it.
fn gitlab_host(s: &AppState) -> Option<String> {
    (!s.access.gitlab_client_id.is_empty()).then(|| crate::gitlab::host_of(&s.access.gitlab_web))
}

/// Starts a GitHub (or GitLab) sign-in: the device cookie, and the code to enter on the provider's site.
async fn begin(s: &AppState, headers: &HeaderMap, purpose: Purpose, provider: Provider) -> Result<Response, ApiError> {
    let token = match admin::begin_device_on(s, purpose, provider).await {
        Start::Started(token) => token,
        Start::Busy => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-ins under way. Try again in a few minutes.",
            ));
        }
        Start::Unavailable => {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                match provider {
                    Provider::GitHub => "This server has no GitHub OAuth App: set AVA_SYNC_GITHUB_CLIENT_ID.",
                    Provider::GitLab => "This server has no GitLab application: set AVA_SYNC_GITLAB_CLIENT_ID.",
                },
            ));
        }
        Start::GitHubDown => {
            return Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                &format!("{} did not answer. Try again in a moment.", provider.name()),
            ));
        }
    };
    let device = s
        .devices
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&admin::hash(&token))
        .cloned();
    let Some(device) = device else {
        return Err(internal("a new sign-in vanished".into()));
    };
    let mut response = Json(json!({
        "status": "waiting",
        "userCode": device.user_code,
        "verificationUri": device.verification_uri,
        "provider": device.provider.key(),
    }))
    .into_response();
    response.headers_mut().insert(
        SET_COOKIE,
        admin::set_cookie(headers, admin::DEVICE_COOKIE, &token, 900),
    );
    Ok(response)
}

#[derive(Deserialize)]
struct SetupBody {
    code: String,
    /// `gitlab`; GitHub otherwise.
    #[serde(default)]
    provider: Option<String>,
}

async fn setup(State(s): Shared, headers: HeaderMap, Json(body): Json<SetupBody>) -> Result<Response, ApiError> {
    match admin::check_setup_code(&s, &body.code) {
        None => Err(ApiError::coded(
            StatusCode::CONFLICT,
            "This server already has an owner.",
            "set-up",
        )),
        Some(false) => Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "This is not the setup code. Copy it from the server's latest logs.",
        )),
        Some(true) => begin(&s, &headers, Purpose::Setup, Provider::named(body.provider.as_deref())).await,
    }
}

async fn login(State(s): Shared, headers: HeaderMap, body: Option<Json<Value>>) -> Result<Response, ApiError> {
    if s.access.open || s.setup_code().is_some() {
        return Err(ApiError::coded(
            StatusCode::CONFLICT,
            "This server has no sign-in yet.",
            "setup-required",
        ));
    }
    let provider = Provider::named(body.as_ref().and_then(|Json(b)| b["provider"].as_str()));
    begin(&s, &headers, Purpose::SignIn, provider).await
}

/// How the browser's GitHub sign-in goes: `none`, `waiting` (with the code), `failed` (with why) or `done`.
async fn device(State(s): Shared, headers: HeaderMap) -> Response {
    let failed = |error: &str| Json(json!({ "status": "failed", "error": error })).into_response();
    match admin::step_device(&s, &headers).await {
        Step::Missing => Json(json!({ "status": "none" })).into_response(),
        Step::Failed(message) => failed(message),
        Step::Waiting(device) => Json(json!({
            "status": "waiting",
            "userCode": device.user_code,
            "verificationUri": device.verification_uri,
            "provider": device.provider.key(),
        }))
        .into_response(),
        Step::Token(purpose, token) => match admin::finish_sign_in(&s, purpose, &token).await {
            SignedIn::Session(login, session) => {
                let mut response = Json(json!({ "status": "done", "login": login })).into_response();
                admin::session_cookies(&headers, response.headers_mut(), &session);
                response
            }
            SignedIn::Unknown => failed("GitHub or GitLab did not say who you are."),
            SignedIn::NotAdmin(login) => failed(&format!("{login} is not one of this server's admins.")),
            SignedIn::Failed => failed("The sign-in failed. Try again."),
        },
    }
}

async fn logout(State(s): Shared, headers: HeaderMap) -> Result<Response, ApiError> {
    let admin = changing(&s, &headers)?;
    if let Some(token) = admin::cookie(&headers, admin::SESSION_COOKIE) {
        let _ = s.db.close_session(&admin::hash(&token));
    }
    s.audit(&admin.login, "admin.signed-out", None, "");
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, admin::set_cookie(&headers, admin::SESSION_COOKIE, "", 0));
    Ok(response)
}

// What the server holds.

/// A shared project as the console lists it.
struct ProjectRow {
    id: String,
    name: String,
    repo: Option<String>,
    created_at: u64,
}

/// One thing that happened: an entry of the audit log, or of a task's activity.
#[derive(Clone)]
struct Item {
    at: u64,
    kind: &'static str,
    actor: String,
    action: String,
    project: Option<String>,
    task: Option<String>,
    task_title: Option<String>,
    from: Option<String>,
    to: Option<String>,
    detail: String,
}

impl Item {
    /// Who acted, the person: `theo/claude` is theo's agent.
    fn person(&self) -> &str {
        self.actor.split('/').next().unwrap_or("")
    }

    fn json(&self, names: &HashMap<String, String>) -> Value {
        let agent = self.actor.split_once('/').map(|(_, agent)| agent);
        json!({
            "at": self.at,
            "kind": self.kind,
            "actor": self.person(),
            "agent": agent,
            "action": self.action,
            "project": self.project,
            "projectName": self.project.as_ref().and_then(|p| names.get(p)),
            "task": self.task,
            "taskTitle": self.task_title,
            "from": self.from,
            "to": self.to,
            "detail": self.detail,
        })
    }
}

impl Db {
    fn all_projects(&self) -> crate::db::Result<Vec<ProjectRow>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT id, name, repo, created_at FROM projects ORDER BY name COLLATE NOCASE")
            .map_err(sql)?;
        statement
            .query_map([], |row| {
                Ok(ProjectRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    repo: row.get(2)?,
                    created_at: row.get::<_, i64>(3)? as u64,
                })
            })
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Every project's members: project → (login, role).
    fn all_members(&self) -> crate::db::Result<Vec<(String, String, String)>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT project_id, login, role FROM members ORDER BY login")
            .map_err(sql)?;
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Every task still on a board, with its project.
    fn all_tasks(&self) -> crate::db::Result<Vec<(String, Value)>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare("SELECT project_id, data FROM tasks WHERE deleted = 0")
            .map_err(sql)?;
        let rows = statement
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(sql)?
            .filter_map(Result::ok)
            .filter_map(|(project, text)| Some((project, serde_json::from_str(&text).ok()?)))
            .collect();
        Ok(rows)
    }

    /// The audit log, newest first, from `before` back.
    fn audit_items(&self, before: u64, limit: usize) -> crate::db::Result<Vec<Item>> {
        let conn = self.conn();
        let mut statement = conn
            .prepare(
                "SELECT at, actor, action, project_id, detail FROM audit WHERE at < ?1 ORDER BY at DESC, id DESC
                 LIMIT ?2",
            )
            .map_err(sql)?;
        statement
            .query_map(params![before.min(i64::MAX as u64) as i64, limit as i64], |row| {
                Ok(Item {
                    at: row.get::<_, i64>(0)? as u64,
                    kind: "audit",
                    actor: row.get(1)?,
                    action: row.get(2)?,
                    project: row.get(3)?,
                    task: None,
                    task_title: None,
                    from: None,
                    to: None,
                    detail: row.get(4)?,
                })
            })
            .map_err(sql)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql)
    }

    /// Every live claim on the server: (project, claim).
    fn all_claims(&self, now: u64) -> crate::db::Result<Vec<(String, crate::db::Claim)>> {
        let mut all = Vec::new();
        for project in self.all_projects()? {
            for claim in self.claims(&project.id, now)? {
                all.push((project.id.clone(), claim));
            }
        }
        Ok(all)
    }

    fn usage_rows(&self) -> crate::db::Result<u64> {
        self.conn()
            .query_row("SELECT count(*) FROM usage", [], |row| row.get::<_, i64>(0))
            .map(|n| n as u64)
            .map_err(sql)
    }
}

/// The activity entries of tasks, newest first.
fn task_items(tasks: &[(String, Value)]) -> Vec<Item> {
    let mut items = Vec::new();
    for (project, task) in tasks {
        let Some(entries) = task["activity"].as_array() else {
            continue;
        };
        let text = |v: &Value| match v {
            Value::String(s) => Some(s.clone()),
            Value::Null => None,
            other => Some(other.to_string()),
        };
        for entry in entries {
            items.push(Item {
                at: entry["at"].as_u64().unwrap_or(0),
                kind: "task",
                actor: entry["actor"].as_str().unwrap_or("").to_owned(),
                action: entry["action"].as_str().unwrap_or("").to_owned(),
                project: Some(project.clone()),
                task: task["id"].as_str().map(str::to_owned),
                task_title: task["title"].as_str().map(str::to_owned),
                from: text(&entry["from"]),
                to: text(&entry["to"]),
                detail: String::new(),
            });
        }
    }
    items
}

/// Everything that happened before `before`, newest first: the audit log and the tasks' activity, merged.
fn timeline(s: &AppState, tasks: &[(String, Value)], before: u64, limit: usize) -> Result<Vec<Item>, ApiError> {
    let mut items = s.db.audit_items(before, limit).map_err(internal)?;
    items.extend(task_items(tasks).into_iter().filter(|i| i.at < before));
    items.sort_by_key(|i| std::cmp::Reverse(i.at));
    Ok(items)
}

fn names(projects: &[ProjectRow]) -> HashMap<String, String> {
    projects.iter().map(|p| (p.id.clone(), p.name.clone())).collect()
}

/// Tasks by status.
fn by_status<'a>(tasks: impl Iterator<Item = &'a Value>) -> BTreeMap<String, u64> {
    let mut counts = BTreeMap::new();
    for task in tasks {
        if task["archived"].as_bool() == Some(true) {
            continue;
        }
        let status = task["status"].as_str().unwrap_or("backlog").to_owned();
        *counts.entry(status).or_insert(0) += 1;
    }
    counts
}

fn usage(s: &AppState, filter: &UsageFilter) -> Result<Vec<UsageRow>, ApiError> {
    s.db.usage(filter).map_err(internal)
}

fn since(s: &AppState, days: u64) -> UsageFilter {
    UsageFilter {
        from: Some(day(s.wall().saturating_sub(days.saturating_sub(1) * DAY_MS))),
        ..UsageFilter::default()
    }
}

/// Live claims as the console shows them: who works on what, in which project.
fn working(claims: &[(String, crate::db::Claim)], tasks: &[(String, Value)], names: &HashMap<String, String>) -> Value {
    let title = |project: &str, id: &str| {
        tasks
            .iter()
            .find(|(p, t)| p == project && t["id"].as_str() == Some(id))
            .and_then(|(_, t)| t["title"].as_str())
            .map(str::to_owned)
    };
    claims
        .iter()
        .map(|(project, claim)| {
            json!({
                "project": project,
                "projectName": names.get(project),
                "task": claim.task_id,
                "taskTitle": title(project, &claim.task_id),
                "login": claim.login,
                "agent": claim.agent,
                "session": claim.session,
                "at": claim.at,
                "heartbeat": claim.heartbeat,
            })
        })
        .collect()
}

async fn overview(State(s): Shared, headers: HeaderMap) -> ApiResult {
    admin(&s, &headers)?;
    let projects = s.db.all_projects().map_err(internal)?;
    let names = names(&projects);
    let tasks = s.db.all_tasks().map_err(internal)?;
    let members = s.db.all_members().map_err(internal)?;
    let claims = s.db.all_claims(s.wall()).map_err(internal)?;
    let people: HashSet<&str> = members.iter().map(|(_, login, _)| login.as_str()).collect();
    let rows = usage(&s, &since(&s, COST_DAYS))?;
    let today = day(s.wall());
    let mut days: BTreeMap<String, (f64, f64, f64)> = BTreeMap::new();
    for n in 0..COST_DAYS {
        days.insert(day(s.wall().saturating_sub(n * DAY_MS)), (0.0, 0.0, 0.0));
    }
    let mut per_project: HashMap<String, f64> = HashMap::new();
    let mut per_person: HashMap<String, f64> = HashMap::new();
    let (mut total, mut tokens, mut on_day) = (0.0, 0u64, 0.0);
    for row in &rows {
        total += row.cost;
        tokens += row.input + row.output + row.cache_read + row.cache_write;
        if row.day == today {
            on_day += row.cost;
        }
        let entry = days.entry(row.day.clone()).or_insert((0.0, 0.0, 0.0));
        entry.0 += row.cost;
        match row.agent.as_str() {
            "claude" => entry.1 += row.cost,
            "codex" => entry.2 += row.cost,
            _ => {}
        }
        *per_project.entry(row.project.clone().unwrap_or_default()).or_default() += row.cost;
        *per_person.entry(row.login.clone().unwrap_or_default()).or_default() += row.cost;
    }
    let top = |map: HashMap<String, f64>, label: &dyn Fn(&str) -> Value| {
        let mut list: Vec<(String, f64)> = map.into_iter().collect();
        list.sort_by(|a, b| b.1.total_cmp(&a.1));
        list.into_iter()
            .take(5)
            .map(|(key, cost)| json!({ "key": key, "label": label(&key), "cost": cost }))
            .collect::<Vec<_>>()
    };
    let recent = timeline(&s, &tasks, u64::MAX, 12)?;
    let admins = s.db.admins().map_err(internal)?.len();
    let allowed = s.db.allowed().map_err(internal)?.len();
    Ok(Json(json!({
        "counts": {
            "projects": projects.len(),
            "people": people.len(),
            "tasks": tasks.iter().filter(|(_, t)| t["archived"].as_bool() != Some(true)).count(),
            "admins": admins,
            "allowed": allowed,
            "working": claims.len(),
        },
        "tasks": by_status(tasks.iter().map(|(_, t)| t)),
        "working": working(&claims, &tasks, &names),
        "costs": {
            "collects": s.db.collects_usage().map_err(internal)?,
            "days": COST_DAYS,
            "total": total,
            "today": on_day,
            "tokens": tokens,
            "byDay": days.into_iter().map(|(day, (cost, claude, codex))| json!({
                "day": day, "cost": cost, "claude": claude, "codex": codex,
            })).collect::<Vec<_>>(),
            "projects": top(per_project, &|id| json!(names.get(id))),
            "people": top(per_person, &|login| json!(login)),
        },
        "activity": recent.iter().take(12).map(|i| i.json(&names)).collect::<Vec<_>>(),
    })))
}

async fn projects(State(s): Shared, headers: HeaderMap) -> ApiResult {
    admin(&s, &headers)?;
    let projects = s.db.all_projects().map_err(internal)?;
    let tasks = s.db.all_tasks().map_err(internal)?;
    let members = s.db.all_members().map_err(internal)?;
    let claims = s.db.all_claims(s.wall()).map_err(internal)?;
    let rows = usage(&s, &since(&s, COST_DAYS))?;
    let items = task_items(&tasks);
    let list: Vec<Value> = projects
        .iter()
        .map(|p| {
            let own = || tasks.iter().filter(|(id, _)| *id == p.id).map(|(_, t)| t);
            let last = items
                .iter()
                .filter(|i| i.project.as_deref() == Some(p.id.as_str()))
                .map(|i| i.at)
                .max();
            json!({
                "id": p.id,
                "name": p.name,
                "repo": p.repo,
                "createdAt": p.created_at,
                "members": members.iter().filter(|(id, _, _)| *id == p.id)
                    .map(|(_, login, role)| json!({ "login": login, "role": role })).collect::<Vec<_>>(),
                "tasks": own().filter(|t| t["archived"].as_bool() != Some(true)).count(),
                "byStatus": by_status(own()),
                "working": claims.iter().filter(|(id, _)| *id == p.id).count(),
                "lastActivity": last,
                "cost": rows.iter().filter(|r| r.project.as_deref() == Some(p.id.as_str()))
                    .map(|r| r.cost).sum::<f64>(),
            })
        })
        .collect();
    Ok(Json(json!({ "projects": list, "costDays": COST_DAYS })))
}

async fn project(State(s): Shared, headers: HeaderMap, Path(id): Path<String>) -> ApiResult {
    admin(&s, &headers)?;
    let projects = s.db.all_projects().map_err(internal)?;
    let Some(info) = projects.iter().find(|p| p.id == id) else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "No shared project with this id."));
    };
    let names = names(&projects);
    let all = s.db.all_tasks().map_err(internal)?;
    let tasks: Vec<(String, Value)> = all.into_iter().filter(|(p, _)| *p == id).collect();
    let claims: Vec<_> =
        s.db.claims(&id, s.wall())
            .map_err(internal)?
            .into_iter()
            .map(|c| (id.clone(), c))
            .collect();
    let mut items = timeline(&s, &tasks, u64::MAX, ACTIVITY_MAX)?;
    items.retain(|i| i.project.as_deref() == Some(id.as_str()));
    items.truncate(60);
    let rows = usage(
        &s,
        &UsageFilter {
            project: Some(id.clone()),
            ..since(&s, 90)
        },
    )?;
    let list: Vec<Value> = tasks
        .iter()
        .filter(|(_, t)| t["archived"].as_bool() != Some(true))
        .map(|(_, t)| {
            json!({
                "id": t["id"], "title": t["title"], "status": t["status"], "priority": t["priority"],
                "type": t["type"], "assignees": t["assignees"], "number": t["number"],
                "updatedAt": t["activity"].as_array().and_then(|a| a.iter().filter_map(|e| e["at"].as_u64()).max()),
            })
        })
        .collect();
    Ok(Json(json!({
        "project": { "id": info.id, "name": info.name, "repo": info.repo, "createdAt": info.created_at },
        "members": s.db.members(&id).map_err(internal)?,
        "requests": s.db.requests(&id).map_err(internal)?,
        "tasks": list,
        "workflow": s.db.workflow(&id).map_err(internal)?,
        "byStatus": by_status(tasks.iter().map(|(_, t)| t)),
        "working": working(&claims, &tasks, &names),
        "activity": items.iter().map(|i| i.json(&names)).collect::<Vec<_>>(),
        "usage": rows,
    })))
}

async fn people(State(s): Shared, headers: HeaderMap) -> ApiResult {
    admin(&s, &headers)?;
    let projects = s.db.all_projects().map_err(internal)?;
    let names = names(&projects);
    let members = s.db.all_members().map_err(internal)?;
    let admins = s.db.admins().map_err(internal)?;
    let allowed = s.db.allowed().map_err(internal)?;
    let tasks = s.db.all_tasks().map_err(internal)?;
    let claims = s.db.all_claims(s.wall()).map_err(internal)?;
    let rows = usage(&s, &since(&s, COST_DAYS))?;
    let items = timeline(&s, &tasks, u64::MAX, 2000)?;
    let mut logins: Vec<String> = members
        .iter()
        .map(|(_, login, _)| login.clone())
        .chain(admins.iter().map(|a| a.login.clone()))
        .chain(
            allowed
                .iter()
                .filter(|a| !a.entry.starts_with("org:"))
                .map(|a| a.entry.clone()),
        )
        .chain(rows.iter().filter_map(|r| r.login.clone()))
        .collect();
    logins.sort();
    logins.dedup();
    let list: Vec<Value> = logins
        .iter()
        .map(|login| {
            let mine = |i: &&Item| i.person() == login;
            let done = items
                .iter()
                .filter(mine)
                .filter(|i| i.kind == "task" && i.action == "status" && i.to.as_deref() == Some("done"))
                .count();
            json!({
                "login": login,
                "admin": admins.iter().any(|a| &a.login == login),
                "owner": admins.iter().any(|a| &a.login == login && a.owner),
                "allowed": allowed.iter().any(|a| &a.entry == login),
                "projects": members.iter().filter(|(_, l, _)| l == login).map(|(p, _, role)| json!({
                    "id": p, "name": names.get(p), "role": role,
                })).collect::<Vec<_>>(),
                "lastSeen": items.iter().filter(mine).map(|i| i.at).max(),
                "actions": items.iter().filter(mine).count(),
                "done": done,
                "working": claims.iter().filter(|(_, c)| &c.login == login).count(),
                "cost": rows.iter().filter(|r| r.login.as_deref() == Some(login.as_str())).map(|r| r.cost).sum::<f64>(),
            })
        })
        .collect();
    let orgs: Vec<&str> = allowed.iter().filter_map(|a| a.entry.strip_prefix("org:")).collect();
    Ok(Json(json!({ "people": list, "orgs": orgs, "costDays": COST_DAYS })))
}

#[derive(Deserialize, Default)]
struct CostQuery {
    from: Option<String>,
    to: Option<String>,
    project: Option<String>,
    login: Option<String>,
    agent: Option<String>,
    model: Option<String>,
}

/// The usage the filters pick, a row per project, person, day, agent and model: the console adds them up its way.
async fn costs(State(s): Shared, headers: HeaderMap, Query(query): Query<CostQuery>) -> ApiResult {
    admin(&s, &headers)?;
    let blank = |v: Option<String>| v.filter(|v| !v.is_empty());
    let filter = UsageFilter {
        from: blank(query.from),
        to: blank(query.to),
        project: blank(query.project),
        login: blank(query.login),
        agent: blank(query.agent),
        model: blank(query.model),
    };
    let rows = usage(&s, &filter)?;
    let projects = s.db.all_projects().map_err(internal)?;
    Ok(Json(json!({
        "collects": s.db.collects_usage().map_err(internal)?,
        "rows": rows,
        "projects": projects.iter().map(|p| json!({ "id": p.id, "name": p.name })).collect::<Vec<_>>(),
    })))
}

#[derive(Deserialize, Default)]
struct ActivityQuery {
    before: Option<u64>,
    limit: Option<usize>,
    project: Option<String>,
    login: Option<String>,
    /// `audit` or `task`.
    kind: Option<String>,
}

/// What happened, newest first, a page at a time (`before` the last item's `at`).
async fn activity(State(s): Shared, headers: HeaderMap, Query(query): Query<ActivityQuery>) -> ApiResult {
    admin(&s, &headers)?;
    let limit = query.limit.unwrap_or(100).clamp(1, ACTIVITY_MAX);
    let before = query.before.unwrap_or(u64::MAX);
    let projects = s.db.all_projects().map_err(internal)?;
    let names = names(&projects);
    let tasks = s.db.all_tasks().map_err(internal)?;
    let blank = |v: &Option<String>| v.as_deref().filter(|v| !v.is_empty()).map(str::to_owned);
    let (project, login, kind) = (blank(&query.project), blank(&query.login), blank(&query.kind));
    // Filtered after the merge: the audit log is read deep enough for a page to fill up.
    let items: Vec<Value> = timeline(&s, &tasks, before, 5000)?
        .into_iter()
        .filter(|i| project.is_none() || i.project == project)
        .filter(|i| login.as_deref().is_none_or(|l| i.person() == l))
        .filter(|i| kind.as_deref().is_none_or(|k| i.kind == k))
        .take(limit)
        .map(|i| i.json(&names))
        .collect();
    let more = items.len() == limit;
    Ok(Json(json!({ "items": items, "more": more })))
}

// Settings.

async fn settings(State(s): Shared, headers: HeaderMap) -> ApiResult {
    admin(&s, &headers)?;
    Ok(Json(json!({
        "collectsUsage": s.db.collects_usage().map_err(internal)?,
        "usageRows": s.db.usage_rows().map_err(internal)?,
        "owner": s.db.owner().map_err(internal)?,
        "admins": s.db.admins().map_err(internal)?,
        "allowed": s.db.allowed().map_err(internal)?,
        "dev": s.access.open,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsBody {
    collect_usage: bool,
}

async fn set_settings(State(s): Shared, headers: HeaderMap, Json(body): Json<SettingsBody>) -> ApiResult {
    let admin = changing(&s, &headers)?;
    if s.db.collects_usage().map_err(internal)? != body.collect_usage {
        s.db.set_collects_usage(body.collect_usage).map_err(internal)?;
        let detail = if body.collect_usage { "on" } else { "off" };
        s.audit(&admin.login, "usage.collection", None, detail);
    }
    settings(State(s), headers).await
}

#[derive(Deserialize)]
struct EntryBody {
    entry: String,
}

async fn allow(State(s): Shared, headers: HeaderMap, Json(body): Json<EntryBody>) -> ApiResult {
    let admin = changing(&s, &headers)?;
    let Some(entry) = admin::parse_entry(&body.entry) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Type a GitHub login, or org: and an organisation's name.",
        ));
    };
    if s.db.allow(&entry, &admin.login, s.wall()).map_err(internal)? {
        s.audit(&admin.login, "allowlist.added", None, &entry);
    }
    settings(State(s), headers).await
}

async fn disallow(State(s): Shared, headers: HeaderMap, Query(body): Query<EntryBody>) -> ApiResult {
    let admin = changing(&s, &headers)?;
    s.disallow(&body.entry.trim().to_lowercase(), &admin.login)
        .map_err(internal)?;
    settings(State(s), headers).await
}

#[derive(Deserialize)]
struct LoginBody {
    login: String,
}

/// The owner, for a change to the admins.
fn owner(s: &AppState, headers: &HeaderMap) -> Result<Admin, ApiError> {
    let admin = changing(s, headers)?;
    if s.db.owner().map_err(internal)?.as_deref() != Some(admin.login.as_str()) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Only the server's owner chooses its admins.",
        ));
    }
    Ok(admin)
}

async fn add_admin(State(s): Shared, headers: HeaderMap, Json(body): Json<LoginBody>) -> ApiResult {
    let admin = owner(&s, &headers)?;
    let Some(login) = admin::parse_login(&body.login) else {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Type a GitHub login."));
    };
    if s.db.add_admin(&login, &admin.login, s.wall()).map_err(internal)? {
        s.audit(&admin.login, "admin.added", None, &login);
    }
    settings(State(s), headers).await
}

async fn remove_admin(State(s): Shared, headers: HeaderMap, Query(body): Query<LoginBody>) -> ApiResult {
    let admin = owner(&s, &headers)?;
    s.remove_admin(&body.login.trim().to_lowercase(), &admin.login)
        .map_err(internal)?;
    settings(State(s), headers).await
}

/// Forgets the agents' usage collected so far.
async fn delete_usage(State(s): Shared, headers: HeaderMap) -> ApiResult {
    let admin = changing(&s, &headers)?;
    s.db.delete_usage().map_err(internal)?;
    s.audit(&admin.login, "usage.deleted", None, "");
    s.tell_console("usage", None);
    settings(State(s), headers).await
}

/// What changes on the server, as it happens: `{kind, project}`, for the console to fetch again what it shows. Ends
/// when the server stops, or when the admin is signed out.
async fn events(
    State(s): Shared,
    headers: HeaderMap,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    admin(&s, &headers)?;
    let open = (s.console.subscribe(), s.closing.subscribe());
    let stream = futures::stream::unfold(Some(open), move |open| {
        let (s, headers) = (s.clone(), headers.clone());
        async move {
            let (mut messages, mut closing) = open?;
            let data = tokio::select! {
                message = messages.recv() => match message {
                    Ok(data) => data,
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        json!({ "kind": "lagged", "project": null }).to_string()
                    }
                    Err(broadcast::error::RecvError::Closed) => return None,
                },
                () = async { let _ = closing.wait_for(|closed| *closed).await; } => return None,
            };
            admin(&s, &headers).ok()?;
            Some((Ok(Event::default().data(data)), Some((messages, closing))))
        }
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Verifier;
    use crate::router;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// A closed server owned by alice, and her session: (app, state, cookie, csrf).
    fn owned() -> (Router, Arc<AppState>, String, String) {
        let tokens = HashMap::from([
            ("ta".to_owned(), "alice".to_owned()),
            ("tb".to_owned(), "bob".to_owned()),
        ]);
        let access = crate::Access {
            open: false,
            ..crate::Access::default()
        };
        let state = AppState::with_access(Db::open(":memory:").unwrap(), Verifier::Fixed(tokens), access);
        state.db.claim_server("alice", 1).unwrap();
        state.setup.lock().unwrap().code = None;
        let (token, csrf) = admin::test_session(&state, "alice");
        (router(state.clone()), state, format!("ava_admin={token}"), csrf)
    }

    async fn request(
        app: &Router,
        method: &str,
        uri: &str,
        cookie: Option<&str>,
        csrf: Option<&str>,
        body: Value,
    ) -> (StatusCode, Value) {
        let mut builder = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json");
        if let Some(cookie) = cookie {
            builder = builder.header("cookie", cookie);
        }
        if let Some(csrf) = csrf {
            builder = builder.header("x-csrf-token", csrf);
        }
        let response = app
            .clone()
            .oneshot(builder.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn bearer(app: &Router, method: &str, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn the_console_needs_a_session_and_its_csrf() {
        let (app, _, cookie, csrf) = owned();
        let (status, state) = request(&app, "GET", "/api/admin/state", None, None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(state["mode"], "signin");
        let (status, refused) = request(&app, "GET", "/api/admin/overview", None, None, Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(refused["code"], "signed-out");
        let (_, state) = request(&app, "GET", "/api/admin/state", Some(&cookie), None, Value::Null).await;
        assert_eq!(state["mode"], "admin");
        assert_eq!(state["login"], "alice");
        assert_eq!(state["owner"], "alice");
        let body = json!({ "entry": "bob" });
        let (status, _) = request(&app, "POST", "/api/admin/allowed", Some(&cookie), None, body.clone()).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "no CSRF token");
        let (status, settings) = request(&app, "POST", "/api/admin/allowed", Some(&cookie), Some(&csrf), body).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(settings["allowed"][0]["entry"], "bob");
        let (status, _) = request(
            &app,
            "PUT",
            "/api/admin/settings",
            Some(&cookie),
            Some(&csrf),
            json!({ "collectUsage": false }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (_, settings) = request(&app, "GET", "/api/admin/settings", Some(&cookie), None, Value::Null).await;
        assert_eq!(settings["collectsUsage"], false);
        let (status, _) = request(
            &app,
            "POST",
            "/api/admin/logout",
            Some(&cookie),
            Some(&csrf),
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        let (status, _) = request(&app, "GET", "/api/admin/overview", Some(&cookie), None, Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_development_server_opens_its_console() {
        let state = AppState::new(Db::open(":memory:").unwrap(), Verifier::Fixed(HashMap::new()));
        let app = router(state);
        let (_, state) = request(&app, "GET", "/api/admin/state", None, None, Value::Null).await;
        assert_eq!(state["mode"], "dev");
        let (status, _) = request(&app, "GET", "/api/admin/overview", None, None, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let (status, refused) = request(&app, "POST", "/api/admin/login", None, None, Value::Null).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(refused["code"], "setup-required");
    }

    #[tokio::test]
    async fn costs_counts_and_activity() {
        let (app, state, cookie, _) = owned();
        state.db.allow("bob", "alice", 1).unwrap();
        let (_, created) = bearer(
            &app,
            "POST",
            "/projects",
            "ta",
            json!({ "name": "Store", "repo": "halden/store", "tasks": [{ "id": "t1", "title": "Cart",
                "status": "todo", "activity": [{ "at": 5, "actor": "alice/claude", "action": "status", "to": "done" }] }] }),
        )
        .await;
        let id = created["id"].as_str().unwrap().to_owned();
        bearer(
            &app,
            "PUT",
            &format!("/projects/{id}/members/bob"),
            "ta",
            json!({ "role": "member" }),
        )
        .await;
        let today = day(state.wall());
        for (token, device, agent, cost) in [("ta", "m1", "claude", 2.0), ("tb", "m2", "codex", 1.0)] {
            let (status, _) = bearer(
                &app,
                "PUT",
                &format!("/projects/{id}/usage"),
                token,
                json!({ "device": device, "days": [{ "day": today, "agent": agent, "model": "m", "cost": cost }] }),
            )
            .await;
            assert_eq!(status, StatusCode::NO_CONTENT);
        }
        let (_, overview) = request(&app, "GET", "/api/admin/overview", Some(&cookie), None, Value::Null).await;
        assert_eq!(overview["counts"]["projects"], 1);
        assert_eq!(overview["counts"]["people"], 2);
        assert_eq!(overview["counts"]["tasks"], 1);
        assert_eq!(overview["costs"]["total"], 3.0);
        assert_eq!(overview["costs"]["today"], 3.0);
        assert_eq!(overview["costs"]["byDay"].as_array().unwrap().len(), COST_DAYS as usize);
        assert_eq!(overview["costs"]["people"][0]["key"], "alice");

        let (_, costs) = request(
            &app,
            "GET",
            "/api/admin/costs?login=bob",
            Some(&cookie),
            None,
            Value::Null,
        )
        .await;
        let rows = costs["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["agent"], "codex");
        let (_, costs) = request(
            &app,
            "GET",
            "/api/admin/costs?agent=claude&project=",
            Some(&cookie),
            None,
            Value::Null,
        )
        .await;
        assert_eq!(costs["rows"].as_array().unwrap().len(), 1);

        let (_, activity) = request(&app, "GET", "/api/admin/activity", Some(&cookie), None, Value::Null).await;
        let items = activity["items"].as_array().unwrap();
        assert!(
            items
                .iter()
                .any(|i| i["kind"] == "audit" && i["action"] == "project.created")
        );
        let task = items.iter().find(|i| i["kind"] == "task").unwrap();
        assert_eq!(task["actor"], "alice");
        assert_eq!(task["agent"], "claude");
        assert_eq!(task["taskTitle"], "Cart");
        assert_eq!(task["projectName"], "Store");
        let (_, only) = request(
            &app,
            "GET",
            "/api/admin/activity?kind=task",
            Some(&cookie),
            None,
            Value::Null,
        )
        .await;
        assert!(only["items"].as_array().unwrap().iter().all(|i| i["kind"] == "task"));

        let (_, people) = request(&app, "GET", "/api/admin/people", Some(&cookie), None, Value::Null).await;
        let alice = people["people"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["login"] == "alice")
            .unwrap()
            .clone();
        assert_eq!(alice["owner"], true);
        assert_eq!(alice["done"], 1);
        assert_eq!(alice["cost"], 2.0);
        let (status, detail) = request(
            &app,
            "GET",
            &format!("/api/admin/projects/{id}"),
            Some(&cookie),
            None,
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(detail["members"].as_array().unwrap().len(), 2);
        assert_eq!(detail["tasks"][0]["title"], "Cart");
    }
}
