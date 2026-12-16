//! A project's metrics source, for the monitoring blocks of its pages (a mini Grafana): a Prometheus-compatible HTTP
//! API (Prometheus, Thanos, Mimir, VictoriaMetrics, Grafana Cloud's endpoint…) set in the project's settings. Its
//! address is in `ava.json`; its token or password is kept as the integrations' keys are (`integrations::secret_*`),
//! never in `ava.json`. The UI asks for a block's series here, and the backend calls the API.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// How AVA signs in to the source.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Auth {
    #[default]
    None,
    /// `Authorization: Bearer <token>`.
    Bearer,
    /// A user name and a password.
    Basic,
}

/// A project's metrics source, as `ava.json` keeps it: no secret, only whether one is saved.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricsSource {
    /// The API's address, without `/api/v1`: `https://prometheus.example.com`, `https://…/api/prom`.
    pub url: String,
    #[serde(default)]
    pub auth: Auth,
    /// Basic auth's user name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    /// A token or a password is saved for it (with the integrations' keys).
    #[serde(default)]
    pub secret_saved: bool,
}

/// One PromQL query of a block, and how its series are named (`{{label}}` reads a label, as Grafana's legend).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricQuery {
    pub expr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legend: Option<String>,
}

/// A step of a block's thresholds: from `value` up (the base step has none), the value takes `color`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Threshold {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    pub color: String,
}

/// The colours a threshold takes; the UI draws them with the theme's tokens.
pub const COLORS: [&str; 7] = ["green", "yellow", "orange", "red", "blue", "purple", "gray"];
/// How a stat or a gauge sums its series up.
pub const REDUCERS: [&str; 6] = ["last", "first", "mean", "max", "min", "sum"];
/// The monitoring blocks' kinds.
pub const KINDS: [&str; 4] = ["metricSeries", "metricStat", "metricGauge", "metricTable"];
const MAX_QUERIES: usize = 8;
const MAX_EXPR: usize = 8_000;
const MAX_THRESHOLDS: usize = 10;
const MAX_SERIES: usize = 50;
/// The shortest refresh: a page does not hammer the source.
pub const MIN_REFRESH: u64 = 10;
pub const MAX_RANGE: u64 = 400 * 86_400;
/// What a block shows when it says nothing.
pub const DEFAULT_RANGE: &str = "6h";

pub fn is_metric(kind: &str) -> bool {
    KINDS.contains(&kind)
}

// Durations: Prometheus' and Grafana's `30s`, `5m`, `6h`, `7d`, `2w`, `1y`.

/// A duration in seconds; `None` when it is not one.
pub fn parse_duration(text: &str) -> Option<u64> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut total = 0u64;
    let mut number = String::new();
    let mut chars = text.chars().peekable();
    let mut any = false;
    while let Some(c) = chars.next() {
        if c.is_ascii_digit() {
            number.push(c);
            continue;
        }
        let unit = if c == 'm' && chars.peek() == Some(&'s') {
            chars.next();
            0
        } else {
            match c {
                's' => 1,
                'm' => 60,
                'h' => 3_600,
                'd' => 86_400,
                'w' => 604_800,
                'y' => 31_536_000,
                _ => return None,
            }
        };
        let n: u64 = number.parse().ok()?;
        number.clear();
        total = total.checked_add(n.checked_mul(unit)?)?;
        any = true;
    }
    (any && number.is_empty()).then_some(total)
}

/// Seconds as the shortest duration that says them: `90` → `90s`, `3600` → `1h`.
pub fn format_duration(secs: u64) -> String {
    for (unit, size) in [("d", 86_400), ("h", 3_600), ("m", 60)] {
        if secs >= size && secs.is_multiple_of(size) {
            return format!("{}{unit}", secs / size);
        }
    }
    format!("{secs}s")
}

/// A window of `secs` as a block's range: kept between a minute and 400 days.
pub fn window(secs: u64) -> String {
    format_duration(secs.clamp(60, MAX_RANGE))
}

/// A block's range, checked: a duration of a minute to 400 days.
pub fn clean_range(range: &str) -> Result<String> {
    match parse_duration(range) {
        Some(secs) if (60..=MAX_RANGE).contains(&secs) => Ok(range.trim().to_owned()),
        _ => Err(format!(
            "“{range}” is not a time range: a duration such as 15m, 6h, 7d, between a minute and 400 days."
        )),
    }
}

/// A block's refresh, checked: `off`, or a duration of at least ten seconds (a shorter one is raised to it).
pub fn clean_refresh(refresh: &str) -> Result<Option<String>> {
    let refresh = refresh.trim();
    if refresh.is_empty() || refresh == "off" {
        return Ok(None);
    }
    match parse_duration(refresh) {
        Some(secs) if secs < MIN_REFRESH => Ok(Some(format!("{MIN_REFRESH}s"))),
        Some(_) => Ok(Some(refresh.to_owned())),
        None => Err(format!(
            "“{refresh}” is not a refresh: off, or a duration such as 30s, 1m, 5m."
        )),
    }
}

/// A block's queries, checked: a few, none empty.
pub fn clean_queries(queries: &mut Vec<MetricQuery>) -> Result<()> {
    for q in queries.iter_mut() {
        q.expr = q.expr.trim().to_owned();
        q.legend = q.legend.take().map(|l| l.trim().to_owned()).filter(|l| !l.is_empty());
        if q.expr.len() > MAX_EXPR {
            return Err(format!("A query is {MAX_EXPR} characters at most."));
        }
    }
    queries.retain(|q| !q.expr.is_empty());
    if queries.len() > MAX_QUERIES {
        return Err(format!("A block runs {MAX_QUERIES} queries at most."));
    }
    Ok(())
}

pub fn clean_thresholds(thresholds: &mut [Threshold]) -> Result<()> {
    if thresholds.len() > MAX_THRESHOLDS {
        return Err(format!("A block has {MAX_THRESHOLDS} thresholds at most."));
    }
    for t in thresholds.iter_mut() {
        t.color = t.color.trim().to_lowercase();
        if !COLORS.contains(&t.color.as_str()) {
            return Err(format!(
                "A threshold's colour is one of {}, not “{}”.",
                COLORS.join(", "),
                t.color
            ));
        }
        if t.value.is_some_and(|v| !v.is_finite()) {
            t.value = None;
        }
    }
    thresholds.sort_by(|a, b| {
        a.value
            .unwrap_or(f64::NEG_INFINITY)
            .total_cmp(&b.value.unwrap_or(f64::NEG_INFINITY))
    });
    Ok(())
}

// The source.

/// The API's base: trimmed, an `http(s)` address, without a trailing `/` or `/api/v1`.
pub fn base_url(url: &str) -> Result<String> {
    let url = url.trim().trim_end_matches('/');
    if !(url.starts_with("https://") || url.starts_with("http://")) || url.len() < 10 {
        return Err("The metrics source is an address that starts with https:// or http://.".into());
    }
    let url = url.strip_suffix("/api/v1").unwrap_or(url);
    Ok(url.to_owned())
}

/// The address' scheme, host and port: a saved token goes on only to the server it was saved for.
fn origin(url: &str) -> Option<String> {
    reqwest::Url::parse(url.trim())
        .ok()
        .map(|u| u.origin().ascii_serialization())
}

/// Where the source's secret is kept: beside the integrations' keys, under a name of its own.
fn account(project_id: &str) -> String {
    format!("metrics/{project_id}")
}

/// Forgets a project's source's secret, when the project goes.
pub fn forget_secret(project_id: &str) {
    crate::integrations::secret_delete(&account(project_id));
}

/// What the settings send: the address, the way to sign in, and a new secret (empty keeps the saved one).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInput {
    pub url: String,
    #[serde(default)]
    pub auth: Auth,
    #[serde(default)]
    pub user: Option<String>,
}

/// Sets the project's metrics source, or takes it away (`None`): its secret is saved, kept or forgotten with it.
#[tauri::command]
pub fn set_metrics_source(
    app: AppHandle,
    store: State<'_, Store>,
    project_id: String,
    source: Option<SourceInput>,
    secret: Option<String>,
) -> Result<Project> {
    let secret = secret.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let had = store.read(|d| {
        d.projects.iter().find(|p| p.id == project_id).map(|p| {
            p.metrics
                .as_ref()
                .filter(|m| m.secret_saved)
                .map(|m| (m.auth, origin(&m.url)))
        })
    });
    let Some(had) = had else {
        return Err(crate::projects::not_found());
    };
    let next = match source {
        None => {
            crate::integrations::secret_delete(&account(&project_id));
            None
        }
        Some(input) => {
            let url = base_url(&input.url)?;
            let user = input.user.map(|u| u.trim().to_owned()).filter(|u| !u.is_empty());
            if input.auth == Auth::Basic && user.is_none() {
                return Err("Basic auth needs a user name.".into());
            }
            let saved = match (input.auth, secret) {
                (Auth::None, _) => {
                    crate::integrations::secret_delete(&account(&project_id));
                    false
                }
                (_, Some(secret)) => {
                    crate::integrations::secret_set(&account(&project_id), &secret)?;
                    true
                }
                // The saved secret goes on only for the same way of signing in (a token is not a password) and the
                // same server: a token is never sent to another host than the one it was saved for.
                (auth, None) if had.as_ref() == Some(&(auth, origin(&url))) => true,
                (auth, None) => {
                    let moved = had.as_ref().is_some_and(|(a, _)| *a == auth);
                    let ask = if auth == Auth::Bearer {
                        "paste the token"
                    } else {
                        "type the password"
                    };
                    return Err(if moved {
                        format!("The address is on another server: {ask} again, the saved one stays with its server.")
                    } else {
                        let mut ask = ask.to_owned();
                        ask[..1].make_ascii_uppercase();
                        format!("{ask}.")
                    });
                }
            };
            Some(MetricsSource {
                url,
                auth: input.auth,
                user: user.filter(|_| input.auth == Auth::Basic),
                secret_saved: saved,
            })
        }
    };
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        project.metrics = next;
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(project)
}

/// A source to call: its address and its credentials, read once.
#[derive(Clone)]
struct Client {
    base: String,
    auth: Auth,
    user: Option<String>,
    secret: Option<String>,
    http: reqwest::Client,
}

impl Client {
    fn new(store: &Store, project_id: &str) -> Result<Self> {
        let source = store
            .read(|d| {
                d.projects
                    .iter()
                    .find(|p| p.id == project_id)
                    .map(|p| p.metrics.clone())
            })
            .ok_or_else(crate::projects::not_found)?
            .ok_or("Set the project's metrics source first: Settings › the project › Metrics source.")?;
        let secret = match source.auth {
            Auth::None => None,
            _ => Some(
                crate::integrations::secret_get(&account(project_id))
                    .ok_or("The metrics source's token or password is not saved: set it again in Settings.")?,
            ),
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            base: base_url(&source.url)?,
            auth: source.auth,
            user: source.user,
            secret,
            http,
        })
    }

    /// Calls `/api/v1/<path>` with a form body; the answer's `data`, or the source's own error.
    async fn call(&self, path: &str, params: &[(&str, String)]) -> Result<Value> {
        let mut form = reqwest::Url::parse("http://form/").map_err(|e| e.to_string())?;
        form.query_pairs_mut()
            .extend_pairs(params.iter().map(|(k, v)| (*k, v.as_str())));
        let body = form.query().unwrap_or_default().to_owned();
        let mut request = self
            .http
            .post(format!("{}/api/v1/{path}", self.base))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Accept", "application/json")
            .body(body);
        request = match (self.auth, &self.secret) {
            (Auth::Bearer, Some(token)) => request.bearer_auth(token),
            (Auth::Basic, Some(password)) => request.basic_auth(self.user.clone().unwrap_or_default(), Some(password)),
            _ => request,
        };
        let response = request
            .send()
            .await
            .map_err(|e| format!("Could not reach the metrics source: {e}"))?;
        let status = response.status();
        let text = response.text().await.map_err(|e| e.to_string())?;
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(format!(
                "The metrics source refused AVA ({status}): check its token or password."
            ));
        }
        let value: Value = serde_json::from_str(&text).map_err(|_| {
            let head: String = text.chars().take(160).collect();
            format!("The metrics source did not answer as Prometheus' API does ({status}): {head}")
        })?;
        if value.get("status").and_then(Value::as_str) != Some("success") {
            let error = value
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("it gave no reason");
            return Err(format!("The query failed: {error}"));
        }
        Ok(value.get("data").cloned().unwrap_or(Value::Null))
    }
}

/// Checks the project's source: a query of `1` answers.
#[tauri::command]
pub async fn test_metrics_source(store: State<'_, Store>, project_id: String) -> Result<String> {
    let client = Client::new(&store, &project_id)?;
    client.call("query", &[("query", "1".into())]).await?;
    Ok(format!("{} answers.", client.base))
}

/// A series as a block draws it: its name (the legend, or its labels), its labels and its points (ms, value; `None`
/// for a gap: NaN or an infinity).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    pub name: String,
    /// The query (its index in the block) it comes from.
    pub query: usize,
    pub labels: BTreeMap<String, String>,
    pub points: Vec<(i64, Option<f64>)>,
}

/// A block's data: its series, the window and step asked for, and the queries that failed (the others still show).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub series: Vec<Series>,
    pub errors: Vec<String>,
    pub from: i64,
    pub to: i64,
    pub step: u64,
}

/// What Grafana's built-in variables are in a window of `range` seconds at `step`, for queries imported from it.
fn builtins(range: u64, step: u64) -> [(&'static str, String); 7] {
    // Grafana's: the step plus a scrape (15 s by default), and at least four scrapes.
    let rate = (step + 15).max(60);
    [
        ("__rate_interval_ms", format!("{}ms", rate * 1000)),
        ("__rate_interval", format_duration(rate)),
        ("__interval_ms", format!("{}", step * 1000)),
        ("__interval", format_duration(step)),
        ("__range_ms", format!("{}", range * 1000)),
        ("__range_s", format!("{range}")),
        ("__range", format_duration(range)),
    ]
}

/// The query with Grafana's built-in variables in it filled; an error names a variable that has no value here.
pub fn fill_builtins(expr: &str, range: u64, step: u64) -> Result<String> {
    let mut out = expr.to_owned();
    for (name, value) in builtins(range, step) {
        out = out
            .replace(&format!("${{{name}}}"), &value)
            .replace(&format!("[[{name}]]"), &value)
            .replace(&format!("${name}"), &value);
    }
    if let Some(name) = crate::grafana::variables_in(&out).into_iter().next() {
        return Err(format!(
            "“${name}” is a dashboard variable without a value here: write its value in the query."
        ));
    }
    Ok(out)
}

/// The step for a window drawn with about `points` points: whole seconds, at least one.
pub fn step_for(range: u64, points: u32) -> u64 {
    (range / u64::from(points.clamp(10, 1_000))).max(1)
}

/// A series' name: its legend with `{{label}}` filled, or its metric and labels as Prometheus writes them.
pub fn series_name(labels: &BTreeMap<String, String>, legend: Option<&str>) -> String {
    if let Some(legend) = legend.filter(|l| !l.is_empty() && *l != "__auto") {
        let mut out = String::new();
        let mut rest = legend;
        while let Some(start) = rest.find("{{") {
            out.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let Some(end) = after.find("}}") else {
                out.push_str(&rest[start..]);
                rest = "";
                break;
            };
            let key = after[..end].trim();
            out.push_str(labels.get(key).map_or("", String::as_str));
            rest = &after[end + 2..];
        }
        out.push_str(rest);
        return out;
    }
    let name = labels.get("__name__").cloned().unwrap_or_default();
    let rest: Vec<String> = labels
        .iter()
        .filter(|(k, _)| *k != "__name__")
        .map(|(k, v)| format!("{k}=\"{v}\""))
        .collect();
    match (name.is_empty(), rest.is_empty()) {
        (_, true) if !name.is_empty() => name,
        (true, true) => "value".into(),
        _ => format!("{name}{{{}}}", rest.join(", ")),
    }
}

fn sample(pair: &Value) -> Option<(i64, Option<f64>)> {
    let pair = pair.as_array()?;
    let at = pair.first()?.as_f64()?;
    let value = pair
        .get(1)?
        .as_str()
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| v.is_finite());
    Some(((at * 1000.0).round() as i64, value))
}

/// The series of a query's `data`: a matrix, a vector or a scalar.
pub fn parse_data(data: &Value, query: usize, legend: Option<&str>) -> Vec<Series> {
    let kind = data.get("resultType").and_then(Value::as_str).unwrap_or_default();
    let result = data.get("result");
    if kind == "scalar" || kind == "string" {
        return result
            .and_then(sample)
            .map(|p| Series {
                name: series_name(&BTreeMap::new(), legend),
                query,
                labels: BTreeMap::new(),
                points: vec![p],
            })
            .into_iter()
            .collect();
    }
    let Some(list) = result.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .take(MAX_SERIES)
        .map(|item| {
            let labels: BTreeMap<String, String> = item
                .get("metric")
                .and_then(Value::as_object)
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_owned())))
                        .collect()
                })
                .unwrap_or_default();
            let points = match item.get("values").and_then(Value::as_array) {
                Some(values) => values.iter().filter_map(sample).collect(),
                None => item.get("value").and_then(sample).into_iter().collect(),
            };
            Series {
                name: series_name(&labels, legend),
                query,
                labels,
                points,
            }
        })
        .collect()
}

/// A block's series: its queries over the last `range` (a range query), or their values now (`instant`, for a table).
#[tauri::command]
pub async fn metrics_query(
    store: State<'_, Store>,
    project_id: String,
    queries: Vec<MetricQuery>,
    range: Option<String>,
    instant: bool,
    points: Option<u32>,
) -> Result<Answer> {
    let client = Client::new(&store, &project_id)?;
    let range_text = range.unwrap_or_else(|| DEFAULT_RANGE.into());
    let range = parse_duration(&clean_range(&range_text)?).unwrap_or(21_600);
    let step = step_for(range, points.unwrap_or(240));
    let to = chrono::Utc::now().timestamp();
    let from = to - i64::try_from(range).unwrap_or(i64::MAX);
    let mut answer = Answer {
        series: Vec::new(),
        errors: Vec::new(),
        from: from * 1000,
        to: to * 1000,
        step,
    };
    let calls = queries.iter().enumerate().map(|(i, q)| {
        let client = client.clone();
        let q = q.clone();
        async move {
            let expr = fill_builtins(&q.expr, range, step)?;
            let data = if instant {
                client
                    .call("query", &[("query", expr), ("time", to.to_string())])
                    .await?
            } else {
                client
                    .call(
                        "query_range",
                        &[
                            ("query", expr),
                            ("start", from.to_string()),
                            ("end", to.to_string()),
                            ("step", step.to_string()),
                        ],
                    )
                    .await?
            };
            Ok::<_, String>(parse_data(&data, i, q.legend.as_deref()))
        }
    });
    // Side by side: a slow query does not hold the others.
    let handles: Vec<_> = calls.map(tauri::async_runtime::spawn).collect();
    for (i, handle) in handles.into_iter().enumerate() {
        let result = handle.await.map_err(|e| e.to_string()).and_then(|r| r);
        match result {
            Ok(series) => answer.series.extend(series),
            Err(e) => answer.errors.push(if queries.len() > 1 {
                format!("Query {}: {e}", i + 1)
            } else {
                e
            }),
        }
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_durations() {
        assert_eq!(parse_duration("30s"), Some(30));
        assert_eq!(parse_duration("5m"), Some(300));
        assert_eq!(parse_duration("6h"), Some(21_600));
        assert_eq!(parse_duration("1h30m"), Some(5_400));
        assert_eq!(parse_duration("7d"), Some(604_800));
        assert_eq!(parse_duration("500ms"), Some(0));
        assert_eq!(parse_duration("6"), None);
        assert_eq!(parse_duration("now-6h"), None);
        assert_eq!(parse_duration(""), None);
        assert_eq!(format_duration(90), "90s");
        assert_eq!(format_duration(3_600), "1h");
        assert_eq!(format_duration(120), "2m");
        assert!(clean_range("6h").is_ok());
        assert!(clean_range("10s").is_err());
        assert_eq!(clean_refresh("5s").unwrap().as_deref(), Some("10s"));
        assert_eq!(clean_refresh("off").unwrap(), None);
        assert!(clean_refresh("often").is_err());
    }

    #[test]
    fn makes_the_api_address() {
        assert_eq!(
            base_url(" https://prom.example.com/ ").unwrap(),
            "https://prom.example.com"
        );
        assert_eq!(
            base_url("https://prometheus-prod.grafana.net/api/prom/api/v1").unwrap(),
            "https://prometheus-prod.grafana.net/api/prom"
        );
        assert!(base_url("prom.example.com").is_err());
    }

    #[test]
    fn a_saved_secret_stays_with_its_server() {
        assert_eq!(
            origin("https://prom.example.com/api/prom"),
            origin("https://prom.example.com:443")
        );
        assert_ne!(origin("https://prom.example.com"), origin("https://other.example.com"));
        assert_ne!(origin("https://prom.example.com"), origin("http://prom.example.com"));
    }

    #[test]
    fn fills_grafanas_built_in_variables() {
        let expr = "sum(rate(http_requests_total{job=\"api\"}[$__rate_interval])) / ${__range_s}";
        assert_eq!(
            fill_builtins(expr, 21_600, 90).unwrap(),
            "sum(rate(http_requests_total{job=\"api\"}[105s])) / 21600"
        );
        assert_eq!(
            fill_builtins("increase(x[$__range])", 3_600, 15).unwrap(),
            "increase(x[1h])"
        );
        assert_eq!(fill_builtins("rate(x[$__interval])", 3_600, 60).unwrap(), "rate(x[1m])");
        let unknown = fill_builtins("up{cluster=\"$cluster\"}", 3_600, 15).unwrap_err();
        assert!(unknown.contains("$cluster"), "{unknown}");
        // A regex's end anchor is not a variable.
        assert!(fill_builtins("up{job=~\"api$\"}", 3_600, 15).is_ok());
        assert_eq!(step_for(21_600, 240), 90);
        assert_eq!(step_for(60, 240), 1);
    }

    #[test]
    fn names_series_from_legends_or_labels() {
        let labels: BTreeMap<String, String> = [
            ("__name__".to_owned(), "up".to_owned()),
            ("job".to_owned(), "api".to_owned()),
            ("instance".to_owned(), "10.0.0.1:9090".to_owned()),
        ]
        .into();
        assert_eq!(
            series_name(&labels, Some("{{job}} on {{ instance }}")),
            "api on 10.0.0.1:9090"
        );
        assert_eq!(series_name(&labels, Some("{{missing}}x")), "x");
        assert_eq!(
            series_name(&labels, Some("__auto")),
            "up{instance=\"10.0.0.1:9090\", job=\"api\"}"
        );
        assert_eq!(series_name(&BTreeMap::new(), None), "value");
    }

    #[test]
    fn reads_prometheus_answers() {
        let matrix = json!({
            "resultType": "matrix",
            "result": [
                { "metric": { "status": "200" }, "values": [[1_700_000_000.0, "12.5"], [1_700_000_090.0, "NaN"]] },
                { "metric": { "status": "500" }, "values": [[1_700_000_000.0, "+Inf"]] },
            ],
        });
        let series = parse_data(&matrix, 1, Some("{{status}}"));
        assert_eq!(series.len(), 2);
        assert_eq!(series[0].name, "200");
        assert_eq!(series[0].query, 1);
        assert_eq!(
            series[0].points,
            vec![(1_700_000_000_000, Some(12.5)), (1_700_000_090_000, None)]
        );
        assert_eq!(series[1].points, vec![(1_700_000_000_000, None)]);
        let vector = json!({
            "resultType": "vector",
            "result": [{ "metric": { "__name__": "up", "job": "api" }, "value": [1_700_000_000.5, "1"] }],
        });
        let series = parse_data(&vector, 0, None);
        assert_eq!(series[0].name, "up{job=\"api\"}");
        assert_eq!(series[0].points, vec![(1_700_000_000_500, Some(1.0))]);
        let scalar = json!({ "resultType": "scalar", "result": [1_700_000_000, "3"] });
        assert_eq!(parse_data(&scalar, 0, None)[0].points[0].1, Some(3.0));
    }

    #[test]
    fn checks_a_blocks_settings() {
        let mut queries = vec![
            MetricQuery {
                expr: "  up ".into(),
                legend: Some(" ".into()),
            },
            MetricQuery::default(),
        ];
        clean_queries(&mut queries).unwrap();
        assert_eq!(
            queries,
            vec![MetricQuery {
                expr: "up".into(),
                legend: None
            }]
        );
        let mut thresholds = vec![
            Threshold {
                value: Some(90.0),
                color: "Red".into(),
            },
            Threshold {
                value: None,
                color: "green".into(),
            },
        ];
        clean_thresholds(&mut thresholds).unwrap();
        assert_eq!(thresholds[0].color, "green");
        assert_eq!(thresholds[1].color, "red");
        assert!(
            clean_thresholds(&mut [Threshold {
                value: None,
                color: "#ff0000".into()
            }])
            .is_err()
        );
    }
}
