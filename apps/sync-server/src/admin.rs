//! The admin page, `/admin`: the server's admins (`AVA_SYNC_ADMINS`) sign in with GitHub, keep the allowlist of the
//! accounts and organisations that may use the server, and read its audit log.
//!
//! Sessions live in the database, keyed by the hash of a random token kept in an `HttpOnly` cookie; every form carries
//! the session's own CSRF token. GitHub's OAuth token is used once, to learn the login, and never stored.

use std::sync::Arc;

use axum::Router;
use axum::extract::{Form, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_SECURITY_POLICY, LOCATION, SET_COOKIE, X_FRAME_OPTIONS};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::db::AdminSession;
use crate::{AppState, escape};

/// How long an admin stays signed in.
const SESSION_MS: u64 = 12 * 3600 * 1000;
const SESSION_COOKIE: &str = "ava_admin";
const STATE_COOKIE: &str = "ava_admin_state";
/// How many audit entries the page shows.
const LOG_LINES: usize = 300;

type Shared = State<Arc<AppState>>;

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/admin", get(home))
        .route("/admin/login", get(login))
        .route("/admin/callback", get(callback))
        .route("/admin/allowed", post(allow))
        .route("/admin/allowed/remove", post(disallow))
        .route("/admin/logout", post(logout))
}

/// A random token, hex: 244 bits from two v4 UUIDs.
fn random_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all("cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.to_owned())
}

/// A cookie for the admin pages only; `Secure` when the server is reached over HTTPS.
fn set_cookie(s: &AppState, name: &str, value: &str, max_age_secs: u64) -> HeaderValue {
    let secure = s
        .access
        .oauth
        .as_ref()
        .is_some_and(|o| o.public_url.starts_with("https://"));
    let text = format!(
        "{name}={value}; Path=/admin; HttpOnly; SameSite=Lax; Max-Age={max_age_secs}{}",
        if secure { "; Secure" } else { "" }
    );
    HeaderValue::from_str(&text).unwrap_or_else(|_| HeaderValue::from_static(""))
}

/// The signed-in admin, while their login is still among the server's admins.
fn session(s: &AppState, headers: &HeaderMap) -> Option<AdminSession> {
    let token = cookie(headers, SESSION_COOKIE)?;
    let session = s.db.session(&hash(&token), s.wall()).ok()??;
    s.is_admin(&session.login).then_some(session)
}

/// An admin page, with headers that keep it out of frames and caches and run no script.
fn page(status: StatusCode, title: &str, body: &str) -> Response {
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" \
         content=\"width=device-width,initial-scale=1\"><title>{} · AVA sync</title><style>{STYLE}</style></head>\
         <body>{body}</body></html>",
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
padding:0 1.5rem;color:#1a1a1e}h1{font-size:1.3rem;margin:0}h2{font-size:1rem;margin:2rem 0 .5rem}\
header{display:flex;align-items:center;gap:1rem}header form{margin-left:auto}.muted{color:#67676f}\
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:.35rem .5rem;border-bottom:1px solid #e6e6ea;\
vertical-align:top}th{font-weight:500;color:#67676f}code{font:12px ui-monospace,monospace}\
input{font:inherit;padding:.3rem .5rem;border:1px solid #d6d6db;border-radius:6px;min-width:16rem;\
background:transparent;color:inherit}button,.button{font:inherit;padding:.3rem .75rem;border-radius:6px;\
border:1px solid #d6d6db;background:transparent;color:inherit;cursor:pointer;text-decoration:none;display:inline-block}\
.primary{background:#1a1a1e;color:#fff;border-color:#1a1a1e}.stats{display:flex;gap:2rem;margin-top:1rem}\
.stats b{display:block;font-size:1.2rem}form.inline{display:inline;margin:0}\
@media(prefers-color-scheme:dark){body{background:#121214;color:#ededf0}.muted,th{color:#8d8d97}\
td,th{border-color:#2a2a2f}input,button,.button{border-color:#2f2f34}.primary{background:#ededf0;color:#121214}}";

fn redirect(to: &str) -> Response {
    (StatusCode::SEE_OTHER, [(LOCATION, to.to_owned())]).into_response()
}

/// `2026-12-10 13:31` (UTC) from milliseconds since the epoch.
fn utc(ms: u64) -> String {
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

/// An allowlist entry as typed: a GitHub login or `org:<name>`, lowercase; `None` when it is neither.
pub(crate) fn parse_entry(text: &str) -> Option<String> {
    let text = text.trim().trim_start_matches('@').to_lowercase();
    let name = text.strip_prefix("org:").unwrap_or(&text);
    let valid = !name.is_empty()
        && name.len() <= 39
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !name.starts_with('-');
    valid.then_some(text)
}

async fn home(State(s): Shared, headers: HeaderMap) -> Response {
    if !s.closed() {
        return page(
            StatusCode::OK,
            "Admin",
            "<h1>No admin on this server</h1><p>It is open to every GitHub account. To keep it to your team, set \
             <code>AVA_SYNC_ADMINS</code> to your GitHub login, and <code>GITHUB_CLIENT_ID</code>, \
             <code>GITHUB_CLIENT_SECRET</code> and <code>AVA_SYNC_PUBLIC_URL</code> for signing in here.</p>",
        );
    }
    match session(&s, &headers) {
        Some(session) => dashboard(&s, &session),
        None if s.access.oauth.is_none() => page(
            StatusCode::OK,
            "Admin",
            "<h1>Sign-in is not set up</h1><p>Create a GitHub OAuth App whose callback is \
             <code>&lt;this server&gt;/admin/callback</code>, then set <code>GITHUB_CLIENT_ID</code>, \
             <code>GITHUB_CLIENT_SECRET</code> and <code>AVA_SYNC_PUBLIC_URL</code>.</p>",
        ),
        None => page(
            StatusCode::OK,
            "Admin",
            "<h1>AVA sync server</h1><p class=\"muted\">For this server's admins: who may use it, and what \
             happened.</p><p><a class=\"button primary\" href=\"/admin/login\">Sign in with GitHub</a></p>",
        ),
    }
}

fn dashboard(s: &AppState, session: &AdminSession) -> Response {
    let csrf = escape(&session.csrf);
    let hidden = format!("<input type=\"hidden\" name=\"csrf\" value=\"{csrf}\">");
    let (projects, people, tasks) = s.db.counts().unwrap_or_default();
    let mut rows = String::new();
    for admin in &s.access.admins {
        rows.push_str(&format!(
            "<tr><td><code>{}</code></td><td class=\"muted\">Admin (AVA_SYNC_ADMINS)</td><td></td></tr>",
            escape(admin)
        ));
    }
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
         <form method=\"post\" action=\"/admin/allowed\">{hidden}<input name=\"entry\" placeholder=\"login or org:name\" \
         required> <button class=\"primary\">Allow</button></form>\
         <table><tbody>{rows}</tbody></table>\
         <h2>Activity</h2><p class=\"muted\">Access and administration, the last {LOG_LINES} entries; kept {days} days. \
         Times are UTC.</p>\
         <table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Project</th><th>Detail</th></tr></thead>\
         <tbody>{log}</tbody></table>",
        login = escape(&session.login),
        days = crate::db::AUDIT_DAYS,
    );
    page(StatusCode::OK, "Admin", &body)
}

/// Sends the admin to GitHub to sign in.
async fn login(State(s): Shared) -> Response {
    let Some(oauth) = &s.access.oauth else {
        return redirect("/admin");
    };
    let state = random_token();
    let callback = format!("{}/admin/callback", oauth.public_url.trim_end_matches('/'));
    let mut url = reqwest::Url::parse("https://github.com/login/oauth/authorize").expect("a fixed URL");
    url.query_pairs_mut()
        .append_pair("client_id", &oauth.client_id)
        .append_pair("redirect_uri", &callback)
        .append_pair("state", &state)
        .append_pair("allow_signup", "false");
    let mut response = redirect(url.as_str());
    response
        .headers_mut()
        .insert(SET_COOKIE, set_cookie(&s, STATE_COOKIE, &state, 600));
    response
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
}

/// GitHub sends the admin back here: the login is checked against `AVA_SYNC_ADMINS`, then a session opens.
async fn callback(State(s): Shared, headers: HeaderMap, Query(q): Query<Callback>) -> Response {
    let Some(oauth) = &s.access.oauth else {
        return redirect("/admin");
    };
    let expected = cookie(&headers, STATE_COOKIE);
    let (Some(code), Some(state)) = (q.code, q.state) else {
        return page(
            StatusCode::BAD_REQUEST,
            "Admin",
            "<h1>Sign-in failed</h1><p>GitHub sent nothing back.</p>",
        );
    };
    if expected.as_deref() != Some(state.as_str()) {
        return page(
            StatusCode::BAD_REQUEST,
            "Admin",
            "<h1>Sign-in failed</h1><p>This sign-in did not start here, or took too long. \
             <a href=\"/admin\">Try again</a>.</p>",
        );
    }
    let callback = format!("{}/admin/callback", oauth.public_url.trim_end_matches('/'));
    let Some(login) = oauth_login(&s.http, oauth, &code, &callback).await else {
        return page(
            StatusCode::BAD_GATEWAY,
            "Admin",
            "<h1>Sign-in failed</h1><p>GitHub did not confirm who you are. <a href=\"/admin\">Try again</a>.</p>",
        );
    };
    if !s.is_admin(&login) {
        s.audit(&login, "admin.refused", None, "not in AVA_SYNC_ADMINS");
        return page(
            StatusCode::FORBIDDEN,
            "Admin",
            &format!(
                "<h1>Not an admin</h1><p>{} is not one of this server's admins.</p>",
                escape(&login)
            ),
        );
    }
    let token = random_token();
    let csrf = random_token();
    if let Err(e) = s.db.open_session(&hash(&token), &login, &csrf, s.wall() + SESSION_MS) {
        eprintln!("ava-sync: {e}");
        return page(StatusCode::INTERNAL_SERVER_ERROR, "Admin", "<h1>Sign-in failed</h1>");
    }
    s.audit(&login, "admin.signed-in", None, "");
    let mut response = redirect("/admin");
    let headers = response.headers_mut();
    headers.append(SET_COOKIE, set_cookie(&s, SESSION_COOKIE, &token, SESSION_MS / 1000));
    headers.append(SET_COOKIE, set_cookie(&s, STATE_COOKIE, "", 0));
    response
}

/// Trades the OAuth code for a token, and the token for the login; the token is then dropped.
async fn oauth_login(client: &reqwest::Client, oauth: &crate::OAuth, code: &str, callback: &str) -> Option<String> {
    let answer: Value = client
        .post("https://github.com/login/oauth/access_token")
        .header("accept", "application/json")
        .json(&serde_json::json!({
            "client_id": oauth.client_id,
            "client_secret": oauth.client_secret,
            "code": code,
            "redirect_uri": callback,
        }))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let token = answer["access_token"].as_str()?;
    crate::github_login(client, token)
        .await
        .map(|login| login.to_lowercase())
}

#[derive(Deserialize)]
struct EntryForm {
    csrf: String,
    entry: String,
}

/// The signed-in admin, when the form's CSRF token is their session's.
fn checked(s: &AppState, headers: &HeaderMap, csrf: &str) -> Result<AdminSession, Response> {
    match session(s, headers) {
        Some(session) if session.csrf == csrf => Ok(session),
        Some(_) => Err(page(
            StatusCode::FORBIDDEN,
            "Admin",
            "<h1>Refused</h1><p>This form is stale. <a href=\"/admin\">Reload the page</a>.</p>",
        )),
        None => Err(redirect("/admin")),
    }
}

async fn allow(State(s): Shared, headers: HeaderMap, Form(form): Form<EntryForm>) -> Response {
    let session = match checked(&s, &headers, &form.csrf) {
        Ok(session) => session,
        Err(response) => return response,
    };
    let Some(entry) = parse_entry(&form.entry) else {
        return page(
            StatusCode::BAD_REQUEST,
            "Admin",
            "<h1>Not added</h1><p>Type a GitHub login, or <code>org:</code> and an organisation's name. \
             <a href=\"/admin\">Back</a>.</p>",
        );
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
    match s.db.disallow(&entry) {
        Ok(true) => s.audit(&session.login, "allowlist.removed", None, &entry),
        Ok(false) => {}
        Err(e) => eprintln!("ava-sync: {e}"),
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
        .insert(SET_COOKIE, set_cookie(&s, SESSION_COOKIE, "", 0));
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
    }
}
