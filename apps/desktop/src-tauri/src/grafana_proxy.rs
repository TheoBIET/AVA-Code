//! A Grafana instance as a data source: its own data sources listed (`/api/datasources`) and queried through
//! `/api/ds/query`, with a service account's token, so a page reads whatever Grafana reads (PostgreSQL, MySQL, Loki,
//! Elasticsearch, Prometheus…) with Grafana's own credentials. AVA puts the page's variables in before it sends a
//! query (that API does not know a dashboard's variables); Grafana's SQL data sources put their `$__` macros in
//! themselves. The frames that come back are AVA's tables.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::datasources::{Resolved, SourceKind};
use crate::metrics::{Column, ColumnKind, GrafanaRef, MetricQuery, Table, Window};

type Result<T> = std::result::Result<T, String>;

const MAX_FRAMES: usize = 200;
const MAX_ROWS: usize = 5_000;

/// One of Grafana's data sources.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrafanaDatasource {
    pub uid: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub is_default: bool,
}

struct Api {
    base: String,
    token: String,
    http: reqwest::Client,
}

impl Api {
    fn new(resolved: &Resolved) -> Result<Self> {
        let SourceKind::Grafana { url } = &resolved.source.kind else {
            return Err(format!("{} is not a Grafana source.", resolved.source.name));
        };
        let token = resolved
            .secret
            .clone()
            .ok_or("Paste a service account's token for Grafana in Settings › Data sources.")?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            base: url.trim_end_matches('/').to_owned(),
            token,
            http,
        })
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<Value> {
        let response = request
            .bearer_auth(&self.token)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("Could not reach Grafana: {e}"))?;
        let status = response.status();
        let text = response.text().await.map_err(|e| e.to_string())?;
        if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
            return Err(format!(
                "Grafana refused AVA ({status}): check the service account's token and its role (Viewer at least)."
            ));
        }
        let value: Value = serde_json::from_str(&text).map_err(|_| {
            let head: String = text.chars().take(160).collect();
            format!("Grafana did not answer with JSON ({status}): {head}")
        })?;
        // /api/ds/query answers 400 or 500 with each query's own error inside: the caller reads them.
        if !status.is_success() && value.get("results").is_none() {
            let message = value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("it gave no reason");
            return Err(format!("Grafana answered {status}: {message}"));
        }
        Ok(value)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.send(self.http.get(format!("{}{path}", self.base))).await
    }

    async fn post(&self, path: &str, body: &Value) -> Result<Value> {
        self.send(self.http.post(format!("{}{path}", self.base)).json(body))
            .await
    }
}

/// Grafana's data sources: `/api/datasources` takes an admin's (or `datasources:read`) token, so a Viewer's reads
/// them from the settings Grafana gives its own pages.
pub async fn datasources(resolved: &Resolved) -> Result<Vec<GrafanaDatasource>> {
    let api = Api::new(resolved)?;
    match api.get("/api/datasources").await {
        Ok(list) => Ok(read_datasources(&list)),
        Err(e) => match api.get("/api/frontend/settings").await {
            Ok(settings) => Ok(read_frontend_datasources(&settings)),
            Err(_) => Err(e),
        },
    }
}

/// The data sources of `/api/frontend/settings`: an object by name, Grafana's own (`-- Grafana --`…) left out.
pub fn read_frontend_datasources(settings: &Value) -> Vec<GrafanaDatasource> {
    let mut list: Vec<GrafanaDatasource> = settings
        .get("datasources")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(name, d)| {
            let uid = d.get("uid")?.as_str()?.to_owned();
            let kind = d.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
            if kind == "datasource" || kind == "__expr__" || name.starts_with("-- ") {
                return None;
            }
            Some(GrafanaDatasource {
                uid,
                name: d.get("name").and_then(Value::as_str).unwrap_or(name).to_owned(),
                kind,
                is_default: d.get("isDefault").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect();
    list.sort_by(|a, b| a.name.cmp(&b.name));
    list
}

pub fn read_datasources(list: &Value) -> Vec<GrafanaDatasource> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| {
            Some(GrafanaDatasource {
                uid: d.get("uid")?.as_str()?.to_owned(),
                name: d.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
                kind: d.get("type").and_then(Value::as_str).unwrap_or_default().to_owned(),
                is_default: d.get("isDefault").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

/// The target Grafana runs: the query's own keys, its text under its key, its data source and the window's step.
pub fn target_of(grafana: &GrafanaRef, query: &MetricQuery, text: &str, window: &Window, table: bool) -> Value {
    let mut target: Map<String, Value> = query.target.clone().unwrap_or_default();
    let kind = grafana.kind.clone().unwrap_or_default();
    let key = query.key.clone().unwrap_or_else(|| {
        if crate::grafana::speaks_sql(&kind) {
            "rawSql".into()
        } else {
            "expr".into()
        }
    });
    target.insert(key.clone(), json!(text));
    if key == "rawSql" {
        target.insert("rawQuery".into(), json!(true));
        target.entry("editorMode").or_insert(json!("code"));
    }
    target.insert(
        "refId".into(),
        json!(query.ref_id.clone().unwrap_or_else(|| "A".into())),
    );
    let mut datasource = json!({ "uid": grafana.uid });
    if let Some(kind) = &grafana.kind {
        datasource["type"] = json!(kind);
    }
    target.insert("datasource".into(), datasource);
    target.insert("intervalMs".into(), json!(window.step * 1000));
    target.insert("maxDataPoints".into(), json!(window.points));
    if let Some(format) = &query.format {
        target.insert("format".into(), json!(format));
    } else if table && crate::grafana::speaks_sql(&kind) {
        target.insert("format".into(), json!("table"));
    }
    if table && crate::grafana::speaks_promql(&kind) {
        target.insert("instant".into(), json!(true));
        target.insert("range".into(), json!(false));
    }
    Value::Object(target)
}

/// A frame's fields as a table: columns by type, rows from the columns' values.
pub fn frame_table(frame: &Value) -> Option<Table> {
    let fields = frame.pointer("/schema/fields")?.as_array()?;
    let values = frame.pointer("/data/values").and_then(Value::as_array);
    let columns: Vec<Column> = fields
        .iter()
        .map(|f| {
            let kind = match f.get("type").and_then(Value::as_str).unwrap_or_default() {
                "time" => ColumnKind::Time,
                "number" => ColumnKind::Number,
                "boolean" => ColumnKind::Bool,
                _ => ColumnKind::String,
            };
            let labels: BTreeMap<String, String> = f
                .get("labels")
                .and_then(Value::as_object)
                .map(|m| {
                    m.iter()
                        .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                        .collect()
                })
                .unwrap_or_default();
            let display = f
                .pointer("/config/displayNameFromDS")
                .or_else(|| f.pointer("/config/displayName"))
                .and_then(Value::as_str)
                .filter(|d| !d.is_empty())
                .map(str::to_owned);
            Column {
                name: f.get("name").and_then(Value::as_str).unwrap_or("Value").to_owned(),
                kind,
                labels,
                display,
            }
        })
        .collect();
    let len = values
        .and_then(|v| v.first())
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let rows: Vec<Vec<Value>> = (0..len.min(MAX_ROWS))
        .map(|r| {
            (0..columns.len())
                .map(|c| {
                    let v = values
                        .and_then(|v| v.get(c))
                        .and_then(|col| col.get(r))
                        .cloned()
                        .unwrap_or(Value::Null);
                    match (&columns[c].kind, v) {
                        (ColumnKind::String, v @ (Value::Object(_) | Value::Array(_))) => json!(v.to_string()),
                        (_, v) => v,
                    }
                })
                .collect()
        })
        .collect();
    Some(Table {
        query: 0,
        name: frame
            .pointer("/schema/name")
            .and_then(Value::as_str)
            .filter(|n| !n.is_empty())
            .map(str::to_owned),
        columns,
        rows,
        truncated: len > MAX_ROWS,
    })
}

/// A `/api/ds/query` answer's tables for `ref_id`, or its error.
pub fn read_answer(answer: &Value, ref_id: &str) -> Result<Vec<Table>> {
    let result = answer.pointer(&format!("/results/{ref_id}")).ok_or_else(|| {
        answer
            .get("message")
            .and_then(Value::as_str)
            .map_or_else(|| "Grafana gave no answer for the query.".to_owned(), str::to_owned)
    })?;
    if let Some(error) = result.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()) {
        return Err(error.to_owned());
    }
    Ok(result
        .get("frames")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(MAX_FRAMES)
        .filter_map(frame_table)
        .collect())
}

/// Runs a query on one of Grafana's data sources, over the window.
pub async fn query(
    resolved: &Resolved,
    grafana: &GrafanaRef,
    query: &MetricQuery,
    text: &str,
    window: &Window,
    table: bool,
) -> Result<Vec<Table>> {
    let api = Api::new(resolved)?;
    let target = target_of(grafana, query, text, window, table);
    let ref_id = target.get("refId").and_then(Value::as_str).unwrap_or("A").to_owned();
    let body = json!({
        "from": window.from.to_string(),
        "to": window.to.to_string(),
        "queries": [target],
    });
    let answer = api.post("/api/ds/query", &body).await?;
    read_answer(&answer, &ref_id)
}

/// A variable's values through Grafana: SQL as a table's first column, Prometheus' functions through its resource API.
pub async fn variable_values(
    resolved: &Resolved,
    grafana: &GrafanaRef,
    text: &str,
    window: &Window,
) -> Result<Vec<(String, String)>> {
    let kind = grafana.kind.clone().unwrap_or_default();
    if crate::grafana::speaks_promql(&kind) && !kind.is_empty() {
        let api = Api::new(resolved)?;
        let text = crate::metrics::fill_builtins(text, window.range, window.step)?;
        let (function, args) = crate::metrics::prom_variable_query(&text)?;
        // Grafana's uids are letters, digits, `-` and `_`: a page's can't send the token's request elsewhere.
        if grafana.uid.is_empty()
            || !grafana
                .uid
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err(format!("“{}” is not a Grafana data source's uid.", grafana.uid));
        }
        let resource = format!("/api/datasources/uid/{}/resources/api/v1", grafana.uid);
        let strings = |v: Value| -> Vec<(String, String)> {
            v.get("data")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(|s| (s.to_owned(), s.to_owned()))
                .collect()
        };
        let mut url = reqwest::Url::parse("http://x/").map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("start", &(window.from / 1000).to_string())
            .append_pair("end", &(window.to / 1000).to_string());
        match function {
            "label_values" => {
                if let Some(selector) = args.get(1) {
                    url.query_pairs_mut().append_pair("match[]", selector);
                }
                let path = format!(
                    "{resource}/label/{}/values?{}",
                    crate::metrics::label_name(&args[0])?,
                    url.query().unwrap_or_default()
                );
                return Ok(strings(api.get(&path).await?));
            }
            "metrics" => {
                let re = regex::Regex::new(&args[0]).map_err(|e| e.to_string())?;
                let path = format!("{resource}/label/__name__/values?{}", url.query().unwrap_or_default());
                return Ok(strings(api.get(&path).await?)
                    .into_iter()
                    .filter(|(v, _)| re.is_match(v))
                    .collect());
            }
            _ => {
                let q = MetricQuery {
                    expr: args[0].clone(),
                    ..MetricQuery::default()
                };
                let tables = query(resolved, grafana, &q, &args[0], window, true).await?;
                return Ok(tables
                    .iter()
                    .flat_map(|t| crate::metrics::table_to_series(t, None, window.to))
                    .map(|s| {
                        let v = s
                            .points
                            .last()
                            .and_then(|p| p.1)
                            .map(|v| v.to_string())
                            .unwrap_or_default();
                        let text = format!("{} {v}", s.name);
                        (text.clone(), text)
                    })
                    .collect());
            }
        }
    }
    let q = MetricQuery {
        expr: text.to_owned(),
        format: Some("table".into()),
        ..MetricQuery::default()
    };
    let tables = query(resolved, grafana, &q, text, window, true).await?;
    Ok(tables.first().map(crate::metrics::table_values).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window() -> Window {
        Window {
            from: 1_797_415_200_000,
            to: 1_797_436_800_000,
            range: 21_600,
            step: 300,
            points: 72,
        }
    }

    #[test]
    fn sends_a_panels_target_as_grafana_wants_it() {
        let grafana = GrafanaRef {
            uid: "P44368ADAD746BC27".into(),
            kind: Some("grafana-postgresql-datasource".into()),
        };
        let query = MetricQuery {
            expr: "SELECT 1".into(),
            ref_id: Some("B".into()),
            key: Some("rawSql".into()),
            format: Some("time_series".into()),
            target: Some(
                json!({ "editorMode": "code", "sql": { "columns": [] } })
                    .as_object()
                    .cloned()
                    .unwrap(),
            ),
            ..MetricQuery::default()
        };
        let target = target_of(
            &grafana,
            &query,
            "SELECT count(*) FROM job WHERE collection IN ('S1')",
            &window(),
            false,
        );
        assert_eq!(
            target["rawSql"],
            json!("SELECT count(*) FROM job WHERE collection IN ('S1')")
        );
        assert_eq!(target["rawQuery"], json!(true));
        assert_eq!(target["refId"], json!("B"));
        assert_eq!(target["format"], json!("time_series"));
        assert_eq!(target["datasource"]["uid"], json!("P44368ADAD746BC27"));
        assert_eq!(target["intervalMs"], json!(300_000));
        assert_eq!(target["maxDataPoints"], json!(72));
        assert!(target.get("sql").is_some(), "the target's own keys go along");
        let prom = GrafanaRef {
            uid: "prom".into(),
            kind: Some("prometheus".into()),
        };
        let target = target_of(&prom, &MetricQuery::default(), "up", &window(), true);
        assert_eq!(target["expr"], json!("up"));
        assert_eq!(target["instant"], json!(true));
    }

    #[test]
    fn reads_grafanas_frames() {
        let answer = json!({ "results": {
            "A": { "status": 200, "frames": [
                { "schema": { "refId": "A", "fields": [
                    { "name": "time", "type": "time" },
                    { "name": "succeeded", "type": "number" }
                ]}, "data": { "values": [[1_797_415_200_000i64, 1_797_415_500_000i64], [12, 15]] } },
                { "schema": { "fields": [
                    { "name": "Time", "type": "time" },
                    { "name": "Value", "type": "number", "labels": { "job": "api" },
                      "config": { "displayNameFromDS": "api requests" } }
                ]}, "data": { "values": [[1_797_415_200_000i64], [3.5]] } }
            ]},
            "B": { "status": 400, "error": "pq: relation \"jobs\" does not exist" }
        }});
        let tables = read_answer(&answer, "A").unwrap();
        assert_eq!(tables.len(), 2);
        assert_eq!(tables[0].columns[0].kind, ColumnKind::Time);
        assert_eq!(tables[0].rows[1], vec![json!(1_797_415_500_000i64), json!(15)]);
        let series = crate::metrics::table_to_series(&tables[1], None, 0);
        assert_eq!(series[0].name, "api requests");
        assert_eq!(series[0].labels.get("job").map(String::as_str), Some("api"));
        assert_eq!(
            read_answer(&answer, "B").unwrap_err(),
            "pq: relation \"jobs\" does not exist"
        );
        assert!(read_answer(&answer, "C").is_err());
        let list = read_datasources(&json!([
            { "uid": "pg1", "name": "archive", "type": "grafana-postgresql-datasource", "isDefault": true },
            { "name": "no uid" }
        ]));
        assert_eq!(list.len(), 1);
        assert!(list[0].is_default);
        // A Viewer's token: the data sources of Grafana's frontend settings.
        let list = read_frontend_datasources(&json!({ "datasources": {
            "-- Grafana --": { "uid": "grafana", "type": "datasource", "name": "-- Grafana --" },
            "Archive": { "uid": "P1809F7CD0C75ACF3", "type": "grafana-postgresql-datasource", "name": "Archive" },
            "Prometheus": { "uid": "prom", "type": "prometheus", "name": "Prometheus", "isDefault": true },
            "Expression": { "uid": "__expr__", "type": "__expr__", "name": "Expression" }
        }}));
        assert_eq!(
            list.iter().map(|d| d.uid.as_str()).collect::<Vec<_>>(),
            ["P1809F7CD0C75ACF3", "prom"]
        );
        assert!(list[1].is_default);
    }
}
