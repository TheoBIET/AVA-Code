//! AVA's sync server: the boards of shared projects. One server keeps any number of shared projects; each member's AVA
//! talks to it over HTTP and listens to its changes as server-sent events.
//!
//! Identity is GitHub's: every request carries the person's `gh` token, checked against GitHub (and cached for ten
//! minutes, by its hash), never stored. Owners approve who joins; members and their agents write to the board;
//! viewers read it. The server is the authority: it stamps every change with its own clock, so the latest write wins
//! field by field, and it hands out claims one agent at a time.

pub mod db;

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use futures::Stream;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

use db::{Claim, Db, Role};

/// Who a token belongs to.
pub enum Verifier {
    /// Asks GitHub, as in production.
    GitHub(reqwest::Client),
    /// Fixed tokens, for tests and for trying two people on one Mac (`AVA_SYNC_DEV_TOKENS="t1=alice,t2=bob"`).
    Fixed(HashMap<String, String>),
}

pub struct AppState {
    db: Db,
    verifier: Verifier,
    /// Token hash → login and when it was checked.
    seen: Mutex<HashMap<[u8; 32], (String, Instant)>>,
    channels: Mutex<HashMap<String, broadcast::Sender<String>>>,
    last_stamp: Mutex<u64>,
}

const TOKEN_CACHE: Duration = Duration::from_secs(600);

impl AppState {
    pub fn new(db: Db, verifier: Verifier) -> Arc<Self> {
        Arc::new(Self {
            db,
            verifier,
            seen: Mutex::new(HashMap::new()),
            channels: Mutex::new(HashMap::new()),
            last_stamp: Mutex::new(0),
        })
    }

    /// Milliseconds since the epoch, never twice the same: every change gets its own stamp.
    fn now(&self) -> u64 {
        let wall = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64);
        let mut last = self.last_stamp.lock().unwrap_or_else(|e| e.into_inner());
        *last = wall.max(*last + 1);
        *last
    }

    fn channel(&self, project: &str) -> broadcast::Sender<String> {
        self.channels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(project.to_owned())
            .or_insert_with(|| broadcast::channel(256).0)
            .clone()
    }

    fn publish(&self, project: &str, event: Value) {
        let _ = self.channel(project).send(event.to_string());
    }

    async fn login(&self, headers: &HeaderMap) -> Result<(String, String), ApiError> {
        let token = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    "Sign in to GitHub (gh auth login) to share projects.",
                )
            })?
            .to_owned();
        let hash: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        if let Some((login, at)) = self.seen.lock().unwrap_or_else(|e| e.into_inner()).get(&hash)
            && at.elapsed() < TOKEN_CACHE
        {
            return Ok((login.clone(), token));
        }
        let login = match &self.verifier {
            Verifier::Fixed(tokens) => tokens.get(&token).cloned(),
            Verifier::GitHub(client) => github_login(client, &token).await,
        }
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "GitHub did not accept this token."))?
        .to_lowercase();
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(hash, (login.clone(), Instant::now()));
        Ok((login, token))
    }

    /// Whether the account can push to `owner/name`, which owners see on an access request.
    async fn can_push(&self, token: &str, repo: Option<&str>) -> bool {
        let (Verifier::GitHub(client), Some(repo)) = (&self.verifier, repo) else {
            return matches!(self.verifier, Verifier::Fixed(_));
        };
        let Ok(response) = client
            .get(format!("https://api.github.com/repos/{repo}"))
            .bearer_auth(token)
            .send()
            .await
        else {
            return false;
        };
        let body: Value = response.json().await.unwrap_or_default();
        body["permissions"]["push"].as_bool().unwrap_or(false)
    }

    fn role(&self, project: &str, login: &str) -> Result<Role, ApiError> {
        if self.db.project(project).map_err(ApiError::internal)?.is_none() {
            return Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "No shared project with this id on this server.",
            ));
        }
        match self.db.role(project, login).map_err(ApiError::internal)? {
            Some(role) => Ok(role),
            None => {
                let requested = self.db.has_request(project, login).map_err(ApiError::internal)?;
                Err(ApiError {
                    status: StatusCode::FORBIDDEN,
                    message: "You are not a member of this shared project.".into(),
                    access: Some(if requested { "requested" } else { "none" }),
                })
            }
        }
    }

    fn writer(&self, project: &str, login: &str) -> Result<Role, ApiError> {
        let role = self.role(project, login)?;
        if !role.writes() {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "Viewers read the board; they do not change it.",
            ));
        }
        Ok(role)
    }

    fn owner(&self, project: &str, login: &str) -> Result<(), ApiError> {
        if self.role(project, login)? != Role::Owner {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "Only the project's owners manage who has access.",
            ));
        }
        Ok(())
    }
}

async fn github_login(client: &reqwest::Client, token: &str) -> Option<String> {
    let response = client
        .get("https://api.github.com/user")
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body: Value = response.json().await.ok()?;
    body["login"].as_str().map(str::to_owned)
}

pub struct ApiError {
    status: StatusCode,
    message: String,
    /// On a 403 for a project: whether the person already asked to join.
    access: Option<&'static str>,
}

impl ApiError {
    fn new(status: StatusCode, message: &str) -> Self {
        Self {
            status,
            message: message.into(),
            access: None,
        }
    }

    fn internal(message: String) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message,
            access: None,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.message });
        if let Some(access) = self.access {
            body["access"] = json!(access);
        }
        (self.status, Json(body)).into_response()
    }
}

type ApiResult = Result<Json<Value>, ApiError>;
type Shared = State<Arc<AppState>>;

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/join/{id}", get(join_page))
        .route("/projects", post(create_project).get(find_projects))
        .route("/projects/{id}", get(snapshot))
        .route("/projects/{id}/events", get(events))
        .route("/projects/{id}/settings", put(settings))
        .route("/projects/{id}/requests", post(request_access))
        .route("/projects/{id}/requests/{login}", delete(decline))
        .route("/projects/{id}/members/{login}", put(set_member).delete(remove_member))
        .route("/projects/{id}/tasks/{task}", put(update_task).delete(delete_task))
        .route("/projects/{id}/order", put(set_order))
        .route("/projects/{id}/tasks/{task}/claim", post(claim).delete(release))
        .route("/projects/{id}/heartbeat", post(heartbeat))
        .with_state(state)
}

/// What a share link opens in a browser: the project's name and how to join it in AVA. No sign-in needed.
async fn join_page(State(s): Shared, Path(id): Path<String>) -> Response {
    let Ok(Some((info, _))) = s.db.project(&id) else {
        return (
            StatusCode::NOT_FOUND,
            Html(page(
                "No shared project here",
                "<p>This link leads to no shared project on this server. Ask for a new one.</p>",
            )),
        )
            .into_response();
    };
    let name = escape(&info.name);
    let repo = info
        .repo
        .as_deref()
        .map(|r| format!("<p class=\"muted\">{}</p>", escape(r)))
        .unwrap_or_default();
    let body = format!(
        "<h1>{name}</h1>{repo}<p>A shared project in AVA Code. To join it, open AVA and press <kbd>⌘K</kbd>, choose \
         <b>Join a shared project</b>, then paste this page's link. Its owners approve who joins.</p>"
    );
    Html(page(&info.name, &body)).into_response()
}

fn page(title: &str, body: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" \
         content=\"width=device-width,initial-scale=1\"><title>{} · AVA Code</title><style>body{{font:15px/1.6 \
         -apple-system,system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.5rem;color:#1a1a1e}}\
         h1{{font-size:1.4rem;margin:0 0 .25rem}}.muted{{color:#67676f;margin:0 0 1rem}}kbd{{font:inherit;\
         border:1px solid #d6d6db;border-radius:4px;padding:0 .3em}}@media(prefers-color-scheme:dark){{body\
         {{background:#121214;color:#ededf0}}.muted{{color:#8d8d97}}kbd{{border-color:#2f2f34}}}}</style></head>\
         <body>{body}</body></html>",
        escape(title)
    )
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[derive(Deserialize)]
struct NewProject {
    name: String,
    repo: Option<String>,
    #[serde(default)]
    tasks: Vec<Value>,
    #[serde(default)]
    order: Vec<String>,
}

async fn create_project(State(s): Shared, headers: HeaderMap, Json(body): Json<NewProject>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    let name = body.name.trim();
    if name.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "A shared project needs a name."));
    }
    let repo = body.repo.as_deref().map(str::trim).filter(|r| !r.is_empty());
    let id =
        s.db.create_project(name, repo, &login, &body.tasks, &body.order, s.now())
            .map_err(ApiError::internal)?;
    Ok(Json(json!({ "id": id, "login": login })))
}

#[derive(Deserialize)]
struct RepoQuery {
    repo: String,
}

/// The shared projects of a repository, with the caller's access to each: `owner`, `member`, `viewer`, `requested`
/// or `none`.
async fn find_projects(State(s): Shared, headers: HeaderMap, Query(q): Query<RepoQuery>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    let mut found = Vec::new();
    for project in s.db.projects_of_repo(&q.repo).map_err(ApiError::internal)? {
        let access = match s.db.role(&project.id, &login).map_err(ApiError::internal)? {
            Some(role) => role.as_str(),
            None if s.db.has_request(&project.id, &login).map_err(ApiError::internal)? => "requested",
            None => "none",
        };
        found.push(json!({ "id": project.id, "name": project.name, "repo": project.repo, "access": access }));
    }
    Ok(Json(json!({ "login": login, "projects": found })))
}

/// The whole shared project as the caller may see it.
async fn snapshot(State(s): Shared, headers: HeaderMap, Path(id): Path<String>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    let role = s.role(&id, &login)?;
    let (info, order) =
        s.db.project(&id)
            .map_err(ApiError::internal)?
            .unwrap_or_else(|| unreachable!());
    let requests = if role == Role::Owner {
        s.db.requests(&id).map_err(ApiError::internal)?
    } else {
        Vec::new()
    };
    Ok(Json(json!({
        "id": info.id,
        "name": info.name,
        "repo": info.repo,
        "autoAccept": info.auto_accept,
        "login": login,
        "role": role,
        "members": s.db.members(&id).map_err(ApiError::internal)?,
        "requests": requests,
        "tasks": s.db.tasks(&id).map_err(ApiError::internal)?,
        "order": order,
        "claims": s.db.claims(&id, s.now()).map_err(ApiError::internal)?,
    })))
}

/// The project's changes as they happen: `task`, `deleted`, `order`, `claims` and `access` (members or requests
/// changed: fetch the snapshot again).
async fn events(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let (login, _) = s.login(&headers).await?;
    s.role(&id, &login)?;
    let stream = BroadcastStream::new(s.channel(&id).subscribe()).map(|message| {
        Ok(match message {
            Ok(data) => Event::default().data(data),
            // Missed events: the client fetches the snapshot again.
            Err(_) => Event::default().data(json!({ "kind": "access" }).to_string()),
        })
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    auto_accept: bool,
}

async fn settings(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Settings>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.owner(&id, &login)?;
    s.db.set_auto_accept(&id, body.auto_accept)
        .map_err(ApiError::internal)?;
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

/// Asks to join. Owners see the request, and whether the account can push to the repository; with auto-accept on,
/// people who can push join at once, as members.
async fn request_access(State(s): Shared, headers: HeaderMap, Path(id): Path<String>) -> ApiResult {
    let (login, token) = s.login(&headers).await?;
    let Some((info, _)) = s.db.project(&id).map_err(ApiError::internal)? else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "No shared project with this id on this server.",
        ));
    };
    if let Some(role) = s.db.role(&id, &login).map_err(ApiError::internal)? {
        return Ok(Json(json!({ "access": role.as_str() })));
    }
    let can_push = s.can_push(&token, info.repo.as_deref()).await;
    if info.auto_accept && can_push {
        s.db.set_member(&id, &login, Role::Member).map_err(ApiError::internal)?;
        s.publish(&id, json!({ "kind": "access" }));
        return Ok(Json(json!({ "access": "member" })));
    }
    s.db.add_request(&id, &login, can_push, s.now())
        .map_err(ApiError::internal)?;
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "access": "requested" })))
}

async fn decline(State(s): Shared, headers: HeaderMap, Path((id, who)): Path<(String, String)>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.owner(&id, &login)?;
    s.db.remove_request(&id, &who.to_lowercase())
        .map_err(ApiError::internal)?;
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct MemberRole {
    role: String,
}

/// Approves a request, or changes a member's role.
async fn set_member(
    State(s): Shared,
    headers: HeaderMap,
    Path((id, who)): Path<(String, String)>,
    Json(body): Json<MemberRole>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.owner(&id, &login)?;
    let role = Role::parse(&body.role).ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Unknown role."))?;
    s.db.set_member(&id, &who.to_lowercase(), role)
        .map_err(|e| ApiError::new(StatusCode::CONFLICT, &e))?;
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

/// Removes a member (an owner's call), or leaves the project (anyone, for themselves).
async fn remove_member(State(s): Shared, headers: HeaderMap, Path((id, who)): Path<(String, String)>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    let who = who.to_lowercase();
    if who != login {
        s.owner(&id, &login)?;
    }
    s.db.remove_member(&id, &who)
        .map_err(|e| ApiError::new(StatusCode::CONFLICT, &e))?;
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct TaskChange {
    fields: Map<String, Value>,
}

/// Applies the fields someone changed in a task (or creates it) and tells every member.
async fn update_task(
    State(s): Shared,
    headers: HeaderMap,
    Path((id, task)): Path<(String, String)>,
    Json(body): Json<TaskChange>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    match s
        .db
        .update_task(&id, &task, &body.fields, s.now())
        .map_err(ApiError::internal)?
    {
        Some(merged) => {
            s.publish(&id, json!({ "kind": "task", "task": merged, "by": login }));
            Ok(Json(json!({ "task": merged })))
        }
        None => Ok(Json(json!({ "deleted": true }))),
    }
}

async fn delete_task(State(s): Shared, headers: HeaderMap, Path((id, task)): Path<(String, String)>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    s.db.delete_task(&id, &task).map_err(ApiError::internal)?;
    s.publish(&id, json!({ "kind": "deleted", "id": task, "by": login }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Order {
    order: Vec<String>,
}

async fn set_order(State(s): Shared, headers: HeaderMap, Path(id): Path<String>, Json(body): Json<Order>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    s.db.set_order(&id, &body.order).map_err(ApiError::internal)?;
    s.publish(&id, json!({ "kind": "order", "order": body.order, "by": login }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ClaimBody {
    #[serde(default)]
    agent: String,
    #[serde(default)]
    session: String,
}

fn publish_claims(s: &AppState, id: &str) -> Result<(), ApiError> {
    let claims = s.db.claims(id, s.now()).map_err(ApiError::internal)?;
    s.publish(id, json!({ "kind": "claims", "claims": claims }));
    Ok(())
}

/// Claims a task for an agent's session. A task someone else holds answers 409 with their claim.
async fn claim(
    State(s): Shared,
    headers: HeaderMap,
    Path((id, task)): Path<(String, String)>,
    Json(body): Json<ClaimBody>,
) -> Result<Response, ApiError> {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    let now = s.now();
    let wanted = Claim {
        task_id: task,
        login,
        agent: body.agent,
        session: body.session,
        at: now,
        heartbeat: now,
    };
    match s.db.claim(&id, wanted, now).map_err(ApiError::internal)? {
        Ok(claim) => {
            publish_claims(&s, &id)?;
            Ok(Json(json!({ "claim": claim })).into_response())
        }
        Err(held) => Ok((StatusCode::CONFLICT, Json(json!({ "error": "claimed", "claim": held }))).into_response()),
    }
}

#[derive(Deserialize)]
struct Force {
    #[serde(default)]
    force: bool,
}

/// Releases a claim: its holder does, and anyone may force it (a person taking over from a stuck agent).
async fn release(
    State(s): Shared,
    headers: HeaderMap,
    Path((id, task)): Path<(String, String)>,
    Query(q): Query<Force>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    let released = s.db.release(&id, &task, &login, q.force).map_err(ApiError::internal)?;
    if released {
        publish_claims(&s, &id)?;
    }
    Ok(Json(json!({ "released": released })))
}

#[derive(Deserialize)]
struct Heartbeat {
    sessions: Vec<String>,
}

/// AVA renews the claims of the sessions whose agents still run, every few minutes.
async fn heartbeat(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Heartbeat>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.role(&id, &login)?;
    let renewed =
        s.db.heartbeat(&id, &login, &body.sessions, s.now())
            .map_err(ApiError::internal)?;
    Ok(Json(json!({ "renewed": renewed })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn app() -> Router {
        let tokens = HashMap::from([
            ("ta".to_owned(), "Alice".to_owned()),
            ("tb".to_owned(), "bob".to_owned()),
        ]);
        router(AppState::new(Db::open(":memory:").unwrap(), Verifier::Fixed(tokens)))
    }

    async fn call(app: &Router, method: &str, uri: &str, token: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[tokio::test]
    async fn two_people_share_a_board() {
        let app = app();
        let (status, created) = call(
            &app,
            "POST",
            "/projects",
            "ta",
            json!({ "name": "Store", "repo": "halden/store", "tasks": [{ "id": "t1", "title": "Cart" }], "order": ["t1"] }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(created["login"], "alice", "logins are lower case");
        let id = created["id"].as_str().unwrap().to_owned();

        // Bob finds it by its repository, cannot read it yet, asks to join.
        let (_, found) = call(&app, "GET", "/projects?repo=Halden/Store", "tb", Value::Null).await;
        assert_eq!(found["projects"][0]["access"], "none");
        let (status, denied) = call(&app, "GET", &format!("/projects/{id}"), "tb", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(denied["access"], "none");
        let (_, asked) = call(&app, "POST", &format!("/projects/{id}/requests"), "tb", Value::Null).await;
        assert_eq!(asked["access"], "requested");

        // Alice sees the request and approves it.
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["requests"][0]["login"], "bob");
        let (status, _) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/members/bob"),
            "ta",
            json!({ "role": "member" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);

        // Bob edits a task; his agent claims it, Alice's cannot.
        let (_, changed) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "tb",
            json!({ "fields": { "status": "inProgress" } }),
        )
        .await;
        assert_eq!(changed["task"]["title"], "Cart");
        assert_eq!(changed["task"]["status"], "inProgress");
        let claim = json!({ "agent": "claude", "session": "cart" });
        let (status, _) = call(&app, "POST", &format!("/projects/{id}/tasks/t1/claim"), "tb", claim).await;
        assert_eq!(status, StatusCode::OK);
        let other = json!({ "agent": "codex", "session": "cart-2" });
        let (status, held) = call(&app, "POST", &format!("/projects/{id}/tasks/t1/claim"), "ta", other).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(held["claim"]["login"], "bob");

        // A viewer reads but does not write.
        call(
            &app,
            "PUT",
            &format!("/projects/{id}/members/bob"),
            "ta",
            json!({ "role": "viewer" }),
        )
        .await;
        let (status, _) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "tb",
            json!({ "fields": {} }),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, _) = call(&app, "GET", &format!("/projects/{id}"), "tb", Value::Null).await;
        assert_eq!(status, StatusCode::OK);
    }

    async fn page(app: &Router, uri: &str) -> (StatusCode, String) {
        let request = Request::builder().uri(uri).body(Body::empty()).unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    #[tokio::test]
    async fn join_page_names_the_project() {
        let app = app();
        let (_, created) = call(
            &app,
            "POST",
            "/projects",
            "ta",
            json!({ "name": "Store <beta>", "repo": "halden/store" }),
        )
        .await;
        let id = created["id"].as_str().unwrap();
        let (status, html) = page(&app, &format!("/join/{id}")).await;
        assert_eq!(status, StatusCode::OK);
        assert!(html.contains("Store &lt;beta&gt;"), "the name, escaped");
        assert!(html.contains("Join a shared project"));
    }

    #[tokio::test]
    async fn join_page_404s_unknown_ids() {
        let (status, _) = page(&app(), "/join/nope").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn strangers_are_turned_away() {
        let app = app();
        let (status, _) = call(&app, "GET", "/projects?repo=a/b", "nope", Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, _) = call(&app, "GET", "/projects/missing", "ta", Value::Null).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
}
