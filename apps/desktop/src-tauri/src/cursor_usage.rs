//! Cursor's usage limits as its dashboard (cursor.com/dashboard) shows them, for the usage rings: the "Cursor Models"
//! and "Other Models" pools, on-demand spend and the plan's total, with the plan's name and when the period resets.
//! Read the way Orca (MIT) reads them, including its fallbacks: the current period for unified and weekly plans, the
//! per-model request quota for older plans.
//!
//! The dashboard takes the session cookie Cursor builds from its access token. The token is read at each refresh, read
//! only, from where Cursor keeps it on this Mac (the keychain for `cursor-agent`, its older `~/.cursor/auth.json`, then
//! the Cursor app's state database). It is sent to cursor.com and nowhere else, and never stored, logged or returned:
//! only the figures are cached.

use std::path::Path;
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use base64::Engine;
use chrono::{DateTime, Months};
use reqwest::{Client, StatusCode};
use serde_json::Value;
use tauri::async_runtime::Mutex;

use crate::agents::{home, run};
use crate::projects::now;
use crate::quota::{Quota, QuotaWindow};

const ORIGIN: &str = "https://cursor.com";
const MONTH_MINUTES: u64 = 30 * 24 * 60;
/// Shorter than any monthly billing cycle (28 to 31 days): a weekly seat, say.
const SUB_MONTHLY_MINUTES: u64 = 27 * 24 * 60;

const CURSOR_MODELS: &str = "Cursor Models";
const OTHER_MODELS: &str = "Other Models";
const ON_DEMAND: &str = "On-demand";
const PLAN: &str = "Plan";

const SIGNED_OUT: &str = "Not signed in to Cursor: sign in in the Cursor app, or run `cursor-agent login`.";
const EXPIRED: &str = "Cursor's sign-in has expired: run `cursor-agent login` again.";

/// What the panel shows for Cursor.
#[derive(Clone, Default)]
pub struct CursorUsage {
    pub quota: Option<Quota>,
    /// The plan's name as the dashboard says it ("Free", "Pro"…).
    pub plan: Option<String>,
    pub email: Option<String>,
    /// Why there are no figures, when there are none.
    pub note: Option<String>,
    /// Whether a Cursor sign-in was found on this Mac.
    pub signed_in: bool,
}

impl CursorUsage {
    fn note(note: impl Into<String>, signed_in: bool) -> Self {
        Self {
            note: Some(note.into()),
            signed_in,
            ..Self::default()
        }
    }
}

/// Cursor's usage, fetched at most once a minute (every five after a rate limit) however many windows ask.
pub async fn cursor_usage() -> CursorUsage {
    type Cached = (Instant, Duration, CursorUsage);
    static CACHE: OnceLock<Mutex<Option<Cached>>> = OnceLock::new();
    // Held across the request, so callers arriving meanwhile wait for its answer instead of asking again.
    let mut cached = CACHE.get_or_init(|| Mutex::new(None)).lock().await;
    if let Some((at, ttl, usage)) = &*cached
        && at.elapsed() < *ttl
    {
        return usage.clone();
    }
    let (usage, ttl) = fetch().await;
    *cached = Some((Instant::now(), ttl, usage.clone()));
    usage
}

async fn fetch() -> (CursorUsage, Duration) {
    let minute = Duration::from_secs(55);
    let Ok(login) = tauri::async_runtime::spawn_blocking(read_session).await else {
        return (CursorUsage::note(SIGNED_OUT, false), minute);
    };
    let session = match login {
        Login::Found(session) => session,
        Login::Missing => return (CursorUsage::note(SIGNED_OUT, false), minute),
        Login::Unreadable(note) => return (CursorUsage::note(note, false), minute),
    };
    let mut usage = CursorUsage {
        email: session.email.clone(),
        plan: session.plan.as_deref().and_then(plan_label),
        signed_in: true,
        ..CursorUsage::default()
    };
    // Cursor refreshes the token itself the next time it runs; AVA only reads it.
    if session.expired() {
        usage.note = Some(EXPIRED.into());
        return (usage, minute);
    }
    match usage_from_dashboard(&session).await {
        Ok(found) => {
            usage.plan = found.plan.as_deref().and_then(plan_label).or(usage.plan);
            usage.note = found.note;
            usage.quota = (!found.windows.is_empty()).then(|| Quota {
                windows: found.windows,
                updated_at: now(),
            });
            (usage, minute)
        }
        Err(failure) => {
            let ttl = if failure == Failure::RateLimited {
                5 * minute
            } else {
                minute
            };
            usage.note = Some(failure.note());
            (usage, ttl)
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The sign-in

/// A Cursor access token and what it says. No `Debug`: it must never end up in a log.
struct Session {
    token: String,
    /// The WorkOS subject (`auth0|user_…`), the first half of the dashboard's cookie.
    subject: String,
    /// Milliseconds since the Unix epoch.
    expires_at: Option<u64>,
    email: Option<String>,
    plan: Option<String>,
}

impl Session {
    fn parse(token: &str, email: Option<String>, plan: Option<String>) -> Option<Self> {
        let token = token.trim();
        let payload = token.split('.').nth(1)?.trim_end_matches('=');
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload).ok()?;
        let claims: Value = serde_json::from_slice(&payload).ok()?;
        let subject = claims.get("sub")?.as_str()?.trim();
        if subject.is_empty() {
            return None;
        }
        Some(Self {
            token: token.to_owned(),
            subject: subject.to_owned(),
            expires_at: claims
                .get("exp")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())
                .map(|n| (n * 1000.0) as u64),
            email,
            plan,
        })
    }

    fn expired(&self) -> bool {
        self.expires_at.is_some_and(|at| at <= now())
    }

    /// The cookie cursor.com's dashboard sends: `<subject>::<token>`, URL-escaped.
    fn cookie(&self) -> String {
        format!("WorkosCursorSessionToken={}%3A%3A{}", encode(&self.subject), self.token)
    }
}

/// `encodeURIComponent`.
fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

enum Login {
    Found(Session),
    Missing,
    Unreadable(&'static str),
}

/// The live sign-in, `cursor-agent`'s first, then the Cursor app's; an expired one only when there is no live one.
fn read_session() -> Login {
    let cli = home().join(".cursor");
    let cli_email = || cli_email(&cli.join("cli-config.json"));
    let mut expired = None;
    let mut unreadable = None;
    let mut keep = |session: Option<Session>| match session {
        Some(s) if s.expired() => {
            expired.get_or_insert(s);
            None
        }
        session => session,
    };

    match keychain_token() {
        Ok(Some(token)) => {
            if let Some(session) = keep(Session::parse(&token, cli_email(), None)) {
                return Login::Found(session);
            }
        }
        Ok(None) => {}
        Err(note) => unreadable = Some(note),
    }
    // `cursor-agent` before 2026.06 kept the token in this file; newer ones leave `storedIn` there instead.
    let file_token = crate::agents::read_json(&cli.join("auth.json"))
        .and_then(|v| v.get("accessToken")?.as_str().map(str::to_owned))
        .filter(|t| !t.is_empty());
    if let Some(token) = file_token
        && let Some(session) = keep(Session::parse(&token, cli_email(), None))
    {
        return Login::Found(session);
    }
    // The Cursor app's settings folder: Application Support on a Mac, ~/.config on Linux.
    let config = if cfg!(target_os = "macos") {
        "Library/Application Support"
    } else {
        ".config"
    };
    let db = home().join(config).join("Cursor/User/globalStorage/state.vscdb");
    if let Some(app) = app_login(&db)
        && let Some(session) = keep(Session::parse(&app.token, app.email, app.plan))
    {
        return Login::Found(session);
    }
    match (expired, unreadable) {
        (Some(session), _) => Login::Found(session),
        (None, Some(note)) => Login::Unreadable(note),
        (None, None) => Login::Missing,
    }
}

/// `cursor-agent`'s token in the macOS keychain; `Ok(None)` when there is none.
fn keychain_token() -> Result<Option<String>, &'static str> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    let output = run(
        Command::new("/usr/bin/security").args([
            "find-generic-password",
            "-s",
            "cursor-access-token",
            "-a",
            "cursor-user",
            "-w",
        ]),
        Duration::from_secs(5),
    )
    .ok_or("Could not read Cursor's sign-in from the keychain.")?;
    // 44: no such item.
    if output.status.code() == Some(44) {
        return Ok(None);
    }
    if !output.status.success() {
        return Err("Could not read Cursor's sign-in from the keychain.");
    }
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok((!token.is_empty()).then_some(token))
}

/// The signed-in address `cursor-agent` notes next to its settings (no token there).
fn cli_email(config: &Path) -> Option<String> {
    let config = crate::agents::read_json(config)?;
    let email = config.get("authInfo")?.get("email")?.as_str()?.trim();
    (!email.is_empty()).then(|| email.to_owned())
}

struct AppLogin {
    token: String,
    email: Option<String>,
    plan: Option<String>,
}

/// The Cursor app's sign-in, from its state database, opened read-only.
fn app_login(db: &Path) -> Option<AppLogin> {
    if !db.exists() {
        return None;
    }
    let output = run(
        Command::new("/usr/bin/sqlite3")
            .args(["-readonly", "-cmd", ".timeout 250"])
            .arg(db)
            .arg(
                "SELECT key || char(9) || CAST(value AS TEXT) FROM ItemTable WHERE key IN \
                 ('cursorAuth/accessToken', 'cursorAuth/cachedEmail', 'cursorAuth/stripeMembershipType')",
            ),
        Duration::from_secs(5),
    )?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let field = |key: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('\t'))
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    Some(AppLogin {
        token: field("cursorAuth/accessToken")?,
        email: field("cursorAuth/cachedEmail"),
        plan: field("cursorAuth/stripeMembershipType"),
    })
}

// ---------------------------------------------------------------------------------------------------------------
// The dashboard

#[derive(Debug, PartialEq, Eq)]
enum Failure {
    Expired,
    RateLimited,
    Http(u16),
    Unreadable,
    Network,
}

impl Failure {
    fn note(&self) -> String {
        match self {
            Self::Expired => EXPIRED.into(),
            Self::RateLimited => "Cursor is rate limiting usage requests: try again in a few minutes.".into(),
            Self::Http(status) => format!("Cursor's usage request failed (HTTP {status})."),
            Self::Unreadable => "Cursor's usage answer could not be read.".into(),
            Self::Network => "Could not reach cursor.com for the usage.".into(),
        }
    }

    /// A route Cursor retired (or now answers with its app's HTML page): the summary has to do.
    fn retired(&self) -> bool {
        matches!(self, Self::Http(404 | 405 | 501) | Self::Unreadable)
    }
}

async fn dashboard(client: &Client, session: &Session, path: &str, post: bool) -> Result<Value, Failure> {
    let url = format!("{ORIGIN}{path}");
    let request = if post {
        client.post(url).header("Content-Type", "application/json").body("{}")
    } else {
        client.get(url)
    };
    // Without the dashboard's Origin and Referer, cursor.com answers 403 (CSRF).
    let response = request
        .header("Cookie", session.cookie())
        .header("Accept", "application/json")
        .header("Origin", ORIGIN)
        .header("Referer", format!("{ORIGIN}/dashboard"))
        .send()
        .await
        .map_err(|_| Failure::Network)?;
    match response.status() {
        StatusCode::UNAUTHORIZED => return Err(Failure::Expired),
        StatusCode::TOO_MANY_REQUESTS => return Err(Failure::RateLimited),
        status if !status.is_success() => return Err(Failure::Http(status.as_u16())),
        _ => {}
    }
    response.json().await.map_err(|_| Failure::Unreadable)
}

/// The windows to show, in the dashboard's order: the pools, on-demand, then the plan's total.
struct Found {
    windows: Vec<QuotaWindow>,
    plan: Option<String>,
    note: Option<String>,
}

async fn usage_from_dashboard(session: &Session) -> Result<Found, Failure> {
    let client = Client::builder()
        .timeout(Duration::from_secs(10))
        // A redirect would carry the session cookie elsewhere: it shows as a failed request instead.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Failure::Network)?;
    let summary = map_summary(&dashboard(&client, session, "/api/usage-summary", false).await?);
    let plan = summary.plan.clone();
    let found = |windows: Vec<QuotaWindow>| Found {
        windows,
        plan: plan.clone(),
        note: None,
    };

    // Unified plans count by period; a weekly seat's summary can show last month's zeros.
    let unified = summary.plan.as_deref().is_some_and(|p| p.starts_with("unified_"));
    let pools: Vec<_> = summary.buckets.iter().filter(|w| w.label != ON_DEMAND).collect();
    let idle = !summary.unlimited && !pools.is_empty() && pools.iter().all(|w| w.used_percent == 0.0);
    if unified || idle {
        let period = match dashboard(&client, session, "/api/dashboard/get-current-period-usage", true).await {
            Ok(data) => map_period(&data).filter(|p| unified || p.period_minutes < SUB_MONTHLY_MINUTES),
            Err(failure) if unified && !failure.retired() => return Err(failure),
            Err(_) => None,
        };
        if let Some(period) = period {
            let on_demand = summary.buckets.into_iter().filter(|w| w.label == ON_DEMAND);
            return Ok(found(
                period
                    .buckets
                    .into_iter()
                    .chain(on_demand)
                    .chain(period.total)
                    .collect(),
            ));
        }
    }

    // Unlimited plans keep their name, without a misleading bar.
    if summary.unlimited {
        return Ok(Found {
            note: Some("No usage limit on this plan.".into()),
            ..found(Vec::new())
        });
    }
    if !summary.buckets.is_empty() || summary.total.is_some() {
        return Ok(found(summary.buckets.into_iter().chain(summary.total).collect()));
    }
    // Older plans count requests per model instead.
    let legacy = dashboard(
        &client,
        session,
        &format!("/api/usage?user={}", encode(&session.subject)),
        false,
    )
    .await?;
    if let Some(window) = map_legacy(&legacy) {
        return Ok(found(vec![window]));
    }
    Ok(Found {
        note: Some("Cursor reports no usage allowance for this account.".into()),
        ..found(Vec::new())
    })
}

// ---------------------------------------------------------------------------------------------------------------
// Mapping the answers

struct Mapped {
    /// Cursor Models, Other Models, On-demand: those reported.
    buckets: Vec<QuotaWindow>,
    /// The plan's whole allowance.
    total: Option<QuotaWindow>,
    plan: Option<String>,
    unlimited: bool,
    period_minutes: u64,
}

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str().and_then(|s| s.trim().parse().ok()))
        .filter(|n: &f64| n.is_finite())
}

/// Milliseconds since the Unix epoch: the dashboard mixes seconds, milliseconds and dates.
fn timestamp(value: &Value) -> Option<u64> {
    if let Some(n) = number(value) {
        return (n >= 0.0).then_some(if n > 1e12 { n as u64 } else { (n * 1000.0) as u64 });
    }
    let parsed = DateTime::parse_from_rfc3339(value.as_str()?.trim()).ok()?;
    u64::try_from(parsed.timestamp_millis()).ok()
}

/// The pool's share, from its raw figures when it has them (the reported percentage is rounded).
fn pool_percent(pool: &Value, field: &str) -> Option<f64> {
    let limit = number(&pool["limit"]).filter(|n| *n > 0.0);
    match (number(&pool["used"]), limit) {
        (Some(used), Some(limit)) => Some(used / limit * 100.0),
        _ => number(&pool[field]),
    }
}

fn map_summary(data: &Value) -> Mapped {
    let start = timestamp(&data["billingCycleStart"]);
    let end = timestamp(&data["billingCycleEnd"]);
    let window = |label: &str, percent: f64| QuotaWindow::new(label.into(), percent, end);
    let usage = &data["individualUsage"];
    // Team members' allowance comes as `overall`; a disabled plan pool must not hide it.
    let (plan, overall) = (&usage["plan"], &usage["overall"]);
    let pool = if plan.is_null() || (plan["enabled"] == false && overall["enabled"] == true) {
        overall
    } else {
        plan
    };
    let enabled = pool.is_object() && pool["enabled"] != false;

    let mut buckets = Vec::new();
    if enabled {
        if let Some(percent) = number(&pool["autoPercentUsed"]) {
            buckets.push(window(CURSOR_MODELS, percent));
        }
        if let Some(percent) = number(&pool["apiPercentUsed"]) {
            buckets.push(window(OTHER_MODELS, percent));
        }
    }
    // `teamUsage.onDemand` is the whole team's spend, not this member's: left out.
    let on_demand = &usage["onDemand"];
    if on_demand["enabled"] == true
        && let Some(percent) = pool_percent(on_demand, "totalPercentUsed")
    {
        buckets.push(window(ON_DEMAND, percent));
    }
    let total = enabled
        .then(|| number(&pool["totalPercentUsed"]).or_else(|| pool_percent(pool, "totalPercentUsed")))
        .flatten()
        .map(|percent| window(PLAN, percent));
    Mapped {
        buckets,
        total,
        plan: data["membershipType"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        unlimited: data["isUnlimited"] == true,
        period_minutes: match (start, end) {
            (Some(start), Some(end)) if end > start => ((end - start) / 60_000).max(1),
            _ => MONTH_MINUTES,
        },
    }
}

/// The current period's usage, for unified plans and periods shorter than a month.
fn map_period(data: &Value) -> Option<Mapped> {
    let (start, end) = (
        timestamp(&data["billingCycleStart"])?,
        timestamp(&data["billingCycleEnd"])?,
    );
    if end <= start || !data["planUsage"].is_object() {
        return None;
    }
    let mapped = map_summary(&serde_json::json!({
        "billingCycleStart": start,
        "billingCycleEnd": end,
        "individualUsage": { "plan": data["planUsage"] },
    }));
    (!mapped.buckets.is_empty() || mapped.total.is_some()).then_some(mapped)
}

/// Older plans: requests per model, `gpt-4` the premium one, else the largest allowance; a month from `startOfMonth`.
fn map_legacy(data: &Value) -> Option<QuotaWindow> {
    let quotas: Vec<(&str, f64, f64)> = data
        .as_object()?
        .iter()
        .filter_map(|(name, entry)| {
            let limit = number(&entry["maxRequestUsage"]).filter(|n| *n > 0.0)?;
            Some((name.as_str(), number(&entry["numRequests"])?, limit))
        })
        .collect();
    let (_, used, limit) = quotas
        .iter()
        .find(|(name, ..)| *name == "gpt-4")
        .or_else(|| quotas.iter().max_by(|a, b| a.2.total_cmp(&b.2)))?;
    let resets_at = timestamp(&data["startOfMonth"])
        .and_then(|at| DateTime::from_timestamp_millis(i64::try_from(at).ok()?))
        .and_then(|at| at.checked_add_months(Months::new(1)))
        .and_then(|at| u64::try_from(at.timestamp_millis()).ok());
    Some(QuotaWindow::new(PLAN.into(), used / limit * 100.0, resets_at))
}

/// `free` → `Free`, `pro_plus` → `Pro Plus`.
fn plan_label(plan: &str) -> Option<String> {
    let words: Vec<String> = plan
        .split(|c: char| c.is_whitespace() || c == '_' || c == '-')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().chain(chars.flat_map(char::to_lowercase)).collect())
                .unwrap_or_default()
        })
        .collect();
    (!words.is_empty() && plan.trim().to_lowercase() != "unknown").then(|| words.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn labels(windows: &[QuotaWindow]) -> Vec<(&str, f64)> {
        windows
            .iter()
            .map(|w| (w.label.as_str(), (w.used_percent * 10.0).round() / 10.0))
            .collect()
    }

    fn fake_token(claims: Value) -> String {
        let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        format!(
            "{}.{}.signature",
            engine.encode("{}"),
            engine.encode(claims.to_string())
        )
    }

    #[test]
    fn maps_the_pools_and_the_plan_total() {
        let end = now() + 5 * 86_400_000;
        let data = json!({
            "billingCycleStart": "2026-11-15T10:00:00.000Z",
            "billingCycleEnd": end,
            "membershipType": "free",
            "individualUsage": {
                "plan": { "enabled": true, "autoPercentUsed": 100, "apiPercentUsed": 0, "totalPercentUsed": 56 },
                "onDemand": { "enabled": true, "used": 200, "limit": 1000, "totalPercentUsed": 19 }
            }
        });
        let mapped = map_summary(&data);
        assert_eq!(
            labels(&mapped.buckets),
            vec![(CURSOR_MODELS, 100.0), (OTHER_MODELS, 0.0), (ON_DEMAND, 20.0)]
        );
        let total = mapped.total.unwrap();
        assert_eq!((total.label.as_str(), total.used_percent), (PLAN, 56.0));
        assert_eq!(total.resets_at, Some(end));
        assert_eq!(mapped.plan.as_deref(), Some("free"));
    }

    #[test]
    fn prefers_the_metered_pool_and_skips_disabled_ones() {
        let data = json!({ "individualUsage": {
            "plan": { "enabled": false, "autoPercentUsed": 0 },
            "overall": { "enabled": true, "used": 30, "limit": 120 },
            "onDemand": { "enabled": false, "used": 5, "limit": 10 }
        }});
        let mapped = map_summary(&data);
        assert!(mapped.buckets.is_empty());
        assert_eq!(mapped.total.map(|w| w.used_percent), Some(25.0));

        let none = map_summary(&json!({ "individualUsage": { "plan": { "enabled": false, "totalPercentUsed": 0 } } }));
        assert!(none.buckets.is_empty() && none.total.is_none());
    }

    #[test]
    fn reads_the_current_period() {
        let start = now();
        let data = json!({
            "billingCycleStart": start.to_string(),
            "billingCycleEnd": start + 7 * 86_400_000,
            "planUsage": { "autoPercentUsed": 12, "apiPercentUsed": 3, "totalPercentUsed": 9 }
        });
        let period = map_period(&data).unwrap();
        assert_eq!(period.period_minutes, 7 * 24 * 60);
        assert_eq!(
            labels(&period.buckets),
            vec![(CURSOR_MODELS, 12.0), (OTHER_MODELS, 3.0)]
        );
        assert!(map_period(&json!({ "billingCycleStart": 2, "billingCycleEnd": 1, "planUsage": {} })).is_none());
    }

    #[test]
    fn reads_the_legacy_request_quota() {
        let data = json!({
            "gpt-4": { "numRequests": 150, "maxRequestUsage": 500 },
            "gpt-3.5-turbo": { "numRequests": 10, "maxRequestUsage": null },
            "startOfMonth": now() - 10 * 86_400_000
        });
        let window = map_legacy(&data).unwrap();
        assert_eq!(window.used_percent, 30.0);
        assert!(window.resets_at.is_some_and(|at| at > now()));
        assert!(map_legacy(&json!({ "startOfMonth": "2026-01-01T00:00:00Z" })).is_none());
        // A month after January 31 is the last day of February, not March 3.
        let resets = timestamp(&json!("2026-02-28T00:00:00Z")).unwrap();
        let from = DateTime::from_timestamp_millis(timestamp(&json!("2026-01-31T00:00:00Z")).unwrap() as i64);
        let next = from.and_then(|d| d.checked_add_months(Months::new(1))).unwrap();
        assert_eq!(next.timestamp_millis() as u64, resets);
    }

    #[test]
    fn reads_timestamps_in_seconds_milliseconds_and_dates() {
        assert_eq!(timestamp(&json!(1_700_000_000)), Some(1_700_000_000_000));
        assert_eq!(timestamp(&json!(1_700_000_000_123u64)), Some(1_700_000_000_123));
        assert_eq!(timestamp(&json!("1700000000")), Some(1_700_000_000_000));
        assert_eq!(timestamp(&json!("1970-01-01T00:00:01Z")), Some(1000));
        assert_eq!(timestamp(&json!(null)), None);
    }

    #[test]
    fn builds_the_dashboard_cookie() {
        let token = fake_token(json!({ "sub": "auth0|user_01", "exp": 4_000_000_000u64 }));
        let session = Session::parse(&token, None, None).unwrap();
        assert!(!session.expired());
        assert_eq!(
            session.cookie(),
            format!("WorkosCursorSessionToken=auth0%7Cuser_01%3A%3A{token}")
        );
        let old = Session::parse(&fake_token(json!({ "sub": "a", "exp": 1 })), None, None).unwrap();
        assert!(old.expired());
        assert!(Session::parse(&fake_token(json!({ "exp": 1 })), None, None).is_none());
        assert!(Session::parse("not a token", None, None).is_none());
    }

    #[test]
    fn names_the_plan() {
        assert_eq!(plan_label("free").as_deref(), Some("Free"));
        assert_eq!(plan_label("pro_plus").as_deref(), Some("Pro Plus"));
        assert_eq!(plan_label("unknown"), None);
        assert_eq!(plan_label(" "), None);
    }

    #[test]
    fn falls_back_only_from_retired_routes() {
        assert!(Failure::Http(404).retired() && Failure::Unreadable.retired());
        assert!(!Failure::Http(500).retired() && !Failure::Expired.retired());
    }
}
