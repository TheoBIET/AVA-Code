//! The monitoring blocks of a project's pages (a mini Grafana): the shared types (queries, thresholds, series, tables),
//! Prometheus' HTTP API, and `metrics_query`, which runs a block's queries on the project's data sources
//! (datasources.rs): a Prometheus-compatible API here, a PostgreSQL database (metrics_sql.rs) or a Grafana instance's
//! data sources (grafana_proxy.rs), the page's variables put in first (metrics_vars.rs). SQL answers are tables; a time
//! column and value columns make series of them, in Grafana's wide and long formats.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::datasources::{Resolved, SourceKind};
use crate::metrics_vars::{Dialect, Variable};
use crate::store::Store;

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

/// The single metrics source of older files: read once, then moved into the project's data sources (datasources.rs).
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

/// One query of a block (PromQL, SQL, or any of a Grafana source's languages), and how its series are named
/// (`{{label}}` reads a label, as Grafana's legend).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricQuery {
    pub expr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legend: Option<String>,
    /// SQL's and Grafana's `format`: `time_series` or `table`; as the block's kind wants when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    /// Grafana's name for the query (A, B…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    /// The source it reads when not the block's: a datasource of the page's map, or a project's source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datasource: Option<String>,
    /// Where a Grafana target holds its text (`rawSql`, `expr`, `query`), when it is not `expr`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The rest of a Grafana target, sent as it is when a Grafana source runs it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<serde_json::Map<String, Value>>,
}

/// A step of a block's thresholds: from `value` up (the base step has none), the value takes `color`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Threshold {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    pub color: String,
}

/// How one of a block's series or table columns shows, by its name: Grafana's simple overrides and a table's
/// renamed, hidden columns.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldOverride {
    /// The series' or column's name, as its query gives it.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decimals: Option<u8>,
    /// One of `COLORS`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub hidden: bool,
}

/// A block's overrides, checked: named, known colours, a few.
pub fn clean_fields(fields: &mut Vec<FieldOverride>) -> Result<()> {
    if fields.len() > 100 {
        return Err("A block has 100 field overrides at most.".into());
    }
    let trimmed = |v: Option<String>| v.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    for f in fields.iter_mut() {
        f.name = f.name.trim().to_owned();
        f.rename = trimmed(f.rename.take());
        f.unit = trimmed(f.unit.take()).filter(|u| u.chars().count() <= 40);
        f.decimals = f.decimals.map(|d| d.min(10));
        f.color = trimmed(f.color.take()).map(|c| c.to_lowercase());
        if let Some(color) = &f.color
            && !COLORS.contains(&color.as_str())
        {
            return Err(format!(
                "A field's colour is one of {}, not “{color}”.",
                COLORS.join(", ")
            ));
        }
    }
    fields.retain(|f| {
        !f.name.is_empty()
            && (f.rename.is_some() || f.unit.is_some() || f.decimals.is_some() || f.color.is_some() || f.hidden)
    });
    Ok(())
}

/// The colours a threshold takes; the UI draws them with the theme's tokens.
pub const COLORS: [&str; 7] = ["green", "yellow", "orange", "red", "blue", "purple", "gray"];
/// How a stat or a gauge sums its series up.
pub const REDUCERS: [&str; 6] = ["last", "first", "mean", "max", "min", "sum"];
/// The monitoring blocks' kinds.
pub const KINDS: [&str; 4] = ["metricSeries", "metricStat", "metricGauge", "metricTable"];
const MAX_QUERIES: usize = 8;
const MAX_EXPR: usize = 20_000;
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
        q.format = q.format.take().map(|f| f.trim().to_owned()).filter(|f| !f.is_empty());
        q.ref_id = q.ref_id.take().map(|r| r.trim().to_owned()).filter(|r| !r.is_empty());
        q.datasource = q
            .datasource
            .take()
            .map(|d| d.trim().to_owned())
            .filter(|d| !d.is_empty());
        q.key = q
            .key
            .take()
            .map(|k| k.trim().to_owned())
            .filter(|k| !k.is_empty() && k != "expr");
        q.target = q.target.take().filter(|t| !t.is_empty());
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
pub fn origin(url: &str) -> Option<String> {
    reqwest::Url::parse(url.trim())
        .ok()
        .map(|u| u.origin().ascii_serialization())
}

/// A source to call: its address and its credentials, read once.
#[derive(Clone)]
pub struct Client {
    pub base: String,
    auth: Auth,
    user: Option<String>,
    secret: Option<String>,
    http: reqwest::Client,
}

impl Client {
    pub fn new(resolved: &crate::datasources::Resolved) -> Result<Self> {
        let crate::datasources::SourceKind::Prometheus { url, auth, user } = &resolved.source.kind else {
            return Err(format!("{} is not a Prometheus source.", resolved.source.name));
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            base: base_url(url)?,
            auth: *auth,
            user: user.clone(),
            secret: resolved.secret.clone(),
            http,
        })
    }

    /// Calls `/api/v1/<path>` with a form body; the answer's `data`, or the source's own error.
    pub async fn call(&self, path: &str, params: &[(&str, String)]) -> Result<Value> {
        let mut form = reqwest::Url::parse("http://form/").map_err(|e| e.to_string())?;
        form.query_pairs_mut()
            .extend_pairs(params.iter().map(|(k, v)| (*k, v.as_str())));
        let body = form.query().unwrap_or_default().to_owned();
        let url = format!("{}/api/v1/{path}", self.base);
        // A label's values are read with GET (the API has no POST for them); queries are posted as a form.
        let mut request = if path.starts_with("label/") {
            self.http
                .get(format!("{url}?{body}"))
                .header("Accept", "application/json")
        } else {
            self.http
                .post(url)
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .body(body)
        };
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
    /// The tables of a table block, or of a query whose answer has no numbers to draw (a stat of a text or a date).
    pub tables: Vec<Table>,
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
pub fn fill_builtins(expr: &str, window: &Window) -> Result<String> {
    let out = put_builtins(expr, window);
    check_filled(&out)?;
    Ok(out)
}

/// Grafana's built-in variables put in for the window (`$__interval`, `$__range`, `$__from`…), the others left.
pub fn put_builtins(expr: &str, window: &Window) -> String {
    let values = builtins(window.range, window.step);
    crate::grafana::replace_variables(expr, |name, format| {
        time_variable(name, format, window).or_else(|| values.iter().find(|(n, _)| *n == name).map(|(_, v)| v.clone()))
    })
}

/// Only the window's `$__from` and `$__to` put in: what Grafana's own pages fill before they send a query, the rest
/// being Grafana's server's to fill.
pub fn put_times(expr: &str, window: &Window) -> String {
    crate::grafana::replace_variables(expr, |name, format| time_variable(name, format, window))
}

/// `$__from` and `$__to` as Grafana writes them: ms since the epoch, or `${__from:date}` (ISO 8601),
/// `${__from:date:iso}`, `${__from:date:seconds}`, `${__from:date:YYYY-MM-DD}` (moment's tokens, in UTC).
fn time_variable(name: &str, format: Option<&str>, window: &Window) -> Option<String> {
    let ms = match name {
        "__from" => window.from,
        "__to" => window.to,
        _ => return None,
    };
    let time = chrono::DateTime::from_timestamp_millis(ms).unwrap_or_default();
    Some(match format.map(str::trim) {
        Some("date" | "date:iso") => time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        Some("date:seconds") => ms.div_euclid(1000).to_string(),
        Some(f) if f.starts_with("date:") => moment(&time, &f[5..]),
        _ => ms.to_string(),
    })
}

/// A time in one of moment's formats (`YYYY-MM-DD HH:mm:ss`, text in `[brackets]` kept as written).
fn moment(time: &chrono::DateTime<chrono::Utc>, format: &str) -> String {
    const TOKENS: [(&str, &str); 17] = [
        ("YYYY", "%Y"),
        ("YY", "%y"),
        ("MMMM", "%B"),
        ("MMM", "%b"),
        ("MM", "%m"),
        ("M", "%-m"),
        ("DD", "%d"),
        ("D", "%-d"),
        ("dddd", "%A"),
        ("ddd", "%a"),
        ("HH", "%H"),
        ("H", "%-H"),
        ("hh", "%I"),
        ("mm", "%M"),
        ("ss", "%S"),
        ("SSS", "%3f"),
        ("X", "%s"),
    ];
    let mut out = String::new();
    let mut rest = format;
    while !rest.is_empty() {
        if let Some(inner) = rest.strip_prefix('[')
            && let Some(end) = inner.find(']')
        {
            out.push_str(&inner[..end]);
            rest = &inner[end + 1..];
            continue;
        }
        if let Some((token, spec)) = TOKENS.iter().find(|(t, _)| rest.starts_with(t)) {
            out.push_str(&time.format(spec).to_string());
            rest = &rest[token.len()..];
            continue;
        }
        let c = rest.chars().next().unwrap_or_default();
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// An error that names the first variable a query still holds.
pub fn check_filled(text: &str) -> Result<()> {
    match crate::grafana::variables_in(text).into_iter().next() {
        Some(name) if name.starts_with("__") => Err(format!("AVA does not know Grafana's “${name}”.")),
        Some(name) => Err(format!(
            "“${name}” has no value: add it to the page's variables, or write its value in the query."
        )),
        None => Ok(()),
    }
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

// Tables, and the series made of them.

/// What a table's column holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ColumnKind {
    /// Times, as ms since the epoch.
    Time,
    Number,
    String,
    Bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    pub kind: ColumnKind,
    /// A Grafana frame's field's labels (a Prometheus series' through Grafana).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, String>,
    /// The name Grafana gave it (its legend).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display: Option<String>,
}

impl Column {
    pub fn new(name: impl Into<String>, kind: ColumnKind) -> Self {
        Self {
            name: name.into(),
            kind,
            labels: BTreeMap::new(),
            display: None,
        }
    }
}

/// A query's answer as rows: SQL's, or a Grafana frame. Values are numbers (times in ms), text, booleans or null.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Table {
    pub query: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
    /// More rows than the source's cap: the first ones only.
    pub truncated: bool,
}

/// What `$__timeGroup`'s third argument asks for the buckets without a row.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fill {
    Value(f64),
    Null,
    Previous,
}

/// The buckets a `$__timeGroup(…, fill)` filled, in ms.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FillSpec {
    pub interval_ms: i64,
    pub fill: Fill,
}

fn time_ms(value: &Value, kind: ColumnKind) -> Option<i64> {
    let n = value.as_f64()?;
    #[allow(clippy::cast_possible_truncation)]
    Some(if kind == ColumnKind::Number && n.abs() < 1e11 {
        (n * 1000.0).round() as i64
    } else {
        n.round() as i64
    })
}

/// A table as series, as Grafana reads SQL: its time column (`time`, or the first of times) and its value columns;
/// its text columns are labels (`metric` names the series: the long format). Without a time column, each value
/// column is a series of its rows at `to` (what a stat sums up). No value column: no series.
pub fn table_to_series(table: &Table, legend: Option<&str>, to: i64) -> Vec<Series> {
    let cols = &table.columns;
    let named_time = |c: &Column| c.name.eq_ignore_ascii_case("time");
    let time = cols
        .iter()
        .position(|c| c.kind == ColumnKind::Time && named_time(c))
        .or_else(|| cols.iter().position(|c| c.kind == ColumnKind::Time))
        .or_else(|| cols.iter().position(|c| c.kind == ColumnKind::Number && named_time(c)));
    let values: Vec<usize> = (0..cols.len())
        .filter(|i| Some(*i) != time && cols[*i].kind == ColumnKind::Number)
        .collect();
    if values.is_empty() {
        return Vec::new();
    }
    let metric = cols
        .iter()
        .position(|c| c.kind == ColumnKind::String && c.name.eq_ignore_ascii_case("metric"));
    let labels: Vec<usize> = (0..cols.len())
        .filter(|i| Some(*i) != metric && matches!(cols[*i].kind, ColumnKind::String | ColumnKind::Bool))
        .filter(|_| time.is_some())
        .collect();
    struct Group {
        labels: BTreeMap<String, String>,
        metric: Option<String>,
        points: Vec<Vec<(i64, Option<f64>)>>,
    }
    let text = |v: &Value| match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let mut groups: Vec<Group> = Vec::new();
    for row in &table.rows {
        let at = match time {
            Some(i) => match row.get(i).and_then(|v| time_ms(v, cols[i].kind)) {
                Some(at) => at,
                None => continue,
            },
            None => to,
        };
        let row_labels: BTreeMap<String, String> = labels
            .iter()
            .map(|i| (cols[*i].name.clone(), row.get(*i).map(text).unwrap_or_default()))
            .collect();
        let row_metric = metric.and_then(|i| row.get(i)).map(text);
        let at_group = groups
            .iter()
            .position(|g| g.labels == row_labels && g.metric == row_metric)
            .unwrap_or_else(|| {
                groups.push(Group {
                    labels: row_labels,
                    metric: row_metric,
                    points: vec![Vec::new(); values.len()],
                });
                groups.len() - 1
            });
        for (k, i) in values.iter().enumerate() {
            let v = row.get(*i).and_then(Value::as_f64).filter(|v| v.is_finite());
            groups[at_group].points[k].push((at, v));
        }
    }
    let mut out = Vec::new();
    for group in groups.into_iter().take(MAX_SERIES) {
        for (k, mut points) in group.points.into_iter().enumerate() {
            let col = &cols[values[k]];
            let col_name = col.display.clone().unwrap_or_else(|| col.name.clone());
            let mut labels = group.labels.clone();
            labels.extend(col.labels.clone());
            let name = if let Some(legend) = legend.filter(|l| !l.is_empty() && *l != "__auto") {
                let mut known = labels.clone();
                if let Some(m) = &group.metric {
                    known.insert("metric".into(), m.clone());
                }
                known.insert("__field".into(), col_name.clone());
                series_name(&known, Some(legend))
            } else if let Some(metric) = &group.metric {
                if values.len() > 1 {
                    format!("{metric} {col_name}")
                } else {
                    metric.clone()
                }
            } else if !group.labels.is_empty() {
                let joined = group.labels.values().cloned().collect::<Vec<_>>().join(", ");
                if values.len() > 1 {
                    format!("{col_name} {joined}")
                } else {
                    joined
                }
            } else if col.display.is_none() && !col.labels.is_empty() {
                series_name(&col.labels, None)
            } else {
                col_name
            };
            points.sort_by_key(|p| p.0);
            out.push(Series {
                name,
                query: table.query,
                labels,
                points,
            });
        }
    }
    out
}

/// The buckets of `$__timeGroup(col, interval, fill)` without a row, filled as asked, from `from` to `to` (ms).
pub fn fill_series(series: &mut [Series], spec: FillSpec, from: i64, to: i64) {
    let step = spec.interval_ms.max(1);
    let start = from.div_euclid(step) * step;
    if (to - start) / step > 20_000 {
        return;
    }
    for s in series.iter_mut() {
        let known: BTreeMap<i64, Option<f64>> = s.points.iter().copied().collect();
        let mut out: BTreeMap<i64, Option<f64>> = known.clone();
        let mut previous = None;
        let mut at = start;
        while at <= to {
            match known.get(&at) {
                Some(v) => previous = *v,
                None => {
                    let v = match spec.fill {
                        Fill::Value(v) => Some(v),
                        Fill::Null => None,
                        Fill::Previous => previous,
                    };
                    out.insert(at, v);
                }
            }
            at += step;
        }
        s.points = out.into_iter().collect();
    }
}

/// A query's tables as a block wants them: the tables for a table block; series otherwise, with the tables too when
/// they have no numbers (a stat of a text or a time).
fn shape(tables: Vec<Table>, query: &MetricQuery, table: bool, window: &Window, fill: Option<FillSpec>) -> Ran {
    if table {
        return Ran {
            series: Vec::new(),
            tables,
        };
    }
    let mut series: Vec<Series> = tables
        .iter()
        .flat_map(|t| table_to_series(t, query.legend.as_deref(), window.to))
        .collect();
    if let Some(spec) = fill {
        fill_series(&mut series, spec, window.from, window.to);
    }
    let tables = if series.is_empty() { tables } else { Vec::new() };
    Ran { series, tables }
}

// Running a block's queries.

/// The window a block reads: from and to in ms, its length and step in seconds, the points wanted.
#[derive(Debug, Clone, Copy)]
pub struct Window {
    pub from: i64,
    pub to: i64,
    pub range: u64,
    pub step: u64,
    pub points: u32,
}

impl Window {
    pub fn last(range: Option<&str>, points: Option<u32>) -> Result<Self> {
        let text = range.map_or_else(|| DEFAULT_RANGE.to_owned(), str::to_owned);
        let range = parse_duration(&clean_range(&text)?).unwrap_or(21_600);
        let points = points.unwrap_or(240);
        let step = step_for(range, points);
        let to = chrono::Utc::now().timestamp();
        let from = to - i64::try_from(range).unwrap_or(i64::MAX);
        Ok(Self {
            from: from * 1000,
            to: to * 1000,
            range,
            step,
            points,
        })
    }
}

/// A Grafana data source, as a Grafana source's query names it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GrafanaRef {
    pub uid: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// A query to run, and where: the project's source (its first when unset), the Grafana data source when that
/// source is a Grafana, and the type of data source it was written for (a source that can't run it says so).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunQuery {
    #[serde(flatten)]
    pub query: MetricQuery,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub grafana: Option<GrafanaRef>,
    #[serde(default)]
    pub ds_type: Option<String>,
}

/// What a query gave.
pub struct Ran {
    pub series: Vec<Series>,
    pub tables: Vec<Table>,
}

fn cannot_run(source: &crate::datasources::DataSource, ds_type: &str) -> String {
    format!(
        "{} is a {} source: it can't run a {ds_type} query. Map the panel's source to another one, or to a Grafana source.",
        source.name,
        source.kind.label()
    )
}

/// Runs one query on its source: the page's variables put in, then Grafana's built-in variables and SQL macros.
pub async fn run_query(
    project_id: &str,
    resolved: &Resolved,
    run: &RunQuery,
    window: &Window,
    variables: &[Variable],
    table: bool,
    index: usize,
) -> Result<Ran> {
    let q = &run.query;
    let ds_type = run.ds_type.as_deref().filter(|t| !t.is_empty());
    match &resolved.source.kind {
        SourceKind::Prometheus { .. } => {
            if let Some(t) = ds_type.filter(|t| !crate::grafana::speaks_promql(t)) {
                return Err(cannot_run(&resolved.source, t));
            }
            let expr = crate::metrics_vars::interpolate(&q.expr, variables, Dialect::Prom, window.step);
            let expr = fill_builtins(&expr, window)?;
            let client = Client::new(resolved)?;
            let (from, to) = (window.from / 1000, window.to / 1000);
            let data = if table {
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
                            ("step", window.step.to_string()),
                        ],
                    )
                    .await?
            };
            Ok(Ran {
                series: parse_data(&data, index, q.legend.as_deref()),
                tables: Vec::new(),
            })
        }
        SourceKind::Postgres { .. } => {
            if let Some(t) = ds_type.filter(|t| !crate::grafana::speaks_postgres(t)) {
                return Err(cannot_run(&resolved.source, t));
            }
            let sql = crate::metrics_vars::interpolate(&q.expr, variables, Dialect::Sql, window.step);
            let sql = put_builtins(&sql, window);
            let expanded = crate::metrics_sql::expand_macros(&sql, window)?;
            check_filled(&expanded.sql)?;
            let mut answer = crate::metrics_sql::run(project_id, resolved, &expanded.sql).await?;
            answer.query = index;
            Ok(shape(vec![answer], q, table, window, expanded.fill))
        }
        SourceKind::Grafana { .. } => {
            let grafana = run
                .grafana
                .as_ref()
                .filter(|g| !g.uid.is_empty())
                .ok_or("Pick the Grafana data source this panel reads: Data sources, at the top of the page.")?;
            let dialect = crate::metrics_vars::dialect_of(grafana.kind.as_deref().or(ds_type));
            let text = crate::metrics_vars::interpolate(&q.expr, variables, dialect, window.step);
            let text = put_times(&text, window);
            let mut tables = crate::grafana_proxy::query(resolved, grafana, q, &text, window, table).await?;
            for t in &mut tables {
                t.query = index;
            }
            Ok(shape(tables, q, table, window, None))
        }
    }
}

/// A block's series (or tables): its queries over the last `range`, or now (`instant`, for a table), each on its
/// source, side by side; the page's variables put in.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn metrics_query(
    store: State<'_, Store>,
    project_id: String,
    queries: Vec<RunQuery>,
    range: Option<String>,
    instant: bool,
    points: Option<u32>,
    variables: Option<Vec<Variable>>,
) -> Result<Answer> {
    let window = Window::last(range.as_deref(), points)?;
    let variables = variables.unwrap_or_default();
    let mut answer = Answer {
        series: Vec::new(),
        tables: Vec::new(),
        errors: Vec::new(),
        from: window.from,
        to: window.to,
        step: window.step,
    };
    let count = queries.len();
    // Side by side: a slow query does not hold the others.
    let handles: Vec<_> = queries
        .into_iter()
        .enumerate()
        .map(|(i, run)| {
            let resolved = crate::datasources::resolve(&store, &project_id, run.source.as_deref());
            let project_id = project_id.clone();
            let variables = variables.clone();
            tauri::async_runtime::spawn(async move {
                let resolved = resolved?;
                run_query(&project_id, &resolved, &run, &window, &variables, instant, i).await
            })
        })
        .collect();
    for (i, handle) in handles.into_iter().enumerate() {
        match handle.await.map_err(|e| e.to_string()).and_then(|r| r) {
            Ok(ran) => {
                answer.series.extend(ran.series);
                answer.tables.extend(ran.tables);
            }
            Err(e) => answer
                .errors
                .push(if count > 1 { format!("Query {}: {e}", i + 1) } else { e }),
        }
    }
    Ok(answer)
}

/// A query variable's choices: its query run on its source (SQL's first column or `__text`/`__value`; Prometheus'
/// `label_values`, `query_result`, `metrics`), filtered by its regex.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn metrics_variable_options(
    store: State<'_, Store>,
    project_id: String,
    source: Option<String>,
    grafana: Option<GrafanaRef>,
    ds_type: Option<String>,
    query: String,
    regex: Option<String>,
    variables: Option<Vec<Variable>>,
    range: Option<String>,
) -> Result<Vec<crate::metrics_vars::VarOption>> {
    let resolved = crate::datasources::resolve(&store, &project_id, source.as_deref())?;
    let window = Window::last(range.as_deref(), Some(240))?;
    let variables = variables.unwrap_or_default();
    let values = variable_values(&project_id, &resolved, grafana, ds_type, &query, &variables, &window).await?;
    crate::metrics_vars::options_from(values, regex.as_deref())
}

/// The (text, value) pairs of a table: `__text` and `__value` when it has them, else its first column's values.
pub fn table_values(table: &Table) -> Vec<(String, String)> {
    let at = |name: &str| table.columns.iter().position(|c| c.name == name);
    let text = |v: &Value| match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    let (t, v) = match (at("__text"), at("__value")) {
        (Some(t), Some(v)) => (t, v),
        (Some(t), None) => (t, t),
        (None, Some(v)) => (v, v),
        (None, None) => (0, 0),
    };
    table
        .rows
        .iter()
        .filter_map(|row| Some((text(row.get(t)?), text(row.get(v)?))))
        .filter(|(_, v)| !v.is_empty())
        .collect()
}

/// A label's name as a URL's path takes it: letters, digits and `_`, so a query can't send the request elsewhere.
pub fn label_name(name: &str) -> Result<&str> {
    let name = name.trim();
    let fine = name
        .as_bytes()
        .first()
        .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if fine {
        Ok(name)
    } else {
        Err(format!("“{name}” is not a label's name: letters, digits and _."))
    }
}

/// A Prometheus variable query's function: `label_values(selector, label)`, `query_result(expr)`, `metrics(regex)`.
pub fn prom_variable_query(query: &str) -> Result<(&'static str, Vec<String>)> {
    let query = query.trim();
    let inside = |name: &str| {
        query
            .strip_prefix(name)
            .map(str::trim_start)
            .and_then(|rest| rest.strip_prefix('('))
            .and_then(|rest| rest.trim_end().strip_suffix(')'))
    };
    if let Some(args) = inside("label_values") {
        // The label is after the selector's last top-level comma.
        let mut depth = 0i32;
        let mut cut = None;
        for (i, c) in args.char_indices() {
            match c {
                '{' | '(' | '[' => depth += 1,
                '}' | ')' | ']' => depth -= 1,
                ',' if depth == 0 => cut = Some(i),
                _ => {}
            }
        }
        return Ok(match cut {
            Some(i) => (
                "label_values",
                vec![args[i + 1..].trim().to_owned(), args[..i].trim().to_owned()],
            ),
            None => ("label_values", vec![args.trim().to_owned()]),
        });
    }
    if let Some(expr) = inside("query_result") {
        return Ok(("query_result", vec![expr.trim().to_owned()]));
    }
    if let Some(re) = inside("metrics") {
        return Ok(("metrics", vec![re.trim().to_owned()]));
    }
    Err("A Prometheus variable reads label_values(…), query_result(…) or metrics(…).".into())
}

/// A query variable's (text, value) pairs from its source.
pub async fn variable_values(
    project_id: &str,
    resolved: &Resolved,
    grafana: Option<GrafanaRef>,
    ds_type: Option<String>,
    query: &str,
    variables: &[Variable],
    window: &Window,
) -> Result<Vec<(String, String)>> {
    let pair = |v: String| (v.clone(), v);
    match &resolved.source.kind {
        SourceKind::Prometheus { .. } => {
            let query = crate::metrics_vars::interpolate(query, variables, Dialect::Prom, window.step);
            let query = fill_builtins(&query, window)?;
            let client = Client::new(resolved)?;
            let (from, to) = ((window.from / 1000).to_string(), (window.to / 1000).to_string());
            let (function, args) = prom_variable_query(&query)?;
            let strings = |data: Value| -> Vec<String> {
                data.as_array()
                    .map(|l| l.iter().filter_map(Value::as_str).map(str::to_owned).collect())
                    .unwrap_or_default()
            };
            match function {
                "label_values" => {
                    let mut params = vec![("start", from), ("end", to)];
                    if let Some(selector) = args.get(1) {
                        params.push(("match[]", selector.clone()));
                    }
                    let data = client
                        .call(&format!("label/{}/values", label_name(&args[0])?), &params)
                        .await?;
                    Ok(strings(data).into_iter().map(pair).collect())
                }
                "metrics" => {
                    let re = regex::Regex::new(&args[0]).map_err(|e| e.to_string())?;
                    let data = client.call("label/__name__/values", &[]).await?;
                    Ok(strings(data).into_iter().filter(|m| re.is_match(m)).map(pair).collect())
                }
                _ => {
                    let data = client
                        .call("query", &[("query", args[0].clone()), ("time", to)])
                        .await?;
                    Ok(parse_data(&data, 0, None)
                        .into_iter()
                        .map(|s| {
                            let value = s
                                .points
                                .first()
                                .and_then(|p| p.1)
                                .map(|v| v.to_string())
                                .unwrap_or_default();
                            pair(format!("{} {value}", s.name))
                        })
                        .collect())
                }
            }
        }
        SourceKind::Postgres { .. } => {
            let sql = crate::metrics_vars::interpolate(query, variables, Dialect::Sql, window.step);
            let sql = put_builtins(&sql, window);
            let expanded = crate::metrics_sql::expand_macros(&sql, window)?;
            check_filled(&expanded.sql)?;
            let table = crate::metrics_sql::run(project_id, resolved, &expanded.sql).await?;
            Ok(table_values(&table))
        }
        SourceKind::Grafana { .. } => {
            let grafana = grafana
                .filter(|g| !g.uid.is_empty())
                .ok_or("Pick the Grafana data source this variable reads: Data sources, at the top of the page.")?;
            let kind = grafana.kind.clone().or(ds_type);
            let dialect = crate::metrics_vars::dialect_of(kind.as_deref());
            let text = crate::metrics_vars::interpolate(query, variables, dialect, window.step);
            let text = put_times(&text, window);
            crate::grafana_proxy::variable_values(resolved, &grafana, &text, window).await
        }
    }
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
        let at = |range: u64, step: u64| Window {
            from: 1_797_400_000_000 - i64::try_from(range).unwrap() * 1000,
            to: 1_797_400_000_000,
            range,
            step,
            points: 240,
        };
        let expr = "sum(rate(http_requests_total{job=\"api\"}[$__rate_interval])) / ${__range_s}";
        assert_eq!(
            fill_builtins(expr, &at(21_600, 90)).unwrap(),
            "sum(rate(http_requests_total{job=\"api\"}[105s])) / 21600"
        );
        assert_eq!(
            fill_builtins("increase(x[$__range])", &at(3_600, 15)).unwrap(),
            "increase(x[1h])"
        );
        assert_eq!(
            fill_builtins("rate(x[$__interval])", &at(3_600, 60)).unwrap(),
            "rate(x[1m])"
        );
        assert_eq!(
            fill_builtins("$__interval_ms $__interval [[__interval]]", &at(3_600, 60)).unwrap(),
            "60000 1m 1m"
        );
        let unknown = fill_builtins("up{cluster=\"$cluster\"}", &at(3_600, 15)).unwrap_err();
        assert!(unknown.contains("$cluster"), "{unknown}");
        // A regex's end anchor is not a variable.
        assert!(fill_builtins("up{job=~\"api$\"}", &at(3_600, 15)).is_ok());
        // The window's ends, as Grafana writes them.
        let w = at(3_600, 15);
        assert_eq!(
            fill_builtins("$__from ${__to} [[__from]]", &w).unwrap(),
            "1797396400000 1797400000000 1797396400000"
        );
        assert_eq!(
            fill_builtins("'${__from:date}' '${__to:date:iso}' ${__to:date:seconds}", &w).unwrap(),
            "'2026-12-16T04:46:40.000Z' '2026-12-16T05:46:40.000Z' 1797400000"
        );
        assert_eq!(
            fill_builtins("${__from:date:YYYY-MM-DD HH:mm} ${__to:date:[week] D/M/YY}", &w).unwrap(),
            "2026-12-16 04:46 week 16/12/26"
        );
        // Only the ends through Grafana: its server fills the rest.
        assert_eq!(
            put_times("$__timeFilter(t) AND x > $__from GROUP BY $__interval", &w),
            "$__timeFilter(t) AND x > 1797396400000 GROUP BY $__interval"
        );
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
                key: Some("expr".into()),
                ..MetricQuery::default()
            },
            MetricQuery::default(),
        ];
        clean_queries(&mut queries).unwrap();
        assert_eq!(
            queries,
            vec![MetricQuery {
                expr: "up".into(),
                ..MetricQuery::default()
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

    fn table(columns: &[(&str, ColumnKind)], rows: Vec<Vec<Value>>) -> Table {
        Table {
            query: 0,
            name: None,
            columns: columns.iter().map(|(n, k)| Column::new(*n, *k)).collect(),
            rows,
            truncated: false,
        }
    }

    #[test]
    fn makes_series_of_long_tables() {
        // Delta per collection: time, metric, value, one series a collection.
        let long = table(
            &[
                ("time", ColumnKind::Time),
                ("metric", ColumnKind::String),
                ("value", ColumnKind::Number),
            ],
            vec![
                vec![json!(1_000), json!("S2_MSIL1C"), json!(0)],
                vec![json!(1_000), json!("S1_GRD"), json!(-3)],
                vec![json!(2_000), json!("S2_MSIL1C"), json!(2)],
                vec![json!(2_000), json!("S1_GRD"), Value::Null],
            ],
        );
        let series = table_to_series(&long, None, 9_000);
        assert_eq!(
            series.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["S2_MSIL1C", "S1_GRD"]
        );
        assert_eq!(series[1].points, vec![(1_000, Some(-3.0)), (2_000, None)]);
        // INGEST job duration: wide, a series a value column; a time column in epoch seconds from $__timeGroup.
        let wide = table(
            &[
                ("time", ColumnKind::Number),
                ("mean", ColumnKind::Number),
                ("p95", ColumnKind::Number),
            ],
            vec![vec![json!(1_797_415_200), json!(41.5), json!(88)]],
        );
        let series = table_to_series(&wide, None, 0);
        assert_eq!(
            series.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            ["mean", "p95"]
        );
        assert_eq!(series[0].points, vec![(1_797_415_200_000, Some(41.5))]);
        // A metric column and two values: "metric value"; a legend reads the labels and the metric.
        let both = table(
            &[
                ("time", ColumnKind::Time),
                ("metric", ColumnKind::String),
                ("ok", ColumnKind::Number),
                ("ko", ColumnKind::Number),
            ],
            vec![vec![json!(1_000), json!("INGEST"), json!(5), json!(1)]],
        );
        let names: Vec<String> = table_to_series(&both, None, 0).into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["INGEST ok", "INGEST ko"]);
        let named = table_to_series(&both, Some("{{metric}} ({{__field}})"), 0);
        assert_eq!(named[1].name, "INGEST (ko)");
        // Text columns other than metric are labels.
        let labelled = table(
            &[
                ("time", ColumnKind::Time),
                ("chain", ColumnKind::String),
                ("count", ColumnKind::Number),
            ],
            vec![
                vec![json!(1_000), json!("INGEST"), json!(5)],
                vec![json!(1_000), json!("ARCHIVE"), json!(2)],
            ],
        );
        let series = table_to_series(&labelled, None, 0);
        assert_eq!(series[1].name, "ARCHIVE");
        assert_eq!(series[1].labels.get("chain").map(String::as_str), Some("ARCHIVE"));
        // No time column: each value column's rows at `to`, for a stat; no number at all: no series.
        let stat = table(&[("items", ColumnKind::Number)], vec![vec![json!(48_213)]]);
        assert_eq!(
            table_to_series(&stat, None, 9_000)[0].points,
            vec![(9_000, Some(48_213.0))]
        );
        let text = table(&[("conform", ColumnKind::String)], vec![vec![json!("12 / 15")]]);
        assert!(table_to_series(&text, None, 9_000).is_empty());
    }

    #[test]
    fn fills_the_empty_buckets() {
        let mut series = vec![Series {
            name: "succeeded".into(),
            query: 0,
            labels: BTreeMap::new(),
            points: vec![(300_000, Some(4.0)), (900_000, Some(2.0))],
        }];
        let spec = FillSpec {
            interval_ms: 300_000,
            fill: Fill::Value(0.0),
        };
        fill_series(&mut series, spec, 250_000, 1_200_000);
        assert_eq!(
            series[0].points,
            vec![
                (0, Some(0.0)),
                (300_000, Some(4.0)),
                (600_000, Some(0.0)),
                (900_000, Some(2.0)),
                (1_200_000, Some(0.0))
            ]
        );
        let mut previous = vec![Series {
            points: vec![(300_000, Some(4.0))],
            ..series[0].clone()
        }];
        fill_series(
            &mut previous,
            FillSpec {
                interval_ms: 300_000,
                fill: Fill::Previous,
            },
            300_000,
            900_000,
        );
        assert_eq!(
            previous[0].points,
            vec![(300_000, Some(4.0)), (600_000, Some(4.0)), (900_000, Some(4.0))]
        );
    }

    #[test]
    fn reads_prometheus_variable_queries() {
        assert_eq!(
            prom_variable_query("label_values(kube_pod_info{cluster=\"$cluster\", ns=~\"a|b\"}, pod)").unwrap(),
            (
                "label_values",
                vec![
                    "pod".to_owned(),
                    "kube_pod_info{cluster=\"$cluster\", ns=~\"a|b\"}".to_owned()
                ]
            )
        );
        assert_eq!(prom_variable_query("label_values(job)").unwrap().1, ["job"]);
        assert_eq!(prom_variable_query("query_result(up == 0)").unwrap().0, "query_result");
        assert!(prom_variable_query("SELECT 1").is_err());
        assert_eq!(label_name(" pod ").unwrap(), "pod");
        assert!(label_name("../../api/admin").is_err());
        assert!(label_name("job?x=1").is_err());
        assert!(
            check_filled("SELECT $collection")
                .unwrap_err()
                .contains("page's variables")
        );
        assert!(check_filled("SELECT 1").is_ok());
    }
}
