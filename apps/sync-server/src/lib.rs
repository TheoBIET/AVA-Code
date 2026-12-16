//! AVA's sync server: the boards of shared projects. One server keeps any number of shared projects; each member's AVA
//! talks to it over HTTP and listens to its changes as server-sent events.
//!
//! Identity is GitHub's, but the server never sees a person's own GitHub token: members sign in to it with GitHub's
//! device flow through AVA Code's OAuth App (`read:org` only, [`auth`]), and get the server's own session token, which
//! every request carries. Owners approve who joins; members and their agents write to the board; viewers read it.
//!
//! Older AVAs (0.5) sent the person's whole `gh` token with every request instead. The server still takes one (checked
//! against GitHub, cached ten minutes by its hash, never stored) while `Access::accept_github_tokens` is on
//! (`AVA_SYNC_ACCEPT_GH_TOKENS=1`, off by default). The server is the authority: it stamps every change with its own clock, so the latest write wins
//! field by field, and it hands out claims one agent at a time.
//!
//! A new server has no owner: it prints a setup code in its logs, and whoever enters it on the server's page and signs
//! in with GitHub owns it. From then on only its admins and the accounts or organisations on its allowlist use it;
//! admins keep the allowlist and read the audit log at `/admin`. A server with fixed development tokens is open to
//! all, with no owner.

pub mod admin;
pub mod auth;
pub mod console;
pub mod db;
pub mod gitlab;
pub mod usage;
pub mod web;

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
use tokio::sync::{broadcast, watch};

use db::{Claim, Db, Role};

/// Who a token belongs to.
pub enum Verifier {
    /// Asks GitHub, as in production.
    GitHub(reqwest::Client),
    /// Fixed tokens, for tests and for trying two people on one Mac (`AVA_SYNC_DEV_TOKENS="t1=alice,t2=bob"`).
    Fixed(HashMap<String, String>),
}

/// AVA Code's GitHub OAuth App, which admins sign in with through GitHub's device flow. A client id is public (the
/// device flow needs no secret); `AVA_SYNC_GITHUB_CLIENT_ID` replaces it.
pub const GITHUB_CLIENT_ID: &str = "Ov23liCE8F6I5VXZ0tYK";

/// Who may use the server.
pub struct Access {
    /// Open to every GitHub account, with no owner, setup or admin page: for fixed development tokens and tests.
    pub open: bool,
    /// The GitHub OAuth App admins sign in with; empty, they cannot.
    pub client_id: String,
    /// GitHub's web address, for the device flow: `https://github.com` (tests stand in for it).
    pub github_web: String,
    /// With fixed tokens: the organisations each login belongs to (tests, trying the allowlist on one Mac).
    pub dev_orgs: HashMap<String, Vec<String>>,
    /// Serve the web console at `/` (when the build carries it, [`web::built`]) instead of the HTML pages.
    pub console: bool,
    /// Take a person's own GitHub token as a bearer, as AVA 0.5 sends: the transition to sessions. Fixed development
    /// tokens are taken either way.
    pub accept_github_tokens: bool,
    /// The GitLab instance people may sign in with too (`AVA_SYNC_GITLAB_URL`): `https://gitlab.com` by default.
    pub gitlab_web: String,
    /// The instance's OAuth application (`AVA_SYNC_GITLAB_CLIENT_ID`, non-confidential, the device grant on); empty,
    /// nobody signs in with GitLab.
    pub gitlab_client_id: String,
}

impl Default for Access {
    fn default() -> Self {
        Self {
            open: true,
            client_id: GITHUB_CLIENT_ID.into(),
            github_web: "https://github.com".into(),
            dev_orgs: HashMap::new(),
            console: false,
            accept_github_tokens: true,
            gitlab_web: "https://gitlab.com".into(),
            gitlab_client_id: String::new(),
        }
    }
}

/// The setup code a server without an owner prints, and when a wrong try at it was last logged.
#[derive(Default)]
struct Setup {
    code: Option<String>,
    logged: Option<Instant>,
}

/// A GitLab account's groups, and when they were read.
type GroupsSeen = (Vec<String>, Instant);

/// A token's hash and an organisation's name: one membership check.
type OrgKey = ([u8; 32], String);

pub struct AppState {
    db: Db,
    verifier: Verifier,
    access: Access,
    /// For GitHub's OAuth and organisation checks.
    http: reqwest::Client,
    /// Token hash → login and when it was checked.
    seen: Mutex<HashMap<[u8; 32], (String, Instant)>>,
    /// Token hash and organisation → whether the account is in it, and when it was checked.
    orgs: Mutex<HashMap<OrgKey, (bool, Instant)>>,
    /// Refused logins and when the refusal was last logged, so a retrying client does not flood the audit log.
    refused: Mutex<HashMap<String, Instant>>,
    channels: Mutex<HashMap<String, broadcast::Sender<String>>>,
    last_stamp: Mutex<u64>,
    /// Turns true when the server stops: the event streams end, so a graceful shutdown does not wait on them.
    closing: watch::Sender<bool>,
    /// Changes when an entry leaves the allowlist: open event streams check their account again.
    revoked: watch::Sender<u64>,
    setup: Mutex<Setup>,
    /// GitHub sign-ins under way on the admin page, by the hash of their cookie.
    devices: Mutex<HashMap<String, admin::Device>>,
    /// What changed, for the admin console's live views: `{kind, project}`, never the content.
    console: broadcast::Sender<String>,
    /// GitLab grants refreshed one at a time: GitLab takes each refresh token once.
    gitlab_refresh: tokio::sync::Mutex<()>,
    /// A GitLab account's groups, by the hash of the grant they were read with, and when.
    gitlab_groups: Mutex<HashMap<[u8; 32], GroupsSeen>>,
}

const TOKEN_CACHE: Duration = Duration::from_secs(600);

impl AppState {
    /// An open server: every GitHub account may use it.
    pub fn new(db: Db, verifier: Verifier) -> Arc<Self> {
        Self::with_access(db, verifier, Access::default())
    }

    /// A server with an owner, or waiting for one: it then has a setup code, [`AppState::setup_code`].
    pub fn with_access(db: Db, verifier: Verifier, access: Access) -> Arc<Self> {
        // Stamps go on from the latest stored one, should the clock now be behind it.
        let last_stamp = db.last_stamp().unwrap_or(0);
        let setup = Setup {
            code: (!access.open && matches!(db.owner(), Ok(None))).then(admin::setup_code),
            logged: None,
        };
        Arc::new(Self {
            db,
            verifier,
            access,
            http: reqwest::Client::builder()
                .user_agent("AVA-Code-sync")
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap_or_default(),
            seen: Mutex::new(HashMap::new()),
            orgs: Mutex::new(HashMap::new()),
            refused: Mutex::new(HashMap::new()),
            channels: Mutex::new(HashMap::new()),
            last_stamp: Mutex::new(last_stamp),
            closing: watch::channel(false).0,
            revoked: watch::channel(0).0,
            setup: Mutex::new(setup),
            devices: Mutex::new(HashMap::new()),
            console: broadcast::channel(256).0,
            gitlab_refresh: tokio::sync::Mutex::new(()),
            gitlab_groups: Mutex::new(HashMap::new()),
        })
    }

    /// The code that claims a server without an owner: printed in its logs, for whoever runs it.
    pub fn setup_code(&self) -> Option<String> {
        self.setup.lock().unwrap_or_else(|e| e.into_inner()).code.clone()
    }

    /// Ends every event stream, now and from now on: call it when the server stops.
    pub fn shut_down(&self) {
        self.closing.send_replace(true);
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

    /// The wall clock, in milliseconds: claims expire by it, since `now` runs ahead of it after the clock went back.
    fn wall(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64)
    }

    fn channel(&self, project: &str) -> broadcast::Sender<String> {
        self.channels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(project.to_owned())
            .or_insert_with(|| broadcast::channel(256).0)
            .clone()
    }

    /// Keeps an entry of the audit log. A failure to write it is logged, never the caller's problem.
    fn audit(&self, actor: &str, action: &str, project: Option<&str>, detail: &str) {
        if let Err(e) = self.db.audit(self.wall(), actor, action, project, detail) {
            eprintln!("ava-sync: audit: {e}");
        }
        self.tell_console("audit", project);
    }

    /// Tells the open admin consoles that something of `kind` changed, in `project` if any.
    fn tell_console(&self, kind: &str, project: Option<&str>) {
        let _ = self
            .console
            .send(json!({ "kind": kind, "project": project }).to_string());
    }

    fn usage_changed(&self, project: &str) {
        self.tell_console("usage", Some(project));
    }

    fn is_admin(&self, login: &str) -> bool {
        !self.access.open && self.db.is_admin(login).unwrap_or(false)
    }

    /// Lets an account use the server: anyone on an open one; else its admins, allowed logins and members of allowed
    /// organisations (GitHub) or groups (GitLab), once it has an owner.
    async fn check_allowed(&self, login: &str, proof: &Proof) -> Result<(), ApiError> {
        let token = proof.github.as_str();
        if self.access.open || self.is_admin(login) {
            return Ok(());
        }
        if self.db.owner().map_err(ApiError::internal)?.is_none() {
            return Err(ApiError::coded(
                StatusCode::FORBIDDEN,
                "This sync server is not set up yet: whoever runs it opens it in a browser to finish.",
                "not-allowed",
            ));
        }
        let refused = || {
            ApiError::coded(
                StatusCode::FORBIDDEN,
                "This sync server is private: ask its admin to let your account in.",
                "not-allowed",
            )
        };
        if self.db.is_allowed(login).map_err(ApiError::internal)? {
            return Ok(());
        }
        for org in self.db.allowed_orgs().map_err(ApiError::internal)? {
            if self.in_org(login, token, &org).await {
                return Ok(());
            }
        }
        let groups = self.db.allowed_groups().map_err(ApiError::internal)?;
        if !groups.is_empty()
            && let Some(theirs) = self.groups_of(login, proof).await
            && groups.iter().any(|g| gitlab::in_group(&theirs, g))
        {
            return Ok(());
        }
        let log = {
            let mut refused = self.refused.lock().unwrap_or_else(|e| e.into_inner());
            refused.retain(|_, at| at.elapsed() < TOKEN_CACHE);
            refused.insert(login.to_owned(), Instant::now()).is_none()
        };
        if log {
            self.audit(login, "access.refused", None, "not on the allowlist");
        }
        Err(refused())
    }

    /// Takes an entry off the allowlist, and has the open event streams check their account again.
    fn disallow(&self, entry: &str, by: &str) -> Result<(), String> {
        if self.db.disallow(entry)? {
            self.audit(by, "allowlist.removed", None, entry);
            self.revoked.send_modify(|n| *n += 1);
        }
        Ok(())
    }

    /// Takes away an admin (never the owner), and has the open event streams check their account again.
    fn remove_admin(&self, login: &str, by: &str) -> Result<(), String> {
        if self.db.remove_admin(login)? {
            self.audit(by, "admin.removed", None, login);
            self.revoked.send_modify(|n| *n += 1);
        }
        Ok(())
    }

    /// The login a token belongs to, asked afresh: GitHub's, or `username@host` for a GitLab grant.
    async fn who(&self, token: &str) -> Option<String> {
        if let Some(grant) = gitlab::Grant::decode(token) {
            let person = gitlab::person(self, &grant.access).await?;
            return Some(gitlab::login_of(
                &person.username,
                &gitlab::host_of(&self.access.gitlab_web),
            ));
        }
        match &self.verifier {
            Verifier::Fixed(tokens) => tokens.get(token).cloned(),
            Verifier::GitHub(client) => github_login(client, token).await,
        }
        .map(|login| login.to_lowercase())
    }

    /// The groups of the GitLab account a session signed in with, cached ten minutes; its grant refreshed (and kept)
    /// when it expired. `None` for a GitHub account, or when GitLab did not answer. With fixed tokens, the development
    /// organisations stand for groups.
    async fn groups_of(&self, login: &str, proof: &Proof) -> Option<Vec<String>> {
        if let Verifier::Fixed(_) = self.verifier
            && !gitlab::is_grant(&proof.github)
        {
            return self.access.dev_orgs.get(login).cloned();
        }
        let mut grant = gitlab::Grant::decode(&proof.github)?;
        let key: [u8; 32] = Sha256::digest(proof.github.as_bytes()).into();
        if let Some((groups, at)) = self.gitlab_groups.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
            && at.elapsed() < TOKEN_CACHE
        {
            return Some(groups.clone());
        }
        if grant.expired(self.wall()) {
            grant = self.refreshed(proof, grant).await?;
        }
        // GitLab's failures are not answers: they are not kept.
        let person = gitlab::person(self, &grant.access).await?;
        let mut cache = self.gitlab_groups.lock().unwrap_or_else(|e| e.into_inner());
        cache.retain(|_, (_, at)| at.elapsed() < TOKEN_CACHE);
        cache.insert(key, (person.groups.clone(), Instant::now()));
        Some(person.groups)
    }

    /// A fresh grant for a session whose GitLab grant expired, kept with the session; one refresh at a time, and none
    /// when another request refreshed it meanwhile.
    async fn refreshed(&self, proof: &Proof, grant: gitlab::Grant) -> Option<gitlab::Grant> {
        let _one = self.gitlab_refresh.lock().await;
        let session = proof.session.as_deref()?;
        let stored = self.db.member_session(session, self.wall()).ok().flatten()?;
        if let Some(kept) = gitlab::Grant::decode(&stored.github)
            && kept != grant
            && !kept.expired(self.wall())
        {
            return Some(kept);
        }
        let fresh = gitlab::refresh(self, &grant, self.wall()).await?;
        if let Err(e) = self.db.set_member_grant(session, &fresh.encode()) {
            eprintln!("ava-sync: {e}");
        }
        Some(fresh)
    }

    /// Whether the account is a member of the GitHub organisation, cached with the token.
    async fn in_org(&self, login: &str, token: &str, org: &str) -> bool {
        if gitlab::is_grant(token) {
            return false;
        }
        let client = match &self.verifier {
            Verifier::Fixed(_) => {
                return self
                    .access
                    .dev_orgs
                    .get(login)
                    .is_some_and(|orgs| orgs.iter().any(|o| o.eq_ignore_ascii_case(org)));
            }
            Verifier::GitHub(client) => client,
        };
        let key = (Sha256::digest(token.as_bytes()).into(), org.to_owned());
        if let Some((member, at)) = self.orgs.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
            && at.elapsed() < TOKEN_CACHE
        {
            return *member;
        }
        // GitHub's failures are not answers: kept, they would lock people out for the cache's ten minutes.
        let Some(member) = github_in_org(client, token, org).await else {
            return false;
        };
        let mut orgs = self.orgs.lock().unwrap_or_else(|e| e.into_inner());
        orgs.retain(|_, (_, at)| at.elapsed() < TOKEN_CACHE);
        orgs.insert(key, (member, Instant::now()));
        member
    }

    /// Tells the project's event streams, if any is open.
    fn publish(&self, project: &str, event: Value) {
        self.tell_console(event["kind"].as_str().unwrap_or("task"), Some(project));
        if let Some(channel) = self.channels.lock().unwrap_or_else(|e| e.into_inner()).get(project) {
            let _ = channel.send(event.to_string());
        }
    }

    /// Who the request is from: a member's session, else (during the transition, or with development tokens) a token
    /// GitHub, or the fixed list, says is theirs. Allowed to use the server, checked each time.
    async fn login(&self, headers: &HeaderMap) -> Result<(String, Proof), ApiError> {
        let sign_in = |message: &str| ApiError::coded(StatusCode::UNAUTHORIZED, message, "sign-in");
        let token = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .ok_or_else(|| sign_in("Sign in to this sync server to share projects."))?
            .to_owned();
        if token.starts_with(auth::SESSION_PREFIX) {
            let session = admin::hash(&token);
            let found = self
                .db
                .member_session(&session, self.wall())
                .map_err(ApiError::internal)?
                .ok_or_else(|| sign_in("Your session on this sync server ended: sign in to it again."))?;
            auth::renew(self, &session, found.expires);
            let proof = Proof {
                github: found.github,
                session: Some(session),
            };
            self.check_allowed(&found.login, &proof).await?;
            return Ok((found.login, proof));
        }
        if gitlab::is_grant(&token) {
            // Only the server writes grants, into its sessions: one sent as a bearer is not taken.
            return Err(sign_in("Sign in to this sync server to share projects."));
        }
        if matches!(self.verifier, Verifier::GitHub(_)) && !self.access.accept_github_tokens {
            return Err(sign_in(
                "This sync server no longer takes GitHub tokens: update AVA Code, then sign in to the server.",
            ));
        }
        let proof = Proof {
            github: token,
            session: None,
        };
        let hash: [u8; 32] = Sha256::digest(proof.github.as_bytes()).into();
        let cached = self
            .seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&hash)
            .filter(|(_, at)| at.elapsed() < TOKEN_CACHE)
            .map(|(login, _)| login.clone());
        if let Some(login) = cached {
            // Checked each time: an entry taken off the allowlist counts at once.
            self.check_allowed(&login, &proof).await?;
            return Ok((login, proof));
        }
        let login = self
            .who(&proof.github)
            .await
            .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "GitHub did not accept this token."))?;
        {
            let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
            seen.retain(|_, (_, at)| at.elapsed() < TOKEN_CACHE);
            seen.insert(hash, (login.clone(), Instant::now()));
        }
        self.check_allowed(&login, &proof).await?;
        Ok((login, proof))
    }

    /// Whether an open event stream's caller still may hear it: their session still open, the account still allowed.
    async fn still_allowed(&self, login: &str, proof: &Proof) -> bool {
        if let Some(session) = &proof.session
            && !matches!(self.db.member_session(session, self.wall()), Ok(Some(_)))
        {
            return false;
        }
        self.check_allowed(login, proof).await.is_ok()
    }

    /// Whether the account can push to `owner/name`, which owners see on an access request.
    async fn can_push(&self, token: &str, repo: Option<&str>) -> bool {
        if gitlab::is_grant(token) {
            return false;
        }
        match (&self.verifier, repo) {
            (Verifier::Fixed(_), _) => true,
            (Verifier::GitHub(client), Some(repo)) => github_repo(client, token, repo)
                .await
                .is_some_and(|body| body["permissions"]["push"].as_bool().unwrap_or(false)),
            _ => false,
        }
    }

    /// Whether the account can read `owner/name` on GitHub. Fixed tokens read everything.
    async fn can_read(&self, token: &str, repo: &str) -> bool {
        if gitlab::is_grant(token) && !matches!(self.verifier, Verifier::Fixed(_)) {
            return false;
        }
        match &self.verifier {
            Verifier::Fixed(_) => true,
            Verifier::GitHub(client) => github_repo(client, token, repo).await.is_some(),
        }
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
                    access: Some(if requested { "requested" } else { "none" }),
                    ..ApiError::new(StatusCode::FORBIDDEN, "You are not a member of this shared project.")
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

/// What a request proved its account with.
#[derive(Clone)]
struct Proof {
    /// The token GitHub is asked with (organisations, repositories): the person's own (older AVAs, development tokens),
    /// or the one their sign-in to this server left, `read:org` only, which sees public repositories alone.
    github: String,
    /// The hash of the server's session token, when the request carried one.
    session: Option<String>,
}

/// GitHub's answer for a repository the account can read.
async fn github_repo(client: &reqwest::Client, token: &str, repo: &str) -> Option<Value> {
    let (owner, name) = repo.split_once('/')?;
    let part = |p: &str| {
        !p.is_empty() && p != "." && p != ".." && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    if !part(owner) || !part(name) {
        return None;
    }
    let response = client
        .get(format!("https://api.github.com/repos/{owner}/{name}"))
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json().await.ok()
}

/// Whether the token's account is an active member of the organisation (needs `read:org`, which `gh` asks for);
/// `None` when GitHub did not answer.
async fn github_in_org(client: &reqwest::Client, token: &str, org: &str) -> Option<bool> {
    if org.is_empty() || !org.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Some(false);
    }
    let response = client
        .get(format!("https://api.github.com/user/memberships/orgs/{org}"))
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    match response.status().as_u16() {
        200..=299 => Some(response.json::<Value>().await.ok()?["state"] == "active"),
        // Not a member, or the token may not tell.
        403 | 404 => Some(false),
        _ => None,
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
    /// What the client acts on, beyond the status: `not-allowed` (the server is closed to this account).
    code: Option<&'static str>,
}

impl ApiError {
    fn new(status: StatusCode, message: &str) -> Self {
        Self {
            status,
            message: message.into(),
            access: None,
            code: None,
        }
    }

    fn coded(status: StatusCode, message: &str, code: &'static str) -> Self {
        Self {
            code: Some(code),
            ..Self::new(status, message)
        }
    }

    /// A database failure: logged here, kept from the client.
    fn internal(message: String) -> Self {
        eprintln!("ava-sync: {message}");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The sync server could not do this. Try again.",
        )
    }

    /// `set_member` and `remove_member`'s refusal to leave a project without an owner, else a failure.
    fn membership(message: String) -> Self {
        if message == db::LAST_OWNER {
            Self::new(StatusCode::CONFLICT, db::LAST_OWNER)
        } else {
            Self::internal(message)
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.message });
        if let Some(access) = self.access {
            body["access"] = json!(access);
        }
        if let Some(code) = self.code {
            body["code"] = json!(code);
        }
        (self.status, Json(body)).into_response()
    }
}

type ApiResult = Result<Json<Value>, ApiError>;
type Shared = State<Arc<AppState>>;

pub fn router(state: Arc<AppState>) -> Router {
    let pages = if state.access.console {
        Router::new()
            .route("/", get(web::index))
            .route("/console", get(web::index))
            .route("/console/{*page}", get(web::index))
            .route("/assets/{*path}", get(web::asset))
            .route("/{file}", get(web::root_file))
    } else {
        Router::new().route("/", get(admin::root))
    };
    pages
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
        .route("/projects/{id}/workflow", put(set_workflow))
        .route("/projects/{id}/properties", put(set_properties))
        .route("/projects/{id}/sprints", put(set_sprints))
        .route("/projects/{id}/tasks/{task}/claim", post(claim).delete(release))
        .route("/projects/{id}/heartbeat", post(heartbeat))
        .route("/projects/{id}/usage", put(report_usage))
        .merge(admin::routes())
        .merge(auth::routes())
        .merge(console::routes())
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
    // The name only: anyone with the link sees this page, and a private repository's name is not theirs to know.
    let name = escape(&info.name);
    let body = format!(
        "<h1>{name}</h1><p>A shared project in AVA Code. To join it, open AVA and press <kbd>⌘K</kbd>, choose \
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
    s.audit(&login, "project.created", Some(&id), name);
    Ok(Json(json!({ "id": id, "login": login })))
}

#[derive(Deserialize)]
struct RepoQuery {
    repo: String,
}

/// The shared projects of a repository, with the caller's access to each: `owner`, `member`, `viewer`, `requested`
/// or `none`. Those with `none` are listed only to people who can read the repository on GitHub.
async fn find_projects(State(s): Shared, headers: HeaderMap, Query(q): Query<RepoQuery>) -> ApiResult {
    let (login, proof) = s.login(&headers).await?;
    let mut found = Vec::new();
    for project in s.db.projects_of_repo(&q.repo).map_err(ApiError::internal)? {
        let access = match s.db.role(&project.id, &login).map_err(ApiError::internal)? {
            Some(role) => role.as_str(),
            None if s.db.has_request(&project.id, &login).map_err(ApiError::internal)? => "requested",
            None => "none",
        };
        found.push((project, access));
    }
    if found.iter().any(|(_, access)| *access == "none") && !s.can_read(&proof.github, &q.repo).await {
        found.retain(|(_, access)| *access != "none");
    }
    let projects: Vec<Value> = found
        .into_iter()
        .map(|(p, access)| json!({ "id": p.id, "name": p.name, "repo": p.repo, "access": access }))
        .collect();
    Ok(Json(json!({ "login": login, "projects": projects })))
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
    let workflow = s.db.workflow(&id).map_err(ApiError::internal)?;
    let mut tasks = s.db.tasks(&id).map_err(ApiError::internal)?;
    if !reads_columns(&headers) {
        for task in &mut tasks {
            to_default_column(&workflow, task);
        }
    }
    Ok(Json(json!({
        "id": info.id,
        "name": info.name,
        "repo": info.repo,
        "autoAccept": info.auto_accept,
        "login": login,
        "role": role,
        "members": s.db.members(&id).map_err(ApiError::internal)?,
        "requests": requests,
        "tasks": tasks,
        "order": order,
        "workflow": workflow,
        "properties": s.db.properties(&id).map_err(ApiError::internal)?,
        "sprints": s.db.sprints(&id).map_err(ApiError::internal)?,
        "claims": s.db.claims(&id, s.wall()).map_err(ApiError::internal)?,
        "collectsUsage": s.db.collects_usage().map_err(ApiError::internal)?,
    })))
}

/// The project's changes as they happen: `task`, `deleted`, `order`, `claims` and `access` (members or requests
/// changed: fetch the snapshot again). The stream ends when the caller is no longer a member (after one last
/// `access`), and when the server stops.
async fn events(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let (login, proof) = s.login(&headers).await?;
    s.role(&id, &login)?;
    let columns = reads_columns(&headers);
    let open = (s.channel(&id).subscribe(), s.closing.subscribe(), s.revoked.subscribe());
    let stream = futures::stream::unfold(Some(open), move |open| {
        let (s, id, login, proof) = (s.clone(), id.clone(), login.clone(), proof.clone());
        async move {
            let (mut messages, mut closing, mut revoked) = open?;
            let data = loop {
                tokio::select! {
                    message = messages.recv() => break match message {
                        Ok(data) => Some(data),
                        // Missed events: the client fetches the snapshot again.
                        Err(broadcast::error::RecvError::Lagged(_)) => None,
                        Err(broadcast::error::RecvError::Closed) => return None,
                    },
                    // The guard `wait_for` answers is dropped here: held across an await, the stream would not be `Send`.
                    () = async { let _ = closing.wait_for(|closed| *closed).await; } => return None,
                    // Off the allowlist, or signed out: the stream ends, and the client's next request hears why.
                    changed = revoked.changed() => {
                        if changed.is_err() || !s.still_allowed(&login, &proof).await {
                            return None;
                        }
                    }
                }
            };
            if !s.still_allowed(&login, &proof).await {
                return None;
            }
            let member = matches!(s.db.role(&id, &login), Ok(Some(_)));
            let event = match data {
                Some(data) if member && !columns => Event::default().data(for_older_client(&s, &id, data)),
                Some(data) if member => Event::default().data(data),
                _ => Event::default().data(json!({ "kind": "access" }).to_string()),
            };
            Some((Ok(event), member.then_some((messages, closing, revoked))))
        }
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
    s.audit(
        &login,
        "project.auto-accept",
        Some(&id),
        if body.auto_accept { "on" } else { "off" },
    );
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

/// Asks to join. Owners see the request, and whether the account can push to the repository; with auto-accept on,
/// people who can push join at once, as members.
async fn request_access(State(s): Shared, headers: HeaderMap, Path(id): Path<String>) -> ApiResult {
    let (login, proof) = s.login(&headers).await?;
    let Some((info, _)) = s.db.project(&id).map_err(ApiError::internal)? else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "No shared project with this id on this server.",
        ));
    };
    if let Some(role) = s.db.role(&id, &login).map_err(ApiError::internal)? {
        return Ok(Json(json!({ "access": role.as_str() })));
    }
    let can_push = s.can_push(&proof.github, info.repo.as_deref()).await;
    if info.auto_accept && can_push {
        s.db.set_member(&id, &login, Role::Member).map_err(ApiError::internal)?;
        s.audit(&login, "member.auto-joined", Some(&id), "can push to the repository");
        s.publish(&id, json!({ "kind": "access" }));
        return Ok(Json(json!({ "access": "member" })));
    }
    s.db.add_request(&id, &login, can_push, s.now())
        .map_err(ApiError::internal)?;
    s.audit(&login, "request.made", Some(&id), "");
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "access": "requested" })))
}

async fn decline(State(s): Shared, headers: HeaderMap, Path((id, who)): Path<(String, String)>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.owner(&id, &login)?;
    let who = who.to_lowercase();
    s.db.remove_request(&id, &who).map_err(ApiError::internal)?;
    s.audit(&login, "request.declined", Some(&id), &who);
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
    let who = who.to_lowercase();
    let before = s.db.role(&id, &who).map_err(ApiError::internal)?;
    s.db.set_member(&id, &who, role).map_err(ApiError::membership)?;
    let action = if before.is_some() {
        "member.role"
    } else {
        "member.approved"
    };
    s.audit(&login, action, Some(&id), &format!("{who}: {}", role.as_str()));
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

/// Removes a member (an owner's call), or leaves the project (any member, for themselves).
async fn remove_member(State(s): Shared, headers: HeaderMap, Path((id, who)): Path<(String, String)>) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.role(&id, &login)?;
    let who = who.to_lowercase();
    if who != login {
        s.owner(&id, &login)?;
    }
    s.db.remove_member(&id, &who).map_err(ApiError::membership)?;
    if who == login {
        s.audit(&login, "member.left", Some(&id), "");
    } else {
        s.audit(&login, "member.removed", Some(&id), &who);
    }
    s.publish(&id, json!({ "kind": "access" }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct TaskChange {
    fields: Map<String, Value>,
}

/// Applies the fields someone changed in a task (or creates it) and tells every member. New comments and activity
/// entries are the caller's (`login`) or their agents' (`login/claude`): any other author is written as one of theirs.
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
        .update_task(&id, &task, &body.fields, &login, s.now())
        .map_err(ApiError::internal)?
    {
        Some(merged) => {
            s.publish(&id, json!({ "kind": "task", "task": merged, "by": login }));
            let mut answer = merged;
            if !reads_columns(&headers) {
                let workflow = s.db.workflow(&id).map_err(ApiError::internal)?;
                to_default_column(&workflow, &mut answer);
            }
            Ok(Json(json!({ "task": answer })))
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

/// Sent by the AVAs that read a board's own columns. An older AVA knows only the eight default ones: a task in another
/// column would not load there, and its next push would delete it or move it back. It is told the task sits in the
/// default column of the same kind instead (`to_default_column`), and changes nothing it did not touch.
const COLUMNS_HEADER: &str = "x-ava-columns";

fn reads_columns(headers: &HeaderMap) -> bool {
    headers.contains_key(COLUMNS_HEADER)
}

/// The columns an older AVA knows.
const DEFAULT_COLUMNS: [&str; 8] = [
    "backlog",
    "draft",
    "todo",
    "inProgress",
    "inTesting",
    "inReview",
    "waitingForMerge",
    "done",
];

/// A task as an older AVA can read it: in a column of the board's own, it sits in the default column of that column's
/// kind (an unknown one: todo).
fn to_default_column(workflow: &Value, task: &mut Value) {
    let Some(status) = task.get("status").and_then(Value::as_str) else {
        return;
    };
    if DEFAULT_COLUMNS.contains(&status) {
        return;
    }
    let category = workflow
        .as_array()
        .and_then(|columns| columns.iter().find(|c| c["id"].as_str() == Some(status)))
        .and_then(|c| c["category"].as_str());
    let default = match category {
        Some("backlog") => "backlog",
        Some("started") => "inProgress",
        Some("review") => "inReview",
        Some("done") => "done",
        _ => "todo",
    };
    task["status"] = json!(default);
}

/// An event as an older AVA can read it: a task's in a default column.
fn for_older_client(s: &AppState, project: &str, data: String) -> String {
    let Ok(mut event) = serde_json::from_str::<Value>(&data) else {
        return data;
    };
    if event["kind"] != "task" {
        return data;
    }
    let Ok(workflow) = s.db.workflow(project) else {
        return data;
    };
    to_default_column(&workflow, &mut event["task"]);
    event.to_string()
}

#[derive(Deserialize)]
struct Workflow {
    workflow: Vec<Value>,
}

/// The most columns a board's workflow has.
const MAX_COLUMNS: usize = 64;

/// What a column means, as AVA's `workflow::Category` writes it.
const CATEGORIES: [&str; 5] = ["backlog", "todo", "started", "review", "done"];

/// Sets the board's columns (an empty list: the default ones) and tells every member. The latest write wins, as a
/// whole: the tasks of a column that went are moved by the AVA that removed it, as edits of their own.
async fn set_workflow(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Workflow>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    if body.workflow.len() > MAX_COLUMNS {
        return Err(bad("A board has 64 columns at most."));
    }
    let text = |column: &Value, key: &str| column[key].as_str().is_some_and(|t| !t.trim().is_empty());
    for column in &body.workflow {
        if !text(column, "id") || !text(column, "name") {
            return Err(bad("A column has an id and a name."));
        }
        if !column["category"].as_str().is_some_and(|c| CATEGORIES.contains(&c)) {
            return Err(bad("A column's category is backlog, todo, started, review or done."));
        }
    }
    let workflow = json!(body.workflow);
    s.db.set_workflow(&id, &workflow).map_err(ApiError::internal)?;
    s.audit(
        &login,
        "project.workflow",
        Some(&id),
        &format!("{} columns", body.workflow.len()),
    );
    s.publish(&id, json!({ "kind": "workflow", "workflow": workflow, "by": login }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Properties {
    properties: Vec<Value>,
}

/// The most properties a project has, and options a property has (`properties.rs` in AVA).
const MAX_PROPERTIES: usize = 64;
const MAX_OPTIONS: usize = 200;

/// Sets the project's properties (an empty list: none) and tells every member. The latest write wins, as a whole: the
/// values of a property that went are dropped by the AVA that removed it, as edits of its own.
async fn set_properties(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Properties>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    if body.properties.len() > MAX_PROPERTIES {
        return Err(bad("A project has 64 properties at most."));
    }
    let text = |value: &Value, key: &str| value[key].as_str().is_some_and(|t| !t.trim().is_empty());
    for property in &body.properties {
        if !text(property, "id") || !text(property, "name") {
            return Err(bad("A property has an id and a name."));
        }
        if !matches!(property["type"].as_str(), Some("select" | "multiSelect")) {
            return Err(bad("A property's type is select or multiSelect."));
        }
        let options = property["options"].as_array().map_or(&[][..], Vec::as_slice);
        if options.len() > MAX_OPTIONS {
            return Err(bad("A property has 200 options at most."));
        }
        if !options.iter().all(|o| text(o, "id") && text(o, "name")) {
            return Err(bad("An option has an id and a name."));
        }
    }
    let properties = json!(body.properties);
    s.db.set_properties(&id, &properties).map_err(ApiError::internal)?;
    s.audit(
        &login,
        "project.properties",
        Some(&id),
        &format!("{} properties", body.properties.len()),
    );
    s.publish(
        &id,
        json!({ "kind": "properties", "properties": properties, "by": login }),
    );
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct SprintsBody {
    sprints: Value,
}

/// The most sprints a project keeps (`sprints.rs` in AVA).
const MAX_SPRINTS: usize = 500;

/// Sets the project's sprints (whether it uses them, and the list) and tells every member. The latest write wins, as a
/// whole: the tasks' sprints travel with the tasks.
async fn set_sprints(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<SprintsBody>,
) -> ApiResult {
    let (login, _) = s.login(&headers).await?;
    s.writer(&id, &login)?;
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    let sprints = body.sprints;
    if !sprints["enabled"].is_boolean() && !sprints["enabled"].is_null() {
        return Err(bad("Sprints are on or off."));
    }
    let list = sprints["list"].as_array().map_or(&[][..], Vec::as_slice);
    if list.len() > MAX_SPRINTS {
        return Err(bad("A project keeps 500 sprints at most."));
    }
    let text = |value: &Value, key: &str| value[key].as_str().is_some_and(|t| !t.trim().is_empty());
    if !list
        .iter()
        .all(|sprint| text(sprint, "id") && text(sprint, "name") && text(sprint, "start") && text(sprint, "end"))
    {
        return Err(bad("A sprint has an id, a name and its dates."));
    }
    s.db.set_sprints(&id, &sprints).map_err(ApiError::internal)?;
    s.audit(&login, "project.sprints", Some(&id), &format!("{} sprints", list.len()));
    s.publish(&id, json!({ "kind": "sprints", "sprints": sprints, "by": login }));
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
    let claims = s.db.claims(id, s.wall()).map_err(ApiError::internal)?;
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
    let now = s.wall();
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
    if released && q.force {
        s.audit(&login, "claim.forced", Some(&id), &task);
    }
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
        s.db.heartbeat(&id, &login, &body.sessions, s.wall())
            .map_err(ApiError::internal)?;
    Ok(Json(json!({ "renewed": renewed })))
}

#[derive(Deserialize)]
struct UsageReport {
    device: String,
    days: Vec<usage::UsageRow>,
}

/// AVA's report of its agents' usage in the project, from one Mac: whole days, sent again as they grow. Members and
/// viewers report; when the server does not collect usage, the report is dropped.
async fn report_usage(
    State(s): Shared,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<UsageReport>,
) -> Result<StatusCode, ApiError> {
    let (login, _) = s.login(&headers).await?;
    s.role(&id, &login)?;
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message);
    if body.device.is_empty() || body.device.len() > 128 {
        return Err(bad("A report names its device."));
    }
    if body.days.len() > 5000 {
        return Err(bad("Too many rows in one report."));
    }
    for row in &body.days {
        let short = |text: &str| !text.is_empty() && text.len() <= 100;
        if !usage::valid_day(&row.day) || !short(&row.agent) || !short(&row.model) {
            return Err(bad("Each row has a day (YYYY-MM-DD), an agent and a model."));
        }
        if !row.cost.is_finite() || row.cost < 0.0 {
            return Err(bad("A cost is a positive number."));
        }
    }
    if !s.db.collects_usage().map_err(ApiError::internal)? {
        return Ok(StatusCode::NO_CONTENT);
    }
    s.db.record_usage(&id, &login, &body.device, &body.days)
        .map_err(ApiError::internal)?;
    s.usage_changed(&id);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn fixed() -> Verifier {
        Verifier::Fixed(HashMap::from([
            ("ta".to_owned(), "Alice".to_owned()),
            ("tb".to_owned(), "bob".to_owned()),
        ]))
    }

    fn app() -> Router {
        router(AppState::new(Db::open(":memory:").unwrap(), fixed()))
    }

    /// Alice's project, with Bob in it as a member. Returns its id.
    async fn shared(app: &Router) -> String {
        let (_, created) = call(
            app,
            "POST",
            "/projects",
            "ta",
            json!({ "name": "Store", "repo": "halden/store", "tasks": [{ "id": "t1", "title": "Cart" }] }),
        )
        .await;
        let id = created["id"].as_str().unwrap().to_owned();
        let (status, _) = call(
            app,
            "PUT",
            &format!("/projects/{id}/members/bob"),
            "ta",
            json!({ "role": "member" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        id
    }

    /// The whole body of an event stream, once it ends; `None` when it is still open after five seconds.
    async fn events_until_end(app: &Router, id: &str, token: &str) -> tokio::task::JoinHandle<Option<String>> {
        let request = Request::builder()
            .uri(format!("/projects/{id}/events"))
            .header("authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        tokio::spawn(async move {
            let body = tokio::time::timeout(Duration::from_secs(5), response.into_body().collect()).await;
            Some(String::from_utf8_lossy(&body.ok()?.ok()?.to_bytes()).into_owned())
        })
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

    #[tokio::test]
    async fn the_board_carries_its_columns() {
        let app = app();
        let id = shared(&app).await;
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["workflow"], json!([]), "the default columns: none stored");
        let columns = json!([
            { "id": "todo", "name": "Todo", "category": "todo" },
            { "id": "doing", "name": "Doing", "category": "started", "colour": "warning" },
            { "id": "done", "name": "Done", "category": "done" },
        ]);
        let (status, _) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/workflow"),
            "ta",
            json!({ "workflow": columns }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["workflow"], columns);
        let bad = json!({ "workflow": [{ "id": "x", "name": "X", "category": "someday" }] });
        let (status, _) = call(&app, "PUT", &format!("/projects/{id}/workflow"), "ta", bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        // Not a viewer.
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
            &format!("/projects/{id}/workflow"),
            "tb",
            json!({ "workflow": [] }),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn the_project_carries_its_properties() {
        let app = app();
        let id = shared(&app).await;
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["properties"], json!([]), "none stored");
        let properties = json!([{
            "id": "project", "name": "Project", "type": "multiSelect",
            "options": [{ "id": "odp", "name": "ODP", "colour": "accent" }, { "id": "dae", "name": "DAE" }],
        }]);
        let path = format!("/projects/{id}/properties");
        let (status, _) = call(&app, "PUT", &path, "ta", json!({ "properties": properties })).await;
        assert_eq!(status, StatusCode::OK);
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["properties"], properties);
        // A task's values travel with it, as any field.
        let (_, answer) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "ta",
            json!({ "fields": { "properties": { "project": ["odp"] } } }),
        )
        .await;
        assert_eq!(answer["task"]["properties"], json!({ "project": ["odp"] }));
        let bad = json!({ "properties": [{ "id": "x", "name": "X", "type": "date" }] });
        let (status, _) = call(&app, "PUT", &path, "ta", bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let bad = json!({ "properties": [{ "id": "x", "name": "X", "type": "select", "options": [{ "name": "A" }] }] });
        let (status, _) = call(&app, "PUT", &path, "ta", bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn the_project_carries_its_sprints() {
        let app = app();
        let id = shared(&app).await;
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(
            snapshot["sprints"],
            json!({ "enabled": false, "list": [] }),
            "none stored"
        );
        let sprints = json!({ "enabled": true, "list": [{
            "id": "s1", "name": "Sprint 1", "start": "2026-12-01", "end": "2026-12-14", "state": "active",
            "capacity": { "you": 8 },
        }] });
        let path = format!("/projects/{id}/sprints");
        let (status, _) = call(&app, "PUT", &path, "ta", json!({ "sprints": sprints })).await;
        assert_eq!(status, StatusCode::OK);
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "ta", Value::Null).await;
        assert_eq!(snapshot["sprints"], sprints);
        // A task's sprint travels with it, as any field.
        let (_, answer) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "ta",
            json!({ "fields": { "sprintId": "s1" } }),
        )
        .await;
        assert_eq!(answer["task"]["sprintId"], "s1");
        let bad = json!({ "sprints": { "enabled": true, "list": [{ "id": "s2", "name": "No dates" }] } });
        let (status, _) = call(&app, "PUT", &path, "ta", bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn older_clients_see_tasks_in_default_columns() {
        let app = app();
        let id = shared(&app).await;
        let columns = json!([
            { "id": "backlog", "name": "Backlog", "category": "backlog" },
            { "id": "todo", "name": "Todo", "category": "todo" },
            { "id": "doing", "name": "Doing", "category": "started" },
            { "id": "staging", "name": "Testing in staging", "category": "review" },
            { "id": "done", "name": "Done", "category": "done" },
        ]);
        call(
            &app,
            "PUT",
            &format!("/projects/{id}/workflow"),
            "ta",
            json!({ "workflow": columns }),
        )
        .await;
        // An older AVA (no header) moves nothing it did not touch: it hears the default column of the same kind.
        let (_, answer) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "ta",
            json!({ "fields": { "status": "staging" } }),
        )
        .await;
        assert_eq!(answer["task"]["status"], "inReview");
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "tb", Value::Null).await;
        assert_eq!(snapshot["tasks"][0]["status"], "inReview");
        // One that reads columns gets the board's own.
        let request = Request::builder()
            .uri(format!("/projects/{id}"))
            .header("authorization", "Bearer tb")
            .header(COLUMNS_HEADER, "1")
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let snapshot: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(snapshot["tasks"][0]["status"], "staging");
        // A column the board no longer has reads as todo; the default ones as they are.
        let mut task = json!({ "status": "gone" });
        to_default_column(&columns, &mut task);
        assert_eq!(task["status"], "todo");
        let mut task = json!({ "status": "waitingForMerge" });
        to_default_column(&columns, &mut task);
        assert_eq!(task["status"], "waitingForMerge");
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
        assert!(
            !html.contains("halden/store"),
            "not the repository: anyone with the link sees the page"
        );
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

    #[tokio::test]
    async fn a_removed_member_stops_hearing_the_project() {
        let app = app();
        let id = shared(&app).await;
        let stream = events_until_end(&app, &id, "tb").await;
        let (status, _) = call(
            &app,
            "DELETE",
            &format!("/projects/{id}/members/bob"),
            "ta",
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        call(
            &app,
            "PUT",
            &format!("/projects/{id}/tasks/t1"),
            "ta",
            json!({ "fields": { "title": "Secret" } }),
        )
        .await;
        let body = stream.await.unwrap().expect("the stream ends");
        assert!(body.contains("access"), "one last access event");
        assert!(!body.contains("Secret"));
    }

    #[tokio::test]
    async fn streams_end_when_the_server_stops() {
        let state = AppState::new(Db::open(":memory:").unwrap(), fixed());
        let app = router(state.clone());
        let id = shared(&app).await;
        let stream = events_until_end(&app, &id, "ta").await;
        state.shut_down();
        assert!(stream.await.unwrap().is_some());
    }

    #[tokio::test]
    async fn only_members_leave() {
        let state = AppState::new(Db::open(":memory:").unwrap(), fixed());
        let app = router(state.clone());
        let (_, created) = call(&app, "POST", "/projects", "ta", json!({ "name": "Store" })).await;
        let id = created["id"].as_str().unwrap();
        let (status, _) = call(
            &app,
            "DELETE",
            &format!("/projects/{id}/members/bob"),
            "tb",
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (status, _) = call(&app, "DELETE", "/projects/nope/members/bob", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(state.channels.lock().unwrap().is_empty(), "no channel for nobody");
        let (status, _) = call(
            &app,
            "DELETE",
            &format!("/projects/{id}/members/alice"),
            "ta",
            Value::Null,
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT, "the last owner stays");
    }

    #[tokio::test]
    async fn stamps_go_on_after_the_clock_went_back() {
        let db = Db::open(":memory:").unwrap();
        let wall = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
        let ahead = wall + 24 * 3600 * 1000;
        let id = db
            .create_project(
                "Store",
                None,
                "alice",
                &[json!({ "id": "t1", "title": "A" })],
                &[],
                ahead,
            )
            .unwrap();
        let app = router(AppState::new(db, fixed()));
        let change = json!({ "fields": { "title": "B" } });
        let (status, changed) = call(&app, "PUT", &format!("/projects/{id}/tasks/t1"), "ta", change).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(changed["task"]["title"], "B", "not dropped behind the stored stamps");
        // Claims still expire by the wall clock, not by the stamps a day ahead.
        let claim = json!({ "agent": "claude", "session": "feat" });
        let (status, held) = call(&app, "POST", &format!("/projects/{id}/tasks/t1/claim"), "ta", claim).await;
        assert_eq!(status, StatusCode::OK);
        let at = held["claim"]["heartbeat"].as_u64().unwrap();
        assert!(at < ahead, "claimed at the wall clock's time");
    }

    #[tokio::test]
    async fn new_comments_are_by_their_sender() {
        let app = app();
        let id = shared(&app).await;
        let uri = format!("/projects/{id}/tasks/t1");
        let mine = json!({ "fields": { "comments": [{ "id": "c1", "author": "bob", "createdAt": 1 }],
            "activity": [{ "at": 1, "actor": "bob/claude", "action": "commented" }] } });
        let (status, _) = call(&app, "PUT", &uri, "tb", mine).await;
        assert_eq!(status, StatusCode::OK);
        // Signed as Alice, or by a name of AVA's ("GitHub") from a version that sent it as is: Bob's all the same.
        let forged = json!({ "fields": { "comments": [
            { "id": "c1", "author": "bob", "createdAt": 1 },
            { "id": "c2", "author": "alice", "createdAt": 2 },
        ], "activity": [{ "at": 2, "actor": "GitHub", "action": "assignees" }] } });
        let (status, task) = call(&app, "PUT", &uri, "tb", forged).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(task["task"]["comments"][1]["id"], "c2", "the comment keeps its id");
        assert_eq!(task["task"]["comments"][1]["author"], "bob/alice");
        assert_eq!(task["task"]["activity"][1]["actor"], "bob/github");
        let theirs = json!({ "fields": { "comments": [
            { "id": "c1", "author": "bob", "createdAt": 1 },
            { "id": "c3", "author": "Alice", "createdAt": 3 },
        ] } });
        let (status, task) = call(&app, "PUT", &uri, "ta", theirs).await;
        assert_eq!(status, StatusCode::OK, "Bob's comment is already there");
        assert_eq!(task["task"]["comments"][0]["author"], "bob", "and keeps its author");
        assert_eq!(task["task"]["comments"][2]["author"], "Alice");
    }

    #[tokio::test]
    async fn strangers_find_only_what_they_may_read() {
        // GitHub through a closed port: nobody can read any repository.
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}")).unwrap())
            .build()
            .unwrap();
        let state = AppState::new(Db::open(":memory:").unwrap(), Verifier::GitHub(client));
        for (token, login) in [("ta", "alice"), ("tb", "bob")] {
            let hash: [u8; 32] = Sha256::digest(token.as_bytes()).into();
            state
                .seen
                .lock()
                .unwrap()
                .insert(hash, (login.to_owned(), Instant::now()));
        }
        let app = router(state);
        let body = json!({ "name": "Store", "repo": "halden/store" });
        let (_, created) = call(&app, "POST", "/projects", "ta", body).await;
        let id = created["id"].as_str().unwrap();
        let (_, found) = call(&app, "GET", "/projects?repo=halden/store", "ta", Value::Null).await;
        assert_eq!(found["projects"][0]["access"], "owner");
        let (status, found) = call(&app, "GET", "/projects?repo=halden/store", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(found["login"], "bob");
        assert_eq!(found["projects"], json!([]), "Bob cannot read the repository");
        call(&app, "POST", &format!("/projects/{id}/requests"), "tb", Value::Null).await;
        let (_, found) = call(&app, "GET", "/projects?repo=halden/store", "tb", Value::Null).await;
        assert_eq!(found["projects"][0]["access"], "requested");
    }

    /// A closed server: Alice is its admin; Bob and Carol (`tc`, in the `halden` organisation) are not yet allowed.
    fn closed() -> (Router, Arc<AppState>) {
        let tokens = HashMap::from([
            ("ta".to_owned(), "Alice".to_owned()),
            ("tb".to_owned(), "bob".to_owned()),
            ("tc".to_owned(), "carol".to_owned()),
        ]);
        let state = unclaimed("http://127.0.0.1:1", tokens);
        state.db.claim_server("alice", 1).unwrap();
        state.setup.lock().unwrap().code = None;
        (router(state.clone()), state)
    }

    /// A server waiting for its owner, GitHub's web at `github_web`.
    fn unclaimed(github_web: &str, tokens: HashMap<String, String>) -> Arc<AppState> {
        let access = Access {
            open: false,
            client_id: "test-client".into(),
            github_web: github_web.into(),
            dev_orgs: HashMap::from([("carol".to_owned(), vec!["Halden".to_owned()])]),
            console: false,
            accept_github_tokens: true,
            ..Access::default()
        };
        AppState::with_access(Db::open(":memory:").unwrap(), Verifier::Fixed(tokens), access)
    }

    /// A stand-in for a GitLab instance's device flow and `userinfo`: Dana, in `halden/platform`. The device grant
    /// gives `a1`, a refresh `a2`; any other token is refused.
    async fn fake_gitlab() -> String {
        let app = Router::new()
            .route(
                "/oauth/authorize_device",
                post(|body: String| async move {
                    assert!(body.contains("client_id=gl-app") && body.contains("scope=openid%20read_user"));
                    Json(json!({
                        "device_code": "gdc", "user_code": "GLAB-1234", "verification_uri": "https://gitlab.test/oauth/device",
                        "verification_uri_complete": "https://gitlab.test/oauth/device?user_code=GLAB-1234",
                        "expires_in": 300, "interval": 0
                    }))
                }),
            )
            .route(
                "/oauth/token",
                post(|body: String| async move {
                    if body.contains("grant_type=refresh_token") {
                        assert!(body.contains("refresh_token=r1"), "{body}");
                        return Json(json!({ "access_token": "a2", "refresh_token": "r2", "expires_in": 7200 }));
                    }
                    assert!(body.contains("device_code=gdc"), "{body}");
                    Json(json!({ "access_token": "a1", "refresh_token": "r1", "expires_in": 7200 }))
                }),
            )
            .route(
                "/oauth/userinfo",
                axum::routing::get(|headers: HeaderMap| async move {
                    let bearer = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
                    if bearer == "Bearer a1" || bearer == "Bearer a2" {
                        Json(json!({ "sub": "7", "nickname": "dana", "preferred_username": "Dana",
                                     "groups": ["halden/platform", "oss"] }))
                        .into_response()
                    } else {
                        StatusCode::UNAUTHORIZED.into_response()
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{addr}")
    }

    /// A stand-in for github.com's device flow: every sign-in comes back as the token in `token`.
    async fn fake_github(token: Arc<Mutex<String>>) -> String {
        let app = Router::new()
            .route(
                "/login/device/code",
                post(|| async {
                    Json(json!({
                        "device_code": "dc", "user_code": "ABCD-1234",
                        "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 0
                    }))
                }),
            )
            .route(
                "/login/oauth/access_token",
                post(move || async move { Json(json!({ "access_token": token.lock().unwrap().clone() })) }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{addr}")
    }

    /// A browser's request: status, headers and body.
    async fn browse(
        app: &Router,
        uri: &str,
        cookie: Option<&str>,
        form: Option<&str>,
    ) -> (StatusCode, axum::http::HeaderMap, String) {
        let mut request = Request::builder().uri(uri);
        if let Some(cookie) = cookie {
            request = request.header("cookie", cookie);
        }
        let request = match form {
            Some(form) => request
                .method("POST")
                .header("content-type", "application/x-www-form-urlencoded")
                .body(Body::from(form.to_owned())),
            None => request.body(Body::empty()),
        }
        .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let (status, headers) = (response.status(), response.headers().clone());
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, headers, String::from_utf8_lossy(&bytes).into_owned())
    }

    /// The value a response sets for a cookie.
    fn set_cookie(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
        headers
            .get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find_map(|v| v.strip_prefix(&format!("{name}=")))
            .map(|v| v.split(';').next().unwrap_or("").to_owned())
    }

    /// Signs in through the fake GitHub, from the device page on: answers the device page's response.
    async fn through_github(
        app: &Router,
        started: &axum::http::HeaderMap,
    ) -> (StatusCode, axum::http::HeaderMap, String) {
        assert_eq!(started.get("location").unwrap(), "/admin/device");
        let device = set_cookie(started, "ava_device").unwrap();
        browse(app, "/admin/device", Some(&format!("ava_device={device}")), None).await
    }

    fn fixed_tokens() -> HashMap<String, String> {
        HashMap::from([
            ("ta".to_owned(), "Alice".to_owned()),
            ("tb".to_owned(), "bob".to_owned()),
        ])
    }

    #[tokio::test]
    async fn the_setup_code_and_github_make_an_owner() {
        let token = Arc::new(Mutex::new("ta".to_owned()));
        let state = unclaimed(&fake_github(token.clone()).await, fixed_tokens());
        let app = router(state.clone());
        let (status, refused) = call(&app, "GET", "/projects?repo=-", "ta", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(refused["code"], "not-allowed");
        assert!(refused["error"].as_str().unwrap().contains("not set up"));
        let (_, _, html) = browse(&app, "/", None, None).await;
        assert!(html.contains("Set up this sync server"));
        let (status, _, _) = browse(&app, "/admin", None, None).await;
        assert_eq!(status, StatusCode::SEE_OTHER, "no admin page before the setup");

        let (status, _, html) = browse(&app, "/admin/setup", None, Some("code=WRONG")).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(html.contains("not the setup code"));
        let code = state.setup_code().unwrap().to_lowercase().replace('-', " ");
        let (status, started, _) = browse(&app, "/admin/setup", None, Some(&format!("code={code}"))).await;
        assert_eq!(status, StatusCode::SEE_OTHER, "the code, typed loosely");
        let (status, signed, _) = through_github(&app, &started).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        assert_eq!(state.db.owner().unwrap().as_deref(), Some("alice"));
        assert!(state.setup_code().is_none());
        let session = set_cookie(&signed, "ava_admin").unwrap();
        let (_, _, html) = browse(&app, "/admin", Some(&format!("ava_admin={session}")), None).await;
        assert!(html.contains("Signed in as alice") && html.contains("server.claimed"));
        let (status, _) = call(&app, "GET", "/projects?repo=-", "ta", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "the owner uses the server");
        let (_, _, html) = browse(&app, "/", None, None).await;
        assert!(html.contains("Settings › Sharing") && !html.contains("Set up"));

        // Someone else signing in later is not an admin.
        *token.lock().unwrap() = "tb".into();
        let (_, started, _) = browse(&app, "/admin/login", None, Some("")).await;
        let (status, _, html) = through_github(&app, &started).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(html.contains("Not an admin"));
    }

    #[tokio::test]
    async fn a_second_setup_finishing_late_claims_nothing() {
        let token = Arc::new(Mutex::new("ta".to_owned()));
        let state = unclaimed(&fake_github(token.clone()).await, fixed_tokens());
        let app = router(state.clone());
        for _ in 0..30 {
            browse(&app, "/admin/setup", None, Some("code=WRONG")).await;
        }
        let code = state.setup_code().unwrap();
        let (_, first, _) = browse(&app, "/admin/setup", None, Some(&format!("code={code}"))).await;
        let (_, second, _) = browse(&app, "/admin/setup", None, Some(&format!("code={code}"))).await;
        let (status, _, _) = through_github(&app, &first).await;
        assert_eq!(status, StatusCode::SEE_OTHER, "wrong tries lock nobody out");
        *token.lock().unwrap() = "tb".into();
        let (status, _, html) = through_github(&app, &second).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(html.contains("Not an admin"));
        assert_eq!(state.db.owner().unwrap().as_deref(), Some("alice"));
        let refusals = state.db.audit_log(50).unwrap();
        assert_eq!(
            refusals.iter().filter(|e| e.action == "setup.refused").count(),
            1,
            "logged once a minute"
        );
    }

    #[tokio::test]
    async fn the_owner_chooses_admins() {
        let (app, state) = closed();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (token, csrf) = admin::test_session(&state, "alice");
        let cookie = format!("ava_admin={token}");
        browse(
            &app,
            "/admin/admins",
            Some(&cookie),
            Some(&format!("csrf={csrf}&login=Bob")),
        )
        .await;
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "an admin uses the server");
        let (bob, bob_csrf) = admin::test_session(&state, "bob");
        let (status, _, _) = browse(
            &app,
            "/admin/admins/remove",
            Some(&format!("ava_admin={bob}")),
            Some(&format!("csrf={bob_csrf}&login=alice")),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "only the owner");
        browse(
            &app,
            "/admin/admins/remove",
            Some(&cookie),
            Some(&format!("csrf={csrf}&login=bob")),
        )
        .await;
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        browse(
            &app,
            "/admin/admins/remove",
            Some(&cookie),
            Some(&format!("csrf={csrf}&login=alice")),
        )
        .await;
        assert_eq!(state.db.owner().unwrap().as_deref(), Some("alice"), "the owner stays");
    }

    #[tokio::test]
    async fn a_closed_server_lets_in_its_admins_and_allowlist_only() {
        let (app, state) = closed();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "ta", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "the admin");
        let (status, refused) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(refused["code"], "not-allowed");
        state.db.allow("bob", "alice", 1).unwrap();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "an allowed login");
        state.db.disallow("bob").unwrap();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(
            status,
            StatusCode::FORBIDDEN,
            "taken off the list: refused at once, cached token or not"
        );
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tc", Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        state.db.allow("org:halden", "alice", 1).unwrap();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tc", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "a member of an allowed organisation");
    }

    #[tokio::test]
    async fn taking_someone_off_the_allowlist_ends_their_event_stream() {
        let (app, state) = closed();
        state.db.allow("bob", "alice", 1).unwrap();
        let id = shared(&app).await;
        let stream = events_until_end(&app, &id, "tb").await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        state.disallow("bob", "alice").unwrap();
        assert!(stream.await.unwrap().is_some(), "the stream ended");
        let log = state.db.audit_log(2).unwrap();
        let actions: Vec<&str> = log.iter().map(|e| e.action.as_str()).collect();
        assert_eq!(
            actions,
            ["access.refused", "allowlist.removed"],
            "the stream checked bob again"
        );
        assert_eq!(log[1].detail, "bob");
    }

    #[tokio::test]
    async fn an_open_server_lets_everyone_in() {
        let app = app();
        let (status, _) = call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let (_, html) = page(&app, "/").await;
        assert!(html.contains("Development mode"));
    }

    #[tokio::test]
    async fn the_audit_log_keeps_access_and_membership() {
        let (app, state) = closed();
        call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        call(&app, "GET", "/projects?repo=-", "tb", Value::Null).await;
        state.db.allow("bob", "alice", 1).unwrap();
        shared(&app).await;
        let log = state.db.audit_log(50).unwrap();
        let actions: Vec<(&str, &str)> = log.iter().map(|e| (e.actor.as_str(), e.action.as_str())).collect();
        assert_eq!(
            actions,
            [
                ("alice", "member.approved"),
                ("alice", "project.created"),
                ("bob", "access.refused")
            ],
            "newest first, and one refusal for two tries"
        );
        assert_eq!(log[0].detail, "bob: member");
        assert_eq!(log[1].project_name.as_deref(), Some("Store"));
    }

    async fn admin_page(app: &Router, uri: &str, cookie: Option<&str>, form: Option<&str>) -> (StatusCode, String) {
        let mut request = Request::builder().uri(uri);
        if let Some(cookie) = cookie {
            request = request.header("cookie", format!("other=1; ava_admin={cookie}"));
        }
        let request = match form {
            Some(form) => request
                .method("POST")
                .header("content-type", "application/x-www-form-urlencoded")
                .body(Body::from(form.to_owned())),
            None => request.body(Body::empty()),
        }
        .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    #[tokio::test]
    async fn admins_keep_the_allowlist_from_the_admin_page() {
        let (app, state) = closed();
        let (_, html) = admin_page(&app, "/admin", None, None).await;
        assert!(html.contains("Sign in with GitHub"));
        let (token, csrf) = admin::test_session(&state, "alice");
        let (status, html) = admin_page(&app, "/admin", Some(&token), None).await;
        assert_eq!(status, StatusCode::OK);
        assert!(html.contains("Signed in as alice") && html.contains(&csrf));
        let (status, _) = admin_page(&app, "/admin/allowed", Some(&token), Some("csrf=forged&entry=bob")).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "a form from elsewhere");
        assert!(!state.db.is_allowed("bob").unwrap());
        let form = format!("csrf={csrf}&entry=%40Bob");
        let (status, _) = admin_page(&app, "/admin/allowed", Some(&token), Some(&form)).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        assert!(state.db.is_allowed("bob").unwrap());
        let (_, html) = admin_page(&app, "/admin", Some(&token), None).await;
        assert!(html.contains("<code>bob</code>") && html.contains("allowlist.added"));
        let form = format!("csrf={csrf}&entry=bob");
        admin_page(&app, "/admin/allowed/remove", Some(&token), Some(&form)).await;
        assert!(!state.db.is_allowed("bob").unwrap());
        // Someone who is no longer an admin, with a session from before: signed out.
        let (token, _) = admin::test_session(&state, "bob");
        let (_, html) = admin_page(&app, "/admin", Some(&token), None).await;
        assert!(!html.contains("Signed in"));
    }

    #[tokio::test]
    async fn the_admin_page_escapes_what_it_shows() {
        let (app, state) = closed();
        state.db.audit(1, "<script>", "x", None, "<b>").unwrap();
        let (token, _) = admin::test_session(&state, "alice");
        let (_, html) = admin_page(&app, "/admin", Some(&token), None).await;
        assert!(!html.contains("<script>") && html.contains("&lt;script&gt;"));
    }

    fn usage_report(device: &str, cost: f64) -> Value {
        json!({ "device": device, "days": [{
            "day": "2026-12-10", "agent": "claude", "model": "claude-opus-5-5",
            "requests": 3, "input": 10, "output": 20, "cacheRead": 0, "cacheWrite": 0, "cost": cost
        }] })
    }

    #[tokio::test]
    async fn usage_adds_devices_and_never_drops() {
        let state = AppState::new(Db::open(":memory:").unwrap(), fixed());
        let app = router(state.clone());
        let id = shared(&app).await;
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "tb", Value::Null).await;
        assert_eq!(snapshot["collectsUsage"], true);
        let uri = format!("/projects/{id}/usage");
        let (status, _) = call(&app, "PUT", &uri, "tb", usage_report("mac-1", 2.0)).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        call(&app, "PUT", &uri, "tb", usage_report("mac-2", 1.0)).await;
        call(&app, "PUT", &uri, "tb", usage_report("mac-1", 0.5)).await;
        let rows = state.db.usage(&usage::UsageFilter::default()).unwrap();
        assert_eq!(rows.len(), 1);
        assert!((rows[0].cost - 3.0).abs() < 1e-9);
        assert_eq!(rows[0].login.as_deref(), Some("bob"));
        let (status, _) = call(
            &app,
            "PUT",
            &uri,
            "tb",
            json!({ "device": "m", "days": [{
            "day": "yesterday", "agent": "claude", "model": "x" }] }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn usage_needs_membership() {
        let state = AppState::new(Db::open(":memory:").unwrap(), fixed());
        let app = router(state.clone());
        let (_, created) = call(
            &app,
            "POST",
            "/projects",
            "ta",
            json!({ "name": "Store", "repo": "halden/store" }),
        )
        .await;
        let id = created["id"].as_str().unwrap();
        let (status, _) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/usage"),
            "tb",
            usage_report("m", 1.0),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert!(state.db.usage(&usage::UsageFilter::default()).unwrap().is_empty());
    }

    #[tokio::test]
    async fn usage_off_stores_nothing() {
        let state = AppState::new(Db::open(":memory:").unwrap(), fixed());
        let app = router(state.clone());
        let id = shared(&app).await;
        state.db.set_collects_usage(false).unwrap();
        let (_, snapshot) = call(&app, "GET", &format!("/projects/{id}"), "tb", Value::Null).await;
        assert_eq!(snapshot["collectsUsage"], false);
        let (status, _) = call(
            &app,
            "PUT",
            &format!("/projects/{id}/usage"),
            "tb",
            usage_report("m", 1.0),
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
        assert!(state.db.usage(&usage::UsageFilter::default()).unwrap().is_empty());
    }

    /// A closed server Alice owns, its GitHub the fake one (whose sign-ins come back as `token`).
    async fn owned_with_github(token: &str) -> (Router, Arc<AppState>) {
        let state = unclaimed(
            &fake_github(Arc::new(Mutex::new(token.to_owned()))).await,
            fixed_tokens(),
        );
        state.db.claim_server("alice", 1).unwrap();
        state.setup.lock().unwrap().code = None;
        (router(state.clone()), state)
    }

    /// Signs in as a member through the fake GitHub, as `login`: the session token.
    async fn member_session(app: &Router, login: &str) -> String {
        let (status, started) = call(app, "POST", "/auth/device", "", Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(started["userCode"], "ABCD-1234");
        assert_eq!(started["verificationUri"], "https://github.com/login/device");
        let handle = started["handle"].as_str().unwrap().to_owned();
        let (status, done) = call(app, "POST", "/auth/poll", "", json!({ "handle": handle })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(done["status"], "done");
        assert_eq!(done["login"], login);
        let (status, _) = call(app, "POST", "/auth/poll", "", json!({ "handle": handle })).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "a sign-in answers its session once");
        done["token"].as_str().unwrap().to_owned()
    }

    #[tokio::test]
    async fn a_device_sign_in_gives_a_session_for_the_api_and_events() {
        let (app, state) = owned_with_github("ta").await;
        let session = member_session(&app, "alice").await;
        assert!(session.starts_with(auth::SESSION_PREFIX) && session.len() >= 64);
        let stored = state
            .db
            .conn()
            .query_row("SELECT token_hash, github FROM member_sessions", [], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            });
        let (stored_hash, github) = stored.unwrap();
        assert_eq!(stored_hash, admin::hash(&session), "kept hashed");
        assert_eq!(github, "ta", "with GitHub's own token, to check organisations");

        let (status, created) = call(&app, "POST", "/projects", &session, json!({ "name": "Store" })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(created["login"], "alice");
        let id = created["id"].as_str().unwrap().to_owned();
        let stream = events_until_end(&app, &id, &session).await;
        let (status, _) = call(&app, "GET", &format!("/projects/{id}"), &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK);

        // Signing out ends the session, and the event stream it held.
        let (status, _) = call(&app, "POST", "/auth/signout", &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert!(stream.await.unwrap().is_some(), "the stream ends");
        let (status, refused) = call(&app, "GET", &format!("/projects/{id}"), &session, Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(refused["code"], "sign-in");
    }

    #[tokio::test]
    async fn expired_and_unknown_sessions_are_refused() {
        let (app, state) = owned_with_github("ta").await;
        let session = member_session(&app, "alice").await;
        let hash = admin::hash(&session);
        state.db.renew_member_session(&hash, 1).unwrap();
        let (status, refused) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(refused["code"], "sign-in");
        assert!(
            state.db.member_session(&hash, state.wall()).unwrap().is_none(),
            "dropped"
        );
        let (status, _) = call(&app, "GET", "/projects?repo=-", "avs_made-up", Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_session_in_use_is_renewed() {
        let (app, state) = owned_with_github("ta").await;
        let session = member_session(&app, "alice").await;
        let hash = admin::hash(&session);
        let soon = state.wall() + 3600 * 1000;
        state.db.renew_member_session(&hash, soon).unwrap();
        let (status, _) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let expires = state.db.member_session(&hash, state.wall()).unwrap().unwrap().expires;
        assert!(expires > soon + 80 * 24 * 3600 * 1000, "90 days from its last use");
    }

    #[tokio::test]
    async fn a_session_is_still_held_to_the_allowlist() {
        let (app, state) = owned_with_github("tb").await;
        let session = member_session(&app, "bob").await;
        let (status, refused) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "bob is not on the allowlist");
        assert_eq!(refused["code"], "not-allowed");
        state.db.allow("bob", "alice", 1).unwrap();
        let (status, found) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(found["login"], "bob");
    }

    #[tokio::test]
    async fn members_sign_in_with_gitlab_and_groups_let_them_in() {
        let gitlab = fake_gitlab().await;
        let host = gitlab::host_of(&gitlab);
        let access = Access {
            open: false,
            gitlab_web: gitlab.clone(),
            gitlab_client_id: "gl-app".into(),
            ..Access::default()
        };
        let state = AppState::with_access(Db::open(":memory:").unwrap(), Verifier::Fixed(fixed_tokens()), access);
        state.db.claim_server("alice", 1).unwrap();
        state.setup.lock().unwrap().code = None;
        let app = router(state.clone());

        let (_, offered) = call(&app, "GET", "/auth/providers", "", Value::Null).await;
        assert_eq!(offered["gitlab"], json!(host));
        let (status, started) = call(&app, "POST", "/auth/device", "", json!({ "provider": "gitlab" })).await;
        assert_eq!(status, StatusCode::OK, "{started}");
        assert_eq!(started["provider"], "gitlab");
        assert_eq!(started["userCode"], "GLAB-1234");
        assert_eq!(
            started["verificationUri"],
            "https://gitlab.test/oauth/device?user_code=GLAB-1234"
        );
        let handle = started["handle"].as_str().unwrap();
        let (_, done) = call(&app, "POST", "/auth/poll", "", json!({ "handle": handle })).await;
        let login = format!("dana@{host}");
        assert_eq!(done["login"], json!(login));
        let session = done["token"].as_str().unwrap().to_owned();
        let hash = admin::hash(&session);
        let kept = state.db.member_session(&hash, state.wall()).unwrap().unwrap().github;
        assert!(gitlab::is_grant(&kept), "GitLab's grant stays on the server");

        let (status, refused) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "not on the allowlist yet");
        assert_eq!(refused["code"], "not-allowed");
        state.db.allow("group:halden", "alice", 1).unwrap();
        let (status, found) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK, "in a subgroup of halden");
        assert_eq!(found["login"], json!(login));

        // Two hours on, the grant is refreshed and kept.
        let mut old = gitlab::Grant::decode(&kept).unwrap();
        old.expires = 0;
        state.db.set_member_grant(&hash, &old.encode()).unwrap();
        state.gitlab_groups.lock().unwrap().clear();
        let (status, _) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let fresh = state.db.member_session(&hash, state.wall()).unwrap().unwrap().github;
        assert_eq!(gitlab::Grant::decode(&fresh).unwrap().access, "a2");

        // A grant is the server's own: one sent as a bearer is not taken.
        let (status, _) = call(&app, "GET", "/projects?repo=-", &fresh, Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        // Taken off the allowlist, the group lets no one in.
        state.disallow("group:halden", "alice").unwrap();
        let (status, _) = call(&app, "GET", "/projects?repo=-", &session, Value::Null).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn gitlab_sign_in_waits_for_its_application() {
        let (app, _) = owned_with_github("ta").await;
        let (_, offered) = call(&app, "GET", "/auth/providers", "", Value::Null).await;
        assert_eq!(offered, json!({ "github": true, "gitlab": null }));
        let (status, refused) = call(&app, "POST", "/auth/device", "", json!({ "provider": "gitlab" })).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(refused["error"].as_str().unwrap().contains("GitLab"));
    }

    #[tokio::test]
    async fn member_and_admin_sign_ins_stay_apart() {
        let (app, _) = owned_with_github("ta").await;
        let (_, started) = call(&app, "POST", "/auth/device", "", Value::Null).await;
        let handle = started["handle"].as_str().unwrap();
        let (status, headers, _) = browse(&app, "/admin/device", Some(&format!("ava_device={handle}")), None).await;
        assert_eq!(status, StatusCode::SEE_OTHER);
        assert_eq!(
            headers.get("location").unwrap(),
            "/admin",
            "no admin session from a member's sign-in"
        );
        assert!(set_cookie(&headers, "ava_admin").is_none());
    }

    #[tokio::test]
    async fn github_tokens_are_refused_once_turned_off() {
        let access = Access {
            accept_github_tokens: false,
            ..Access::default()
        };
        let github = AppState::with_access(
            Db::open(":memory:").unwrap(),
            Verifier::GitHub(reqwest::Client::new()),
            access,
        );
        let (status, refused) = call(&router(github), "GET", "/projects?repo=-", "gho_someone", Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "refused without asking GitHub");
        assert_eq!(refused["code"], "sign-in");
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains("no longer takes GitHub tokens")
        );

        let access = Access {
            accept_github_tokens: false,
            ..Access::default()
        };
        let dev = router(AppState::with_access(Db::open(":memory:").unwrap(), fixed(), access));
        let (status, _) = call(&dev, "GET", "/projects?repo=-", "ta", Value::Null).await;
        assert_eq!(status, StatusCode::OK, "development tokens still work");
        let (status, missing) = call(&dev, "GET", "/projects?repo=-", "", Value::Null).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(missing["code"], "sign-in");
    }
}
