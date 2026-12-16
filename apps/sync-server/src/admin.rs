//! The server's pages: `/`, which says what the server is (or sets it up), and `/admin`, where its admins keep the
//! allowlist of the accounts and organisations that may use it, and read its audit log.
//!
//! Setting up is txAdmin's way: a server without an owner prints a setup code in its logs; whoever enters it on `/`
//! and signs in with GitHub owns the server. Admins sign in with GitHub's device flow (a code to enter on github.com),
//! which needs only the public client id of AVA Code's OAuth App: nothing to configure. GitHub's token is used once,
//! to learn the login, and never stored.
//!
//! Sessions live in the database, keyed by the hash of a random token kept in an `HttpOnly` cookie; every form carries
//! the session's own CSRF token.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::{Form, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, LOCATION, SET_COOKIE, X_FRAME_OPTIONS};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::db::AdminSession;
use crate::{AppState, escape};

/// How long an admin stays signed in.
const SESSION_MS: u64 = 12 * 3600 * 1000;
pub(crate) const SESSION_COOKIE: &str = "ava_admin";
pub(crate) const DEVICE_COOKIE: &str = "ava_device";
/// How many audit entries the page shows.
pub(crate) const LOG_LINES: usize = 300;
/// GitHub sign-ins under way at once, at most: each asks GitHub for a code, and anyone can start one.
const DEVICES: usize = 20;

type Shared = State<Arc<AppState>>;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/admin", get(home))
        .route("/admin/setup", post(setup))
        .route("/admin/login", post(login))
        .route("/admin/device", get(device))
        .route("/admin/allowed", post(allow))
        .route("/admin/allowed/remove", post(disallow))
        .route("/admin/admins", post(add_admin))
        .route("/admin/admins/remove", post(remove_admin))
        .route("/admin/logout", post(logout))
}

/// What a GitHub sign-in is for.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Purpose {
    /// Claiming a server without an owner, the setup code given.
    Setup,
    SignIn,
    /// A member's AVA signing in to use the server (`/auth/device`), with `read:org` for the allowlist's organisations.
    Member,
}

/// Who a sign-in goes through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider {
    GitHub,
    /// The GitLab instance set on the server (`gitlab.rs`).
    GitLab,
}

impl Provider {
    /// `gitlab`, else GitHub.
    pub(crate) fn named(name: Option<&str>) -> Self {
        if name.is_some_and(|n| n.eq_ignore_ascii_case("gitlab")) {
            Self::GitLab
        } else {
            Self::GitHub
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::GitHub => "GitHub",
            Self::GitLab => "GitLab",
        }
    }

    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::GitHub => "github",
            Self::GitLab => "gitlab",
        }
    }
}

/// A GitHub (or GitLab) sign-in under way: the code shown to the person, and the provider's own for asking how it
/// went.
#[derive(Clone)]
pub struct Device {
    purpose: Purpose,
    pub(crate) provider: Provider,
    device_code: String,
    pub(crate) user_code: String,
    pub(crate) verification_uri: String,
    pub(crate) interval: Duration,
    pub(crate) next_poll: Instant,
    pub(crate) expires: Instant,
}

/// A random token, hex: 244 bits from two v4 UUIDs.
pub(crate) fn random_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// A setup code easy to read and type, `K7QM-3XWP-9DTR`: about 59 random bits (far too many to guess over HTTP, so
/// wrong tries are not limited: a limit would let anyone lock the owner out), without 0/O or 1/I.
pub(crate) fn setup_code() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = uuid::Uuid::new_v4().into_bytes();
    let chars: Vec<char> = bytes[..12]
        .iter()
        .map(|b| ALPHABET[usize::from(b % 32)] as char)
        .collect();
    chars
        .chunks(4)
        .map(|c| c.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join("-")
}

/// A typed code as it compares: letters and digits only, uppercase.
pub(crate) fn normalize(code: &str) -> String {
    code.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub(crate) fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(crate) fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all("cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.to_owned())
}

/// Whether the browser reached the server over HTTPS (Railway and most hosts say so in `x-forwarded-proto`).
fn https(headers: &HeaderMap) -> bool {
    headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|proto| proto.eq_ignore_ascii_case("https"))
}

/// The server's address as the browser reached it.
fn address(headers: &HeaderMap) -> String {
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("this-server");
    format!("{}://{host}", if https(headers) { "https" } else { "http" })
}

/// A cookie for the admin pages and the console's API: `HttpOnly`, `SameSite=Lax`, secure over HTTPS.
pub(crate) fn set_cookie(headers: &HeaderMap, name: &str, value: &str, max_age_secs: u64) -> HeaderValue {
    let text = format!(
        "{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}{}",
        if https(headers) { "; Secure" } else { "" }
    );
    HeaderValue::from_str(&text).unwrap_or_else(|_| HeaderValue::from_static(""))
}

/// The signed-in admin, while they are still one of the server's admins.
pub(crate) fn session(s: &AppState, headers: &HeaderMap) -> Option<AdminSession> {
    let token = cookie(headers, SESSION_COOKIE)?;
    let session = s.db.session(&hash(&token), s.wall()).ok()??;
    s.is_admin(&session.login).then_some(session)
}

/// A page, with headers that keep it out of frames and caches and run no script.
fn page(status: StatusCode, title: &str, body: &str) -> Response {
    page_refreshing(status, title, body, None)
}

/// A page that reloads itself after `refresh` seconds: how the sign-in page follows GitHub without a script.
fn page_refreshing(status: StatusCode, title: &str, body: &str, refresh: Option<u64>) -> Response {
    let refresh = refresh
        .map(|secs| format!("<meta http-equiv=\"refresh\" content=\"{secs}\">"))
        .unwrap_or_default();
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" \
         content=\"width=device-width,initial-scale=1\">{refresh}<title>{} · AVA sync</title><style>{STYLE}</style>\
         </head><body>{body}</body></html>",
        escape(title)
    );
    let mut response = (status, Html(html)).into_response();
    let headers = response.headers_mut();
    headers.insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        ),
    );
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

const STYLE: &str = "body{font:14px/1.5 -apple-system,system-ui,sans-serif;max-width:60rem;margin:3rem auto;\
padding:0 1.5rem;color:#1a1a1e}h1{font-size:1.3rem;margin:0 0 .25rem}h2{font-size:1rem;margin:2rem 0 .5rem}\
.narrow{max-width:30rem;margin:12vh auto}header{display:flex;align-items:center;gap:1rem}header form{margin-left:auto}\
.muted{color:#67676f}.error{color:#c4314b}table{width:100%;border-collapse:collapse}td,th{text-align:left;\
padding:.35rem .5rem;border-bottom:1px solid #e6e6ea;vertical-align:top}th{font-weight:500;color:#67676f}\
code{font:12px ui-monospace,monospace}.code{font:600 1.6rem ui-monospace,monospace;letter-spacing:.08em;\
margin:1rem 0;user-select:all}input{font:inherit;padding:.35rem .55rem;border:1px solid #d6d6db;border-radius:6px;\
min-width:16rem;background:transparent;color:inherit}button,.button{font:inherit;padding:.35rem .8rem;\
border-radius:6px;border:1px solid #d6d6db;background:transparent;color:inherit;cursor:pointer;text-decoration:none;\
display:inline-block}.primary{background:#1a1a1e;color:#fff;border-color:#1a1a1e}.stats{display:flex;gap:2rem;\
margin-top:1rem}.stats b{display:block;font-size:1.2rem}form.inline{display:inline;margin:0}ol{padding-left:1.2rem}\
@media(prefers-color-scheme:dark){body{background:#121214;color:#ededf0}.muted,th{color:#8d8d97}\
td,th{border-color:#2a2a2f}input,button,.button{border-color:#2f2f34}.primary{background:#ededf0;color:#121214}}";

fn narrow(status: StatusCode, title: &str, body: &str) -> Response {
    page(status, title, &format!("<main class=\"narrow\">{body}</main>"))
}

fn redirect(to: &str) -> Response {
    (StatusCode::SEE_OTHER, [(LOCATION, to.to_owned())]).into_response()
}

/// `2026-12-10 13:31` (UTC) from milliseconds since the epoch.
pub(crate) fn utc(ms: u64) -> String {
    let secs = ms / 1000;
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year}-{month:02}-{day:02} {:02}:{:02}", rest / 3600, rest % 3600 / 60)
}

/// An allowlist entry as typed: a GitHub login or `org:<name>`, a GitLab account `username@host` or
/// `group:<path>`, lowercase; `None` when it is none of them.
pub(crate) fn parse_entry(text: &str) -> Option<String> {
    let text = text.trim().trim_start_matches('@').to_lowercase();
    let gitlab_name = |n: &str| {
        !n.is_empty()
            && n.len() <= 255
            && n.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c))
            && !n.starts_with(['.', '-'])
    };
    if let Some(group) = text.strip_prefix("group:") {
        let group = group.trim_matches('/');
        return (!group.is_empty() && group.split('/').all(gitlab_name)).then(|| format!("group:{group}"));
    }
    if let Some((user, host)) = text.split_once('@') {
        let host_ok = (host.contains('.') || host.contains(':'))
            && host.chars().all(|c| c.is_ascii_alphanumeric() || ".-:".contains(c));
        return (gitlab_name(user) && host_ok).then_some(text.clone());
    }
    let name = text.strip_prefix("org:").unwrap_or(&text);
    let valid = !name.is_empty()
        && name.len() <= 39
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !name.starts_with('-');
    valid.then_some(text)
}

/// A login as typed, lowercase: GitHub's, or a GitLab account's `username@host`.
pub(crate) fn parse_login(text: &str) -> Option<String> {
    parse_entry(text).filter(|entry| !entry.starts_with("org:") && !entry.starts_with("group:"))
}

/// What the server is, for anyone who opens it; on a server without an owner, the setup.
pub async fn root(State(s): Shared, headers: HeaderMap) -> Response {
    let here = escape(&address(&headers));
    if s.access.open {
        return narrow(
            StatusCode::OK,
            "Sync server",
            &format!(
                "<h1>AVA Code sync server</h1><p class=\"muted\">Development mode: fixed tokens, open to every \
                 account, no admin.</p><p>Point AVA at <code>{here}</code> in Settings › Sharing.</p>"
            ),
        );
    }
    if s.setup_code().is_some() {
        return setup_page(&s, StatusCode::OK, None);
    }
    narrow(
        StatusCode::OK,
        "Sync server",
        &format!(
            "<h1>AVA Code sync server</h1><p class=\"muted\">The boards of projects shared in AVA Code.</p>\
             <p>To share projects through it, open AVA, then Settings › Sharing, and set the server to \
             <code>{here}</code>. Its admins choose who may use it: ask them to let your GitHub account in.</p>\
             <p><a class=\"button\" href=\"/admin\">Admin</a></p>"
        ),
    )
}

fn setup_page(s: &AppState, status: StatusCode, error: Option<&str>) -> Response {
    let gitlab = gitlab_button(s);
    let error = error
        .map(|e| format!("<p class=\"error\">{}</p>", escape(e)))
        .unwrap_or_default();
    narrow(
        status,
        "Set up",
        &format!(
            "<h1>Set up this sync server</h1><p class=\"muted\">It has no owner yet. Whoever enters its setup code \
             and signs in with GitHub owns it, and chooses who may use it.</p>\
             <ol><li>Find the setup code in the server's logs (on Railway: the service, then <b>Deploy Logs</b>). \
             It looks like <code>K7QM-3XWP-9DTR</code>.</li><li>Enter it here.</li><li>Sign in with GitHub.</li>\
             </ol>{error}<form method=\"post\" action=\"/admin/setup\"><input name=\"code\" autocomplete=\"off\" \
             placeholder=\"Setup code\" required autofocus> <button class=\"primary\">Continue</button>{gitlab}</form>"
        ),
    )
}

async fn home(State(s): Shared, headers: HeaderMap) -> Response {
    if s.access.open || s.access.console || s.setup_code().is_some() {
        return redirect("/");
    }
    if let Some(session) = session(&s, &headers) {
        return dashboard(&s, &session);
    }
    narrow(
        StatusCode::OK,
        "Admin",
        &format!(
            "<h1>AVA sync server</h1><p class=\"muted\">For this server's admins: who may use it, and what happened.\
             </p><form method=\"post\" action=\"/admin/login\"><button class=\"primary\">Sign in with GitHub</button>\
             {}</form>",
            gitlab_button(&s)
        ),
    )
}

/// A second button, "Sign in with GitLab", when the server has a GitLab application.
fn gitlab_button(s: &AppState) -> String {
    if s.access.gitlab_client_id.is_empty() {
        return String::new();
    }
    " <button name=\"provider\" value=\"gitlab\">Sign in with GitLab</button>".to_owned()
}

#[derive(Deserialize)]
struct SetupForm {
    code: String,
    #[serde(default)]
    provider: Option<String>,
}

/// Whether `code` is the setup code, while the server has one (`None` once it has an owner). Wrong codes are logged
/// once a minute at most, so tries cannot flood the log.
pub(crate) fn check_setup_code(s: &AppState, code: &str) -> Option<bool> {
    let (right, log) = {
        let mut setup = s.setup.lock().unwrap_or_else(|e| e.into_inner());
        let expected = setup.code.as_ref()?;
        let right = normalize(expected) == normalize(code);
        let log = !right && setup.logged.is_none_or(|at| at.elapsed() >= Duration::from_secs(60));
        if log {
            setup.logged = Some(Instant::now());
        }
        (right, log)
    };
    if log {
        s.audit("-", "setup.refused", None, "wrong setup code");
    }
    Some(right)
}

/// Checks the setup code, then starts the owner's GitHub sign-in.
async fn setup(State(s): Shared, headers: HeaderMap, Form(form): Form<SetupForm>) -> Response {
    match check_setup_code(&s, &form.code) {
        None => redirect("/admin"),
        Some(false) => setup_page(
            &s,
            StatusCode::FORBIDDEN,
            Some("This is not the setup code. Copy it from the server's latest logs."),
        ),
        Some(true) => start_device(&s, &headers, Purpose::Setup, Provider::named(form.provider.as_deref())).await,
    }
}

async fn login(State(s): Shared, headers: HeaderMap, body: axum::body::Bytes) -> Response {
    if s.access.open || s.setup_code().is_some() {
        return redirect("/");
    }
    // The form's `provider` field, when its GitLab button sent it.
    let gitlab = String::from_utf8_lossy(&body)
        .split('&')
        .any(|field| field == "provider=gitlab");
    let provider = if gitlab { Provider::GitLab } else { Provider::GitHub };
    start_device(&s, &headers, Purpose::SignIn, provider).await
}

/// How starting a GitHub sign-in went.
pub(crate) enum Start {
    /// The token for the device cookie.
    Started(String),
    /// No OAuth App configured.
    Unavailable,
    Busy,
    GitHubDown,
}

/// Asks GitHub (or the server's GitLab instance) for a device code, and keeps it under the hash of a new random token,
/// for the device cookie.
pub(crate) async fn begin_device_on(s: &AppState, purpose: Purpose, provider: Provider) -> Start {
    let configured = match provider {
        Provider::GitHub => !s.access.client_id.is_empty(),
        Provider::GitLab => !s.access.gitlab_client_id.is_empty(),
    };
    if !configured {
        return Start::Unavailable;
    }
    {
        let mut devices = s.devices.lock().unwrap_or_else(|e| e.into_inner());
        devices.retain(|_, d| d.expires > Instant::now());
        if devices.len() >= DEVICES {
            return Start::Busy;
        }
    }
    if provider == Provider::GitLab {
        let Some(started) = crate::gitlab::start(s).await else {
            return Start::GitHubDown;
        };
        let device = Device {
            purpose,
            provider,
            device_code: started.device_code,
            user_code: started.user_code,
            verification_uri: started.verification_uri,
            interval: started.interval,
            next_poll: Instant::now() + started.interval,
            expires: Instant::now() + started.expires_in,
        };
        return keep_device(s, device);
    }
    let answer = s
        .http
        .post(format!("{}/login/device/code", s.access.github_web))
        .header("accept", "application/json")
        .json(&json!({
            "client_id": s.access.client_id,
            "scope": if purpose == Purpose::Member { "read:org" } else { "" },
        }))
        .send()
        .await;
    let answer: Option<Value> = match answer {
        Ok(response) => response.json().await.ok(),
        Err(_) => None,
    };
    let field = |name: &str| answer.as_ref().and_then(|a| a[name].as_str()).map(str::to_owned);
    let (Some(device_code), Some(user_code), Some(verification_uri)) =
        (field("device_code"), field("user_code"), field("verification_uri"))
    else {
        return Start::GitHubDown;
    };
    let number = |name: &str| answer.as_ref().and_then(|a| a[name].as_u64());
    let interval = Duration::from_secs(number("interval").unwrap_or(5));
    let device = Device {
        purpose,
        provider,
        device_code,
        user_code,
        verification_uri,
        interval,
        next_poll: Instant::now() + interval,
        expires: Instant::now() + Duration::from_secs(number("expires_in").unwrap_or(900)),
    };
    keep_device(s, device)
}

/// Keeps a sign-in under the hash of a new random token: the device cookie's, or the member's handle.
fn keep_device(s: &AppState, device: Device) -> Start {
    let token = random_token();
    {
        let mut devices = s.devices.lock().unwrap_or_else(|e| e.into_inner());
        devices.retain(|_, d| d.expires > Instant::now());
        devices.insert(hash(&token), device);
    }
    Start::Started(token)
}

/// Asks GitHub (or GitLab) for a device code, and sends the browser to the page that shows it.
async fn start_device(s: &AppState, headers: &HeaderMap, purpose: Purpose, provider: Provider) -> Response {
    match begin_device_on(s, purpose, provider).await {
        Start::Started(token) => response_to_device(headers, &token),
        Start::Busy => busy(),
        Start::Unavailable if provider == Provider::GitLab => narrow(
            StatusCode::SERVICE_UNAVAILABLE,
            "Sign in",
            "<h1>GitLab sign-in is missing</h1><p>This server has no GitLab application. Set \
             <code>AVA_SYNC_GITLAB_CLIENT_ID</code> (and <code>AVA_SYNC_GITLAB_URL</code> for a self-hosted GitLab).</p>",
        ),
        Start::Unavailable => narrow(
            StatusCode::SERVICE_UNAVAILABLE,
            "Sign in",
            "<h1>GitHub sign-in is missing</h1><p>This build of the server has no GitHub OAuth App. Set \
             <code>AVA_SYNC_GITHUB_CLIENT_ID</code> to the client id of one with the device flow enabled.</p>",
        ),
        Start::GitHubDown => narrow(
            StatusCode::BAD_GATEWAY,
            "Sign in",
            &format!(
                "<h1>{} did not answer</h1><p>Try again in a moment. <a href=\"/admin\">Back</a></p>",
                provider.name()
            ),
        ),
    }
}

fn busy() -> Response {
    narrow(
        StatusCode::TOO_MANY_REQUESTS,
        "Sign in",
        "<h1>Too many sign-ins under way</h1><p>Try again in a few minutes. <a href=\"/admin\">Back</a></p>",
    )
}

/// Sends the browser to the page that shows its GitHub code.
fn response_to_device(headers: &HeaderMap, token: &str) -> Response {
    let mut response = redirect("/admin/device");
    response
        .headers_mut()
        .insert(SET_COOKIE, set_cookie(headers, DEVICE_COOKIE, token, 900));
    response
}

/// What GitHub says of a device code.
enum Poll {
    Waiting,
    SlowDown,
    Token(String),
    Failed(&'static str),
}

async fn poll(s: &AppState, device: &Device) -> Poll {
    if device.provider == Provider::GitLab {
        let Some(answer) = crate::gitlab::poll(s, &device.device_code).await else {
            return Poll::Waiting;
        };
        if let Some(grant) = crate::gitlab::grant_of(&answer, s.wall()) {
            return Poll::Token(grant.encode());
        }
        return match answer["error"].as_str() {
            Some("authorization_pending") => Poll::Waiting,
            Some("slow_down") => Poll::SlowDown,
            Some("access_denied") => Poll::Failed("You declined on GitLab."),
            Some("expired_token") => Poll::Failed("The code expired."),
            _ => Poll::Failed("GitLab refused this sign-in."),
        };
    }
    let answer = s
        .http
        .post(format!("{}/login/oauth/access_token", s.access.github_web))
        .header("accept", "application/json")
        .json(&json!({
            "client_id": s.access.client_id,
            "device_code": device.device_code,
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
        }))
        .send()
        .await;
    let Some(answer) = (match answer {
        Ok(response) => response.json::<Value>().await.ok(),
        Err(_) => None,
    }) else {
        // GitHub did not answer this time: ask again at the next refresh.
        return Poll::Waiting;
    };
    if let Some(token) = answer["access_token"].as_str() {
        return Poll::Token(token.to_owned());
    }
    match answer["error"].as_str() {
        Some("authorization_pending") => Poll::Waiting,
        Some("slow_down") => Poll::SlowDown,
        Some("access_denied") => Poll::Failed("You declined on GitHub."),
        Some("expired_token") => Poll::Failed("The code expired."),
        _ => Poll::Failed("GitHub refused this sign-in."),
    }
}

/// Where a GitHub sign-in stands.
pub(crate) enum Step {
    /// No sign-in under way for this browser.
    Missing,
    Waiting(Device),
    Failed(&'static str),
    /// GitHub approved: its token, used once.
    Token(Purpose, String),
}

/// Asks GitHub how the browser's sign-in went, when it is time to ask again.
pub(crate) async fn step_device(s: &AppState, headers: &HeaderMap) -> Step {
    let Some(key) = cookie(headers, DEVICE_COOKIE).map(|token| hash(&token)) else {
        return Step::Missing;
    };
    step_device_key(s, &key, false).await
}

/// Asks GitHub how the sign-in kept under `key` went: a member's (`/auth/poll`) or an admin's, never one for the other.
pub(crate) async fn step_device_key(s: &AppState, key: &str, member: bool) -> Step {
    let key = key.to_owned();
    let Some(mut device) = s.devices.lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned() else {
        return Step::Missing;
    };
    if (device.purpose == Purpose::Member) != member {
        return Step::Missing;
    }
    let forget = |s: &AppState| {
        s.devices.lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
    };
    if Instant::now() >= device.expires {
        forget(s);
        return Step::Failed("The code expired.");
    }
    if Instant::now() >= device.next_poll {
        match poll(s, &device).await {
            Poll::Waiting => {}
            Poll::SlowDown => device.interval += Duration::from_secs(5),
            Poll::Failed(message) => {
                forget(s);
                return Step::Failed(message);
            }
            Poll::Token(token) => {
                forget(s);
                return Step::Token(device.purpose, token);
            }
        }
        device.next_poll = Instant::now() + device.interval;
        s.devices
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, device.clone());
    }
    Step::Waiting(device)
}

/// The page that shows the code to enter on GitHub, and reloads itself until GitHub says how it went.
async fn device(State(s): Shared, headers: HeaderMap) -> Response {
    let device = match step_device(&s, &headers).await {
        Step::Missing => return redirect("/admin"),
        Step::Failed(message) => {
            return narrow(
                StatusCode::OK,
                "Sign in",
                &format!(
                    "<h1>Not signed in</h1><p>{}</p><p><a class=\"button\" href=\"/admin\">Try again</a></p>",
                    escape(message)
                ),
            );
        }
        Step::Token(purpose, token) => return signed_in(&s, &headers, purpose, &token).await,
        Step::Waiting(device) => device,
    };
    let wait = device
        .next_poll
        .saturating_duration_since(Instant::now())
        .as_secs()
        .max(1);
    let body = format!(
        "<main class=\"narrow\"><h1>Sign in with {site}</h1><p>Open {site} and enter this code:</p>\
         <div class=\"code\">{code}</div><p><a class=\"button primary\" href=\"{uri}\" target=\"_blank\" \
         rel=\"noopener\">Open {site}</a></p><p class=\"muted\">This page carries on by itself once you approve. Only \
         enter a code you asked for yourself, on this page: someone who sends you one is asking for your account.</p>\
         </main>",
        site = device.provider.name(),
        code = escape(&device.user_code),
        uri = escape(&device.verification_uri),
    );
    page_refreshing(StatusCode::OK, "Sign in", &body, Some(wait))
}

/// How a sign-in GitHub approved ended.
pub(crate) enum SignedIn {
    /// An admin's new session: their login and the cookie's token.
    Session(String, String),
    /// GitHub did not say who the account is.
    Unknown,
    NotAdmin(String),
    Failed,
}

/// GitHub confirmed the account: claims the server (setup) or checks it is an admin's, then opens a session.
pub(crate) async fn finish_sign_in(s: &AppState, purpose: Purpose, token: &str) -> SignedIn {
    let Some(login) = s.who(token).await else {
        return SignedIn::Unknown;
    };
    if purpose == Purpose::Setup {
        match s.db.claim_server(&login, s.wall()) {
            Ok(true) => {
                s.setup.lock().unwrap_or_else(|e| e.into_inner()).code = None;
                s.audit(&login, "server.claimed", None, "owner");
            }
            Ok(false) => {}
            Err(e) => eprintln!("ava-sync: {e}"),
        }
    }
    if !s.is_admin(&login) {
        s.audit(&login, "admin.refused", None, "not an admin");
        return SignedIn::NotAdmin(login);
    }
    let session = random_token();
    let csrf = random_token();
    if let Err(e) = s.db.open_session(&hash(&session), &login, &csrf, s.wall() + SESSION_MS) {
        eprintln!("ava-sync: {e}");
        return SignedIn::Failed;
    }
    s.audit(&login, "admin.signed-in", None, "");
    SignedIn::Session(login, session)
}

/// The cookies of a new session: the session's, and the sign-in's cleared.
pub(crate) fn session_cookies(headers: &HeaderMap, out: &mut HeaderMap, session: &str) {
    out.append(
        SET_COOKIE,
        set_cookie(headers, SESSION_COOKIE, session, SESSION_MS / 1000),
    );
    out.append(SET_COOKIE, set_cookie(headers, DEVICE_COOKIE, "", 0));
}

async fn signed_in(s: &AppState, headers: &HeaderMap, purpose: Purpose, token: &str) -> Response {
    match finish_sign_in(s, purpose, token).await {
        SignedIn::Session(_, session) => {
            let mut response = redirect("/admin");
            session_cookies(headers, response.headers_mut(), &session);
            response
        }
        SignedIn::Unknown => narrow(
            StatusCode::BAD_GATEWAY,
            "Sign in",
            "<h1>Not signed in</h1><p>GitHub did not say who you are. <a href=\"/admin\">Try again</a></p>",
        ),
        SignedIn::NotAdmin(login) => narrow(
            StatusCode::FORBIDDEN,
            "Admin",
            &format!(
                "<h1>Not an admin</h1><p>{} is not one of this server's admins.</p>",
                escape(&login)
            ),
        ),
        SignedIn::Failed => narrow(StatusCode::INTERNAL_SERVER_ERROR, "Admin", "<h1>Sign-in failed</h1>"),
    }
}

fn dashboard(s: &AppState, session: &AdminSession) -> Response {
    let csrf = escape(&session.csrf);
    let hidden = format!("<input type=\"hidden\" name=\"csrf\" value=\"{csrf}\">");
    let (projects, people, tasks) = s.db.counts().unwrap_or_default();
    let admins = s.db.admins().unwrap_or_default();
    let owner = admins.iter().any(|a| a.owner && a.login == session.login);
    let mut admin_rows = String::new();
    for admin in &admins {
        let action = if owner && !admin.owner {
            format!(
                "<form class=\"inline\" method=\"post\" action=\"/admin/admins/remove\">{hidden}<input \
                 type=\"hidden\" name=\"login\" value=\"{}\"><button>Remove</button></form>",
                escape(&admin.login)
            )
        } else {
            String::new()
        };
        let role = if admin.owner {
            format!("Owner, since {} UTC", utc(admin.at))
        } else {
            format!("Admin, added by {} · {} UTC", escape(&admin.added_by), utc(admin.at))
        };
        admin_rows.push_str(&format!(
            "<tr><td><code>{}</code></td><td class=\"muted\">{role}</td><td>{action}</td></tr>",
            escape(&admin.login),
        ));
    }
    let add_admin = if owner {
        format!(
            "<form method=\"post\" action=\"/admin/admins\">{hidden}<input name=\"login\" placeholder=\"GitHub \
             login\" required> <button>Make admin</button></form>"
        )
    } else {
        String::new()
    };
    let mut rows = String::new();
    for entry in s.db.allowed().unwrap_or_default() {
        rows.push_str(&format!(
            "<tr><td><code>{entry}</code></td><td class=\"muted\">Added by {by} · {at} UTC</td><td>\
             <form class=\"inline\" method=\"post\" action=\"/admin/allowed/remove\">{hidden}\
             <input type=\"hidden\" name=\"entry\" value=\"{entry}\"><button>Remove</button></form></td></tr>",
            entry = escape(&entry.entry),
            by = escape(&entry.added_by),
            at = utc(entry.at),
        ));
    }
    if rows.is_empty() {
        rows.push_str("<tr><td colspan=\"3\" class=\"muted\">Nobody yet: only admins use the server.</td></tr>");
    }
    let mut log = String::new();
    for e in s.db.audit_log(LOG_LINES).unwrap_or_default() {
        let project = match (&e.project_name, &e.project) {
            (Some(name), _) => escape(name),
            (None, Some(id)) => format!("<code>{}</code>", escape(id)),
            (None, None) => String::new(),
        };
        log.push_str(&format!(
            "<tr><td class=\"muted\">{}</td><td><code>{}</code></td><td>{}</td><td>{project}</td><td>{}</td></tr>",
            utc(e.at),
            escape(&e.actor),
            escape(&e.action),
            escape(&e.detail),
        ));
    }
    if log.is_empty() {
        log.push_str("<tr><td colspan=\"5\" class=\"muted\">Nothing yet.</td></tr>");
    }
    let body = format!(
        "<header><h1>AVA sync server</h1><span class=\"muted\">Signed in as {login}</span>\
         <form method=\"post\" action=\"/admin/logout\">{hidden}<button>Sign out</button></form></header>\
         <div class=\"stats\"><div><b>{projects}</b><span class=\"muted\">shared projects</span></div>\
         <div><b>{people}</b><span class=\"muted\">people in them</span></div>\
         <div><b>{tasks}</b><span class=\"muted\">tasks</span></div></div>\
         <h2>Who may use this server</h2><p class=\"muted\">A GitHub login, or <code>org:name</code> for everyone in \
         an organisation. Anyone else gets “This sync server is private”.</p>\
         <form method=\"post\" action=\"/admin/allowed\">{hidden}<input name=\"entry\" placeholder=\"login, org:name, user@gitlab.host or group:path\" \
         required> <button class=\"primary\">Allow</button></form>\
         <table><tbody>{rows}</tbody></table>\
         <h2>Admins</h2><p class=\"muted\">They use the server and keep this page. The owner chooses them.</p>\
         {add_admin}<table><tbody>{admin_rows}</tbody></table>\
         <h2>Activity</h2><p class=\"muted\">Access and administration, the last {LOG_LINES} entries; kept {days} days. \
         Times are UTC.</p>\
         <table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Project</th><th>Detail</th></tr></thead>\
         <tbody>{log}</tbody></table>",
        login = escape(&session.login),
        days = crate::db::AUDIT_DAYS,
    );
    page(StatusCode::OK, "Admin", &body)
}

/// The signed-in admin, when the form's CSRF token is their session's.
fn checked(s: &AppState, headers: &HeaderMap, csrf: &str) -> Result<AdminSession, Response> {
    match session(s, headers) {
        Some(session) if session.csrf == csrf => Ok(session),
        Some(_) => Err(narrow(
            StatusCode::FORBIDDEN,
            "Admin",
            "<h1>Refused</h1><p>This form is stale. <a href=\"/admin\">Reload the page</a>.</p>",
        )),
        None => Err(redirect("/admin")),
    }
}

/// The signed-in owner, when the form's CSRF token is their session's.
fn checked_owner(s: &AppState, headers: &HeaderMap, csrf: &str) -> Result<AdminSession, Response> {
    let session = checked(s, headers, csrf)?;
    if s.db.owner().ok().flatten().as_deref() != Some(session.login.as_str()) {
        return Err(narrow(
            StatusCode::FORBIDDEN,
            "Admin",
            "<h1>Refused</h1><p>Only the server's owner chooses its admins. <a href=\"/admin\">Back</a></p>",
        ));
    }
    Ok(session)
}

fn not_added(what: &str) -> Response {
    narrow(
        StatusCode::BAD_REQUEST,
        "Admin",
        &format!("<h1>Not added</h1><p>Type {what}. <a href=\"/admin\">Back</a></p>"),
    )
}

#[derive(Deserialize)]
struct EntryForm {
    csrf: String,
    entry: String,
}

async fn allow(State(s): Shared, headers: HeaderMap, Form(form): Form<EntryForm>) -> Response {
    let session = match checked(&s, &headers, &form.csrf) {
        Ok(session) => session,
        Err(response) => return response,
    };
    let Some(entry) = parse_entry(&form.entry) else {
        return not_added("a GitHub login, or <code>org:</code> and an organisation's name");
    };
    match s.db.allow(&entry, &session.login, s.wall()) {
        Ok(true) => s.audit(&session.login, "allowlist.added", None, &entry),
        Ok(false) => {}
        Err(e) => eprintln!("ava-sync: {e}"),
    }
    redirect("/admin")
}

async fn disallow(State(s): Shared, headers: HeaderMap, Form(form): Form<EntryForm>) -> Response {
    let session = match checked(&s, &headers, &form.csrf) {
        Ok(session) => session,
        Err(response) => return response,
    };
    let entry = form.entry.trim().to_lowercase();
    if let Err(e) = s.disallow(&entry, &session.login) {
        eprintln!("ava-sync: {e}");
    }
    redirect("/admin")
}

#[derive(Deserialize)]
struct LoginForm {
    csrf: String,
    login: String,
}

async fn add_admin(State(s): Shared, headers: HeaderMap, Form(form): Form<LoginForm>) -> Response {
    let session = match checked_owner(&s, &headers, &form.csrf) {
        Ok(session) => session,
        Err(response) => return response,
    };
    let Some(login) = parse_login(&form.login) else {
        return not_added("a GitHub login");
    };
    match s.db.add_admin(&login, &session.login, s.wall()) {
        Ok(true) => s.audit(&session.login, "admin.added", None, &login),
        Ok(false) => {}
        Err(e) => eprintln!("ava-sync: {e}"),
    }
    redirect("/admin")
}

async fn remove_admin(State(s): Shared, headers: HeaderMap, Form(form): Form<LoginForm>) -> Response {
    let session = match checked_owner(&s, &headers, &form.csrf) {
        Ok(session) => session,
        Err(response) => return response,
    };
    if let Err(e) = s.remove_admin(&form.login.trim().to_lowercase(), &session.login) {
        eprintln!("ava-sync: {e}");
    }
    redirect("/admin")
}

#[derive(Deserialize)]
struct CsrfForm {
    csrf: String,
}

async fn logout(State(s): Shared, headers: HeaderMap, Form(form): Form<CsrfForm>) -> Response {
    if let Ok(session) = checked(&s, &headers, &form.csrf) {
        if let Some(token) = cookie(&headers, SESSION_COOKIE) {
            let _ = s.db.close_session(&hash(&token));
        }
        s.audit(&session.login, "admin.signed-out", None, "");
    }
    let mut response = redirect("/admin");
    response
        .headers_mut()
        .insert(SET_COOKIE, set_cookie(&headers, SESSION_COOKIE, "", 0));
    response
}

/// Opens a session as if GitHub had signed `login` in: for tests. Answers the cookie's token and the CSRF token.
#[cfg(test)]
pub(crate) fn test_session(s: &AppState, login: &str) -> (String, String) {
    let (token, csrf) = (random_token(), random_token());
    s.db.open_session(&hash(&token), login, &csrf, s.wall() + SESSION_MS)
        .unwrap();
    (token, csrf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_dates() {
        assert_eq!(utc(0), "1970-01-01 00:00");
        assert_eq!(utc(1_796_909_400_000), "2026-12-10 13:30");
        assert_eq!(utc(951_782_400_000), "2000-02-29 00:00");
    }

    #[test]
    fn allowlist_entries() {
        assert_eq!(parse_entry(" @TheoBIET ").as_deref(), Some("theobiet"));
        assert_eq!(parse_entry("org:Halden").as_deref(), Some("org:halden"));
        assert_eq!(parse_entry("org:"), None);
        assert_eq!(parse_entry("a b"), None);
        assert_eq!(parse_entry("-x"), None);
        assert_eq!(parse_entry(&"x".repeat(40)), None);
        assert_eq!(parse_login("org:halden"), None);
        assert_eq!(
            parse_entry(" Dana.M@GitLab.Halden.dev ").as_deref(),
            Some("dana.m@gitlab.halden.dev")
        );
        assert_eq!(parse_entry("dana@localhost"), None);
        assert_eq!(
            parse_entry("group:Halden/Platform/").as_deref(),
            Some("group:halden/platform")
        );
        assert_eq!(parse_entry("group:"), None);
        assert_eq!(parse_entry("group:a//b"), None);
        assert_eq!(parse_login("group:halden"), None);
        assert_eq!(parse_login("dana@gitlab.com").as_deref(), Some("dana@gitlab.com"));
    }

    #[test]
    fn setup_codes_read_well() {
        let code = setup_code();
        assert_eq!(code.len(), 14);
        assert!(
            code.chars()
                .all(|c| c == '-' || "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".contains(c))
        );
        assert_eq!(normalize(" k7qm 3xwp-9dtr "), "K7QM3XWP9DTR");
    }
}
