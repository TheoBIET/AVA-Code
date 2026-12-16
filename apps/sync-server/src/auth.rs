//! Members' sign-in: how a member's AVA gets the server's own session token, so the person's GitHub token never
//! reaches the server.
//!
//! AVA asks for a sign-in (`POST /auth/device`): the server starts GitHub's device flow through AVA Code's OAuth App,
//! with `read:org` only, and answers the code to enter on github.com and a handle to follow it with. AVA then asks
//! `POST /auth/poll` until GitHub says how it went; once approved, the server learns the login with GitHub's token,
//! keeps that token (it only reads organisation memberships, for the allowlist), and answers a session token of its
//! own: random, stored hashed, good for 90 days from its last use. `POST /auth/signout` ends it.
//!
//! The same with GitLab when the server has a GitLab application (`gitlab.rs`): `POST /auth/device` with
//! `{"provider": "gitlab"}`, a login `username@host`. `GET /auth/providers` says which ones the server offers.

use std::sync::Arc;
use std::time::Instant;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::admin::{self, Provider, Purpose, Start, Step};
use crate::{ApiError, AppState};

/// How a session token starts, so the server tells it from a GitHub token (`gho_`, `ghp_`…) at a glance.
pub const SESSION_PREFIX: &str = "avs_";
/// How long a session lasts after its last use.
const SESSION_MS: u64 = 90 * 24 * 3600 * 1000;
/// A session is renewed when used at most this long after it was last renewed: one write a day, not one a request.
const RENEW_AFTER_MS: u64 = 24 * 3600 * 1000;

type Shared = State<Arc<AppState>>;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/auth/providers", get(providers))
        .route("/auth/device", post(device))
        .route("/auth/poll", post(poll))
        .route("/auth/signout", post(sign_out))
}

/// A new session token: 366 random bits from three v4 UUIDs, hex, after the prefix.
fn session_token() -> String {
    format!(
        "{SESSION_PREFIX}{}{}",
        admin::random_token(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Pushes a used session's end back to 90 days from now, once a day at most.
pub(crate) fn renew(s: &AppState, session: &str, expires: u64) {
    let now = s.wall();
    if now + SESSION_MS >= expires + RENEW_AFTER_MS
        && let Err(e) = s.db.renew_member_session(session, now + SESSION_MS)
    {
        eprintln!("ava-sync: {e}");
    }
}

/// What members can sign in with: GitHub, and the GitLab instance when the server has an application on it.
async fn providers(State(s): Shared) -> Json<Value> {
    let gitlab = (!s.access.gitlab_client_id.is_empty()).then(|| crate::gitlab::host_of(&s.access.gitlab_web));
    Json(json!({ "github": !s.access.client_id.is_empty(), "gitlab": gitlab }))
}

/// Starts a member's sign-in: the code to enter on GitHub (or GitLab), where, and the handle to ask how it went with.
async fn device(State(s): Shared, body: Option<Json<Value>>) -> Result<Json<Value>, ApiError> {
    // `{"provider": "gitlab"}`; any other body (none, `{}`, `null`) signs in with GitHub.
    let provider = Provider::named(body.as_ref().and_then(|Json(b)| b["provider"].as_str()));
    let handle = match admin::begin_device_on(&s, Purpose::Member, provider).await {
        Start::Started(handle) => handle,
        Start::Unavailable => {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                match provider {
                    Provider::GitHub => "This sync server has no GitHub OAuth App to sign in with.",
                    Provider::GitLab => "This sync server has no GitLab application to sign in with.",
                },
            ));
        }
        Start::Busy => {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-ins under way on this sync server: try again in a few minutes.",
            ));
        }
        Start::GitHubDown => {
            return Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                &format!("{} did not answer: try again in a moment.", provider.name()),
            ));
        }
    };
    let device = s
        .devices
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&admin::hash(&handle))
        .cloned()
        .ok_or_else(|| ApiError::internal("a sign-in vanished as it started".into()))?;
    Ok(Json(json!({
        "handle": handle,
        "userCode": device.user_code,
        "verificationUri": device.verification_uri,
        "interval": device.interval.as_secs().max(1),
        "provider": device.provider.key(),
        "expiresIn": device.expires.saturating_duration_since(Instant::now()).as_secs(),
    })))
}

#[derive(Deserialize)]
struct PollBody {
    handle: String,
}

/// How a member's sign-in goes: `{status: "pending", interval}` until GitHub approves, then
/// `{status: "done", token, login}`, the session token answered once. A sign-in that failed or expired answers 400.
async fn poll(State(s): Shared, Json(body): Json<PollBody>) -> Result<Json<Value>, ApiError> {
    let github = match admin::step_device_key(&s, &admin::hash(&body.handle), true).await {
        Step::Missing => {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "This sign-in is over: start again.",
            ));
        }
        Step::Failed(message) => return Err(ApiError::new(StatusCode::BAD_REQUEST, message)),
        Step::Waiting(device) => {
            let wait = device
                .next_poll
                .saturating_duration_since(Instant::now())
                .as_secs()
                .max(1);
            return Ok(Json(json!({ "status": "pending", "interval": wait })));
        }
        Step::Token(_, github) => github,
    };
    let login = s.who(&github).await.ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            "GitHub or GitLab did not say who you are: try again.",
        )
    })?;
    let token = session_token();
    s.db.open_member_session(&admin::hash(&token), &login, &github, s.wall() + SESSION_MS)
        .map_err(ApiError::internal)?;
    s.audit(&login, "member.signed-in", None, "");
    Ok(Json(json!({ "status": "done", "token": token, "login": login })))
}

/// Ends the session the request carries, and the event streams it holds open.
async fn sign_out(State(s): Shared, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|t| t.starts_with(SESSION_PREFIX));
    if let Some(token) = token
        && s.db
            .close_member_session(&admin::hash(token))
            .map_err(ApiError::internal)?
    {
        s.revoked.send_modify(|n| *n += 1);
    }
    Ok(Json(json!({ "ok": true })))
}
