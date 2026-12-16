//! Grafana dashboards into AVA's pages, and a page's monitoring blocks back out: a dashboard's JSON (its file, as
//! Grafana exports it, or the API's `{ dashboard, meta }`) becomes a page's YAML. Panels become blocks (time series,
//! stat, gauge, table, text, rows as headings; the others a note that says what they were), `gridPos` the page's grid,
//! targets the blocks' queries as written (PromQL, SQL, any language a Grafana source runs), the dashboard's variables
//! the page's (pickers at its top), its time and refresh the page's. Each data source the dashboard names is mapped
//! once to one of the project's sources (a Grafana source when the project has one, else one of the same type); the
//! map is kept on the page, and importing the same dashboard again updates the page, its map kept.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::State;

use crate::datasources::{DataSource, SourceKind};
use crate::metrics::{self, FieldOverride, MetricQuery, Threshold};
use crate::metrics_vars::{VarOption, Variable};
use crate::pages::{self, GrafanaOrigin, Page, PageDoc, PageSource};
use crate::profile::{Block, Origin};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Grafana's grid is 24 columns of cells about 38 px high; a page's is 6 columns of rows about 160 px high.
const GRAFANA_COLUMNS: f64 = 24.0;
const GRAFANA_ROW: f64 = 38.0;
const PAGE_ROW: f64 = 160.0;
const MAX_BLOCKS: usize = 80;
/// The page's name for the data source of panels that name none: the dashboard's default.
pub const DEFAULT_DS: &str = "default";

/// A dashboard imported: the page, its YAML, and what did not come across as it was.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub doc: PageDoc,
    pub yaml: String,
    /// The dashboard's panels, rows included.
    pub panels: usize,
    /// One line for each thing that changed on the way: a panel AVA does not draw, an override left out…
    pub notes: Vec<String>,
    /// The page this dashboard was imported as before: importing it again updates it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<Existing>,
    /// How many of the panels read each data source of the page's map (its uid).
    pub uses: BTreeMap<String, usize>,
}

/// A page made from the same dashboard before.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Existing {
    pub slug: String,
    pub title: String,
}

// Finding variables.

/// The names of the `$name`, `${name}`, `${name:format}` and `[[name]]` in a text, in order, each once.
pub fn variables_in(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for_each_variable(text, |name, _| {
        if !names.iter().any(|n| n == name) {
            names.push(name.to_owned());
        }
        None
    });
    names
}

/// The text with each variable `fill` gives a value for replaced; the others stay as written.
fn for_each_variable(text: &str, mut fill: impl FnMut(&str, Option<&str>) -> Option<String>) -> String {
    let bytes = text.as_bytes();
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    // A variable's name starts with a letter or `_`: a regex's `${1}` is a capture group, not one.
    let is_name = |name: &str| {
        name.as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
            && name.bytes().all(word)
    };
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        // `${name}` and `${name:format}`.
        if text[i..].starts_with("${")
            && let Some(len) = text[i + 2..].find('}')
        {
            let inner = &text[i + 2..i + 2 + len];
            let (name, format) = inner.split_once(':').map_or((inner, None), |(n, f)| (n, Some(f)));
            if is_name(name) {
                let whole = &text[i..i + 3 + len];
                out.push_str(&fill(name, format).unwrap_or_else(|| whole.to_owned()));
                i += 3 + len;
                continue;
            }
        }
        // `[[name]]` and `[[name:format]]`.
        if text[i..].starts_with("[[")
            && let Some(len) = text[i + 2..].find("]]")
        {
            let inner = &text[i + 2..i + 2 + len];
            let (name, format) = inner.split_once(':').map_or((inner, None), |(n, f)| (n, Some(f)));
            if is_name(name) {
                let whole = &text[i..i + 4 + len];
                out.push_str(&fill(name, format).unwrap_or_else(|| whole.to_owned()));
                i += 4 + len;
                continue;
            }
        }
        // `$name`: a letter or `_` after the `$` (a regex's `$"` or `$|` is not one).
        if bytes[i] == b'$' && bytes.get(i + 1).is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_') {
            let end = (i + 1..bytes.len()).find(|j| !word(bytes[*j])).unwrap_or(bytes.len());
            let name = &text[i + 1..end];
            out.push_str(&fill(name, None).unwrap_or_else(|| text[i..end].to_owned()));
            i = end;
            continue;
        }
        let c = text[i..].chars().next().unwrap_or_default();
        out.push(c);
        i += c.len_utf8().max(1);
    }
    out
}

/// The text with each variable `fill` gives a value for replaced (it gets the name and the format, `${name:format}`);
/// the others stay as written.
pub fn replace_variables(text: &str, fill: impl FnMut(&str, Option<&str>) -> Option<String>) -> String {
    for_each_variable(text, fill)
}

// Data sources.

/// Prometheus and the databases that speak its API.
pub fn speaks_promql(kind: &str) -> bool {
    ["prometheus", "victoria", "mimir", "cortex", "thanos"]
        .iter()
        .any(|k| kind.contains(k))
}

/// PostgreSQL and the databases that speak its SQL (TimescaleDB is one).
pub fn speaks_postgres(kind: &str) -> bool {
    kind == "postgres" || kind.contains("postgresql") || kind.contains("timescale")
}

/// Grafana's SQL data sources: their targets hold `rawSql`, and a variable's values go in as quoted strings.
pub fn speaks_sql(kind: &str) -> bool {
    speaks_postgres(kind)
        || [
            "mysql",
            "mssql",
            "sqlite",
            "clickhouse",
            "bigquery",
            "snowflake",
            "athena",
            "redshift",
            "trino",
        ]
        .iter()
        .any(|k| kind.contains(k))
}

/// What a data source's type is called.
pub fn type_label(kind: &str) -> String {
    let known = [
        ("postgres", "PostgreSQL"),
        ("mysql", "MySQL"),
        ("mssql", "SQL Server"),
        ("prometheus", "Prometheus"),
        ("loki", "Loki"),
        ("elasticsearch", "Elasticsearch"),
        ("influx", "InfluxDB"),
        ("clickhouse", "ClickHouse"),
        ("tempo", "Tempo"),
        ("graphite", "Graphite"),
        ("cloudwatch", "CloudWatch"),
    ];
    known
        .iter()
        .find(|(k, _)| kind.contains(k))
        .map_or_else(|| kind.to_owned(), |(_, label)| (*label).to_owned())
}

/// Whether a project's source can run queries written for a data source of `kind`.
pub fn can_run(source: &DataSource, kind: Option<&str>) -> bool {
    match (&source.kind, kind) {
        (SourceKind::Grafana { .. }, _) => true,
        (_, None) => true,
        (SourceKind::Prometheus { .. }, Some(k)) => speaks_promql(k),
        (SourceKind::Postgres { .. }, Some(k)) => speaks_postgres(k),
    }
}

/// The project's source a data source of the dashboard is mapped to at first: a Grafana source if the project has
/// one (it runs anything Grafana does), else the first of a type that runs its queries.
pub fn default_source(ds: &PageSource, sources: &[DataSource]) -> Option<String> {
    sources
        .iter()
        .find(|s| matches!(s.kind, SourceKind::Grafana { .. }))
        .or_else(|| {
            sources
                .iter()
                .find(|s| ds.kind.is_some() && can_run(s, ds.kind.as_deref()))
        })
        .or_else(|| sources.first().filter(|_| ds.kind.is_none()))
        .map(|s| s.id.clone())
}

/// A data source named by a panel, a target or a variable.
#[derive(Debug, Clone, PartialEq)]
enum Named {
    /// None said: the panel's, or the dashboard's default.
    Inherit,
    /// `-- Mixed --`: each target says its own.
    Mixed,
    /// Grafana's own (`-- Grafana --`, `-- Dashboard --`, expressions): AVA can't run them.
    Builtin(String),
    Source(PageSource),
}

struct Sources {
    /// `${DS_…}` inputs: their plugin and label.
    inputs: HashMap<String, (String, String)>,
    /// Data source variables: their plugin and current value.
    variables: HashMap<String, (String, Option<String>)>,
}

impl Sources {
    fn named(&self, source: Option<&Value>) -> Named {
        let by_name = |text: &str| -> Named {
            let trimmed = text.trim();
            let inner = trimmed
                .trim_start_matches("${")
                .trim_start_matches('$')
                .trim_end_matches('}');
            if let Some((plugin, label)) = self.inputs.get(inner) {
                return Named::Source(PageSource {
                    uid: trimmed.to_owned(),
                    kind: Some(plugin.clone()),
                    name: Some(label.clone()),
                    ..PageSource::default()
                });
            }
            if let Some((plugin, current)) = self.variables.get(inner).filter(|_| trimmed.starts_with('$')) {
                return Named::Source(PageSource {
                    uid: trimmed.to_owned(),
                    kind: Some(plugin.clone()),
                    name: current.clone(),
                    grafana_uid: current.clone(),
                    ..PageSource::default()
                });
            }
            Named::Source(PageSource {
                uid: trimmed.to_owned(),
                name: Some(trimmed.to_owned()),
                ..PageSource::default()
            })
        };
        match source {
            None | Some(Value::Null) => Named::Inherit,
            Some(Value::String(name)) if name.is_empty() || name == "default" => Named::Inherit,
            Some(Value::String(name)) if name == "-- Mixed --" => Named::Mixed,
            Some(Value::String(name)) if name.starts_with("-- ") => Named::Builtin(name.clone()),
            Some(Value::String(name)) => by_name(name),
            Some(Value::Object(map)) => {
                let kind = map.get("type").and_then(Value::as_str).filter(|t| !t.is_empty());
                let uid = map.get("uid").and_then(Value::as_str).unwrap_or_default();
                match (kind, uid) {
                    (_, "-- Mixed --") => Named::Mixed,
                    (Some("datasource"), "grafana" | "-- Grafana --" | "-- Dashboard --") | (_, "__expr__") => {
                        Named::Builtin(uid.to_owned())
                    }
                    (Some("__expr__"), _) => Named::Builtin("__expr__".into()),
                    (_, "") => kind.map_or(Named::Inherit, |k| {
                        Named::Source(PageSource {
                            uid: format!("{DEFAULT_DS}:{k}"),
                            kind: Some(k.to_owned()),
                            ..PageSource::default()
                        })
                    }),
                    (kind, uid) => match by_name(uid) {
                        Named::Source(mut found) => {
                            if found.kind.is_none() {
                                found.kind = kind.map(str::to_owned);
                                found.name = None;
                            }
                            Named::Source(found)
                        }
                        other => other,
                    },
                }
            }
            _ => Named::Inherit,
        }
    }
}

// Variables.

fn strings_of(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::String(v)) => vec![v.clone()],
        Some(Value::Array(list)) => list
            .iter()
            .filter_map(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .collect(),
        Some(Value::Number(n)) => vec![n.to_string()],
        _ => Vec::new(),
    }
}

/// A query variable's query: a string, or the object newer Grafanas keep (`{ query }`, `{ rawSql }`).
fn query_text(query: Option<&Value>) -> Option<String> {
    match query? {
        Value::String(q) => Some(q.clone()),
        Value::Object(map) => ["rawSql", "query", "expr"]
            .iter()
            .find_map(|k| map.get(*k).and_then(Value::as_str))
            .map(str::to_owned),
        _ => None,
    }
    .filter(|q| !q.trim().is_empty())
}

/// The dashboard's variables as the page's; the data source variables and what AVA does not take noted.
fn read_variables(dashboard: &Value, sources: &Sources, map: &mut Mapper, notes: &mut Vec<String>) -> Vec<Variable> {
    let mut out = Vec::new();
    for var in dashboard
        .pointer("/templating/list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = var.get("name").and_then(Value::as_str) else {
            continue;
        };
        let kind = var.get("type").and_then(Value::as_str).unwrap_or("custom");
        if kind == "datasource" {
            continue;
        }
        if !crate::metrics_vars::KINDS.contains(&kind) {
            notes.push(format!("${name} is a Grafana {kind} variable: AVA leaves it out."));
            continue;
        }
        let text = |key: &str| var.get(key).and_then(Value::as_str).map(str::to_owned);
        let mut current = strings_of(var.pointer("/current/value"));
        if kind == "interval" && current.iter().any(|c| c.starts_with("$__auto")) {
            current = vec!["$__auto".into()];
        }
        let options: Vec<VarOption> = var
            .get("options")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|o| {
                let value = strings_of(o.get("value")).into_iter().next()?;
                let text = strings_of(o.get("text"))
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| value.clone());
                Some(VarOption { text, value })
            })
            .filter(|o| o.value != crate::metrics_vars::ALL)
            .collect();
        let datasource = if kind == "query" {
            match sources.named(var.get("datasource")) {
                Named::Source(ds) => Some(map.add(ds)),
                Named::Inherit => Some(map.add_default()),
                _ => None,
            }
        } else {
            None
        };
        out.push(Variable {
            name: name.to_owned(),
            kind: kind.to_owned(),
            label: text("label"),
            query: if kind == "query" {
                query_text(var.get("query")).or_else(|| text("definition"))
            } else {
                query_text(var.get("query"))
            },
            datasource,
            regex: text("regex"),
            multi: var.get("multi").and_then(Value::as_bool).unwrap_or(false),
            include_all: var.get("includeAll").and_then(Value::as_bool).unwrap_or(false),
            all_value: text("allValue").filter(|a| !a.is_empty()),
            current,
            options,
            hide: var.get("hide").and_then(Value::as_u64) == Some(2),
        });
    }
    if let Err(e) = crate::metrics_vars::clean(&mut out) {
        notes.push(format!("The dashboard's variables are left out: {e}"));
        out.clear();
    }
    out
}

/// The page's map of data sources, built as the dashboard names them, each mapped to a project's source.
struct Mapper<'a> {
    list: Vec<PageSource>,
    uses: BTreeMap<String, usize>,
    sources: &'a [DataSource],
    previous: Option<&'a PageDoc>,
    chosen: &'a BTreeMap<String, String>,
}

impl Mapper<'_> {
    /// Adds a data source to the map (once), and gives its uid.
    fn add(&mut self, mut ds: PageSource) -> String {
        if let Some(known) = self.list.iter_mut().find(|d| d.uid == ds.uid) {
            if known.kind.is_none() {
                known.kind = ds.kind;
            }
            return known.uid.clone();
        }
        let before = self
            .previous
            .and_then(|p| p.datasources.iter().find(|d| d.uid == ds.uid));
        ds.source = match self.chosen.get(&ds.uid) {
            Some(id) if id.is_empty() => None,
            Some(id) => Some(id.clone()),
            None => before
                .and_then(|b| b.source.clone())
                .filter(|id| self.sources.iter().any(|s| &s.id == id))
                .or_else(|| default_source(&ds, self.sources)),
        };
        if let Some(b) = before.and_then(|b| b.grafana_uid.clone()) {
            ds.grafana_uid = Some(b);
        }
        let uid = ds.uid.clone();
        self.list.push(ds);
        uid
    }

    fn add_default(&mut self) -> String {
        self.add(PageSource {
            uid: DEFAULT_DS.into(),
            name: Some("The dashboard's default".into()),
            ..PageSource::default()
        })
    }

    fn used(&mut self, uid: &str) {
        *self.uses.entry(uid.to_owned()).or_default() += 1;
    }
}

// Panels.

/// Where a panel sits, as Grafana's `gridPos`.
#[derive(Clone, Copy)]
struct Pos {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn pos_of(panel: &Value) -> Pos {
    let n = |key: &str, default: f64| {
        panel
            .get("gridPos")
            .and_then(|g| g.get(key))
            .and_then(Value::as_f64)
            .unwrap_or(default)
    };
    Pos {
        x: n("x", 0.0),
        y: n("y", 0.0),
        w: n("w", 12.0),
        h: n("h", 8.0),
    }
}

/// The page's grid for the dashboard's panels: the coarsest of 6, 12 or 24 columns their edges all fall on, so that
/// equal panels keep equal widths and a Grafana row of them still fills one row of the page (four stats of 6 are 3
/// each on 12 columns, not 2, 1, 2, 1 on 6).
pub fn grid_of(panels: &[Value]) -> u8 {
    let edges: Vec<f64> = panels
        .iter()
        .filter(|p| p.get("type").and_then(Value::as_str) != Some("row"))
        .flat_map(|p| {
            let pos = pos_of(p);
            [pos.x, pos.w]
        })
        .collect();
    for columns in pages::GRIDS {
        let cell = GRAFANA_COLUMNS / f64::from(columns);
        if edges.iter().all(|e| (e / cell - (e / cell).round()).abs() < 1e-9) {
            return columns;
        }
    }
    pages::GRIDS[pages::GRIDS.len() - 1]
}

/// A panel's size on a page of `columns`: the page's columns its left and right edges fall on (so a Grafana row of
/// panels still fits one row of the page), and its height in the page's rows.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn size_of(pos: Pos, columns: u8) -> (u8, u8) {
    let scale = f64::from(columns) / GRAFANA_COLUMNS;
    let start = (pos.x * scale).round();
    let end = ((pos.x + pos.w) * scale).round();
    let w = (end - start).clamp(1.0, f64::from(columns));
    let h = (pos.h * GRAFANA_ROW / PAGE_ROW).round().clamp(1.0, 3.0);
    (w as u8, h as u8)
}

/// A colour of Grafana's (a name, `dark-red`, `#EAB839`, `rgb(…)`) as one of AVA's threshold colours.
pub fn color_of(color: &str) -> &'static str {
    let c = color.trim().to_lowercase();
    for name in ["red", "orange", "yellow", "green", "blue", "purple"] {
        if c.contains(name) {
            return metrics::COLORS.iter().find(|x| **x == name).copied().unwrap_or("gray");
        }
    }
    let Some((r, g, b)) = rgb_of(&c) else {
        return "gray";
    };
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    if max - min < 0.12 {
        return "gray";
    }
    let d = max - min;
    let mut hue = if (max - r).abs() < f64::EPSILON {
        60.0 * ((g - b) / d)
    } else if (max - g).abs() < f64::EPSILON {
        60.0 * ((b - r) / d + 2.0)
    } else {
        60.0 * ((r - g) / d + 4.0)
    };
    if hue < 0.0 {
        hue += 360.0;
    }
    match hue {
        h if !(15.0..330.0).contains(&h) => "red",
        h if h < 38.0 => "orange",
        h if h < 70.0 => "yellow",
        h if h < 165.0 => "green",
        h if h < 260.0 => "blue",
        _ => "purple",
    }
}

fn rgb_of(c: &str) -> Option<(f64, f64, f64)> {
    if let Some(hex) = c.strip_prefix('#') {
        let hex = if hex.len() == 3 {
            hex.chars().flat_map(|ch| [ch, ch]).collect()
        } else {
            hex.chars().take(6).collect::<String>()
        };
        let n = u32::from_str_radix(&hex, 16).ok()?;
        return Some((
            f64::from((n >> 16) & 0xff) / 255.0,
            f64::from((n >> 8) & 0xff) / 255.0,
            f64::from(n & 0xff) / 255.0,
        ));
    }
    let inner = c.strip_prefix("rgba(").or_else(|| c.strip_prefix("rgb("))?;
    let parts: Vec<f64> = inner
        .trim_end_matches(')')
        .split(',')
        .take(3)
        .filter_map(|p| p.trim().parse().ok())
        .collect();
    (parts.len() == 3).then(|| (parts[0] / 255.0, parts[1] / 255.0, parts[2] / 255.0))
}

/// A field of the panel's defaults (`fieldConfig.defaults`).
fn default_of<'a>(panel: &'a Value, key: &str) -> Option<&'a Value> {
    panel.pointer(&format!("/fieldConfig/defaults/{key}"))
}

/// The panel's thresholds: Grafana's steps (as numbers, a percentage turned into the min…max scale), or an old
/// singlestat's `thresholds: "80,90"` and its three colours.
fn thresholds_of(panel: &Value, min: Option<f64>, max: Option<f64>, notes: &mut Vec<String>) -> Vec<Threshold> {
    let title = panel.get("title").and_then(Value::as_str).unwrap_or("A panel");
    if let Some(steps) = default_of(panel, "thresholds/steps").and_then(Value::as_array) {
        let percent = default_of(panel, "thresholds/mode").and_then(Value::as_str) == Some("percentage");
        if percent && steps.len() > 1 {
            notes.push(format!(
                "“{title}”: its thresholds were percentages, now values between its min and max."
            ));
        }
        let (lo, hi) = (min.unwrap_or(0.0), max.unwrap_or(100.0));
        return steps
            .iter()
            .take(10)
            .map(|step| {
                let value = step.get("value").and_then(Value::as_f64);
                Threshold {
                    value: value.map(|v| if percent { lo + v / 100.0 * (hi - lo) } else { v }),
                    color: color_of(step.get("color").and_then(Value::as_str).unwrap_or("green")).to_owned(),
                }
            })
            .collect();
    }
    // Grafana 6's singlestat.
    let values: Vec<f64> = panel
        .get("thresholds")
        .and_then(Value::as_str)
        .map(|t| t.split(',').filter_map(|v| v.trim().parse().ok()).collect())
        .unwrap_or_default();
    let colors: Vec<&str> = panel
        .get("colors")
        .and_then(Value::as_array)
        .map(|c| c.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if values.is_empty() || colors.len() < values.len() + 1 {
        return Vec::new();
    }
    std::iter::once(None)
        .chain(values.into_iter().map(Some))
        .zip(colors)
        .map(|(value, color)| Threshold {
            value,
            color: color_of(color).to_owned(),
        })
        .collect()
}

/// A Grafana unit as AVA keeps it: its id, `none` and `short` dropped.
fn unit_of(panel: &Value) -> Option<String> {
    default_of(panel, "unit")
        .or_else(|| panel.pointer("/yaxes/0/format"))
        .or_else(|| panel.get("format"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .filter(|u| !u.is_empty() && u != "none" && u != "short")
        // A block's unit is 40 characters at most: a longer custom one is dropped rather than failing the import.
        .filter(|u| u.chars().count() <= 40)
}

/// How a stat sums its series up, from Grafana's first calculation.
fn reduce_of(panel: &Value) -> Option<String> {
    let calc = panel
        .pointer("/options/reduceOptions/calcs/0")
        .or_else(|| panel.get("valueName"))
        .and_then(Value::as_str)?;
    let reduce = match calc {
        "mean" | "avg" => "mean",
        "max" => "max",
        "min" => "min",
        "sum" | "total" => "sum",
        "first" | "firstNotNull" => "first",
        _ => return None,
    };
    Some(reduce.to_owned())
}

/// What a Grafana panel type becomes.
fn kind_of(panel_type: &str) -> Option<&'static str> {
    Some(match panel_type {
        "timeseries" | "graph" | "trend" => "metricSeries",
        "stat" | "singlestat" => "metricStat",
        "gauge" | "bargauge" => "metricGauge",
        "table" | "table-old" => "metricTable",
        "text" => "note",
        "row" => "heading",
        _ => return None,
    })
}

/// The dashboard's window back from now (`now-6h` → `6h`), when it is one.
fn range_of(from: &str, to: &str) -> Option<String> {
    if to.trim() != "now" {
        return None;
    }
    let back = from.trim().strip_prefix("now-")?;
    let back = back.split('/').next().unwrap_or(back);
    let secs = metrics::parse_duration(back)?;
    Some(metrics::window(secs))
}

/// Keys of a Grafana target that AVA keeps elsewhere, or that only Grafana's editors read.
const TARGET_NOISE: [&str; 16] = [
    "refId",
    "datasource",
    "hide",
    "legendFormat",
    "format",
    "rawSql",
    "expr",
    "query",
    "sql",
    "editorMode",
    "rawQuery",
    "exemplar",
    "intervalFactor",
    "table",
    "group",
    "select",
];

/// A target's text and the key Grafana keeps it under; `None` when it has none AVA can send.
fn text_of(target: &Value) -> Option<(String, Option<String>)> {
    for key in ["rawSql", "expr", "query", "target"] {
        if let Some(text) = target.get(key).and_then(Value::as_str).filter(|t| !t.trim().is_empty()) {
            let key = (key != "expr").then(|| key.to_owned());
            return Some((text.trim().to_owned(), key));
        }
    }
    None
}

/// A panel's overrides by name and its table's renamed or hidden columns; the rest noted.
fn fields_of(panel: &Value, label: &str, notes: &mut Vec<String>) -> Vec<FieldOverride> {
    let mut fields: Vec<FieldOverride> = Vec::new();
    let at = |fields: &mut Vec<FieldOverride>, name: &str| -> usize {
        if let Some(i) = fields.iter().position(|f| f.name == name) {
            return i;
        }
        fields.push(FieldOverride {
            name: name.to_owned(),
            ..FieldOverride::default()
        });
        fields.len() - 1
    };
    let mut skipped = Vec::new();
    let mut set: Vec<(usize, &str, &Value)> = Vec::new();
    for o in panel
        .pointer("/fieldConfig/overrides")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let matcher = o.pointer("/matcher/id").and_then(Value::as_str).unwrap_or_default();
        let Some(name) = o
            .pointer("/matcher/options")
            .and_then(Value::as_str)
            .filter(|_| matcher == "byName")
        else {
            skipped.push(matcher.to_owned());
            continue;
        };
        let i = at(&mut fields, name);
        for p in o.get("properties").and_then(Value::as_array).into_iter().flatten() {
            if let (Some(id), Some(value)) = (p.get("id").and_then(Value::as_str), p.get("value")) {
                set.push((i, id, value));
            }
        }
    }
    let mut transformations = Vec::new();
    for t in panel
        .get("transformations")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let id = t.get("id").and_then(Value::as_str).unwrap_or_default();
        if id != "organize" {
            transformations.push(id.to_owned());
            continue;
        }
        for (name, to) in t
            .pointer("/options/renameByName")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if let Some(to) = to.as_str().filter(|v| !v.is_empty()) {
                let i = at(&mut fields, name);
                fields[i].rename = Some(to.to_owned());
            }
        }
        for (name, hidden) in t
            .pointer("/options/excludeByName")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if hidden.as_bool() == Some(true) {
                let i = at(&mut fields, name);
                fields[i].hidden = true;
            }
        }
    }
    for (i, id, value) in set {
        let f = &mut fields[i];
        match id {
            "displayName" | "displayNameFromDS" => f.rename = value.as_str().map(str::to_owned),
            "unit" => f.unit = value.as_str().map(str::to_owned),
            "decimals" => f.decimals = value.as_u64().map(|d| u8::try_from(d.min(10)).unwrap_or(10)),
            "color" => {
                f.color = value
                    .get("fixedColor")
                    .and_then(Value::as_str)
                    .map(|c| color_of(c).to_owned());
            }
            "custom.hidden" => f.hidden = value.as_bool().unwrap_or(false),
            "custom.hideFrom" => f.hidden = value.get("viz").and_then(Value::as_bool).unwrap_or(false),
            _ => {}
        }
    }
    skipped.retain(|m| !m.is_empty());
    skipped.dedup();
    if !skipped.is_empty() {
        notes.push(format!(
            "“{label}”: its overrides by {} are left out (AVA keeps those by name).",
            skipped.join(", ")
        ));
    }
    transformations.retain(|t| !t.is_empty());
    if !transformations.is_empty() {
        notes.push(format!(
            "“{label}”: its transformations ({}) are left out.",
            transformations.join(", ")
        ));
    }
    let _ = crate::metrics::clean_fields(&mut fields);
    fields
}

struct Context<'a> {
    sources: Sources,
    map: Mapper<'a>,
    columns: u8,
    notes: Vec<String>,
}

impl Context<'_> {
    /// A panel as a block: its kind's, or a note that says what it was.
    fn block(&mut self, panel: &Value, n: usize) -> Block {
        let panel_type = panel.get("type").and_then(Value::as_str).unwrap_or("panel");
        let title = panel
            .get("title")
            .and_then(Value::as_str)
            .map(|t| t.trim().to_owned())
            .filter(|t| !t.is_empty());
        let label = title.clone().unwrap_or_else(|| format!("Panel {n}"));
        let (w, h) = size_of(pos_of(panel), self.columns);
        let mut block = Block {
            id: format!("b{n}"),
            kind: String::new(),
            w,
            h,
            title: title.clone(),
            ..Block::default()
        };
        if panel
            .get("repeat")
            .and_then(Value::as_str)
            .is_some_and(|r| !r.is_empty())
        {
            self.notes.push(format!(
                "“{label}” repeated for each value of a variable in Grafana: AVA shows it once."
            ));
        }
        if panel.get("libraryPanel").is_some() && panel.get("targets").is_none() {
            return self.unsupported(block, &label, "library", "its content lives in Grafana's library");
        }
        let Some(kind) = kind_of(panel_type) else {
            return self.unsupported(
                block,
                &label,
                panel_type,
                &format!("AVA does not draw {panel_type} panels yet"),
            );
        };
        match kind {
            "heading" => {
                block.kind = kind.into();
                block.w = self.columns;
                block.h = 1;
                block.text = Some(label);
                block.title = None;
                block
            }
            "note" => {
                let content = panel
                    .pointer("/options/content")
                    .or_else(|| panel.get("content"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let mode = panel
                    .pointer("/options/mode")
                    .or_else(|| panel.get("mode"))
                    .and_then(Value::as_str)
                    .unwrap_or("markdown");
                if mode == "html" {
                    self.notes
                        .push(format!("“{label}” was HTML: it is kept as written, in a note."));
                }
                block.kind = kind.into();
                let text = content.trim();
                block.text = Some(if mode == "code" {
                    format!("```\n{text}\n```")
                } else {
                    text.to_owned()
                });
                block
            }
            _ => self.metric(block, panel, kind, &label),
        }
    }

    fn metric(&mut self, mut block: Block, panel: &Value, kind: &str, label: &str) -> Block {
        let panel_ds = self.sources.named(panel.get("datasource"));
        let mut queries: Vec<(MetricQuery, String)> = Vec::new();
        let mut builtin = 0;
        let mut empty = 0;
        for target in panel.get("targets").and_then(Value::as_array).into_iter().flatten() {
            if target.get("hide").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let named = match self.sources.named(target.get("datasource")) {
                Named::Inherit => panel_ds.clone(),
                other => other,
            };
            let uid = match named {
                Named::Source(ds) => self.map.add(ds),
                Named::Inherit | Named::Mixed => self.map.add_default(),
                Named::Builtin(_) => {
                    builtin += 1;
                    continue;
                }
            };
            let Some((expr, key)) = text_of(target) else {
                empty += 1;
                continue;
            };
            let legend = target
                .get("legendFormat")
                .and_then(Value::as_str)
                .filter(|l| !l.is_empty() && *l != "__auto")
                .map(str::to_owned);
            let extras: Map<String, Value> = target
                .as_object()
                .map(|m| {
                    m.iter()
                        .filter(|(k, v)| {
                            !TARGET_NOISE.contains(&k.as_str())
                                && Some(k.as_str()) != key.as_deref()
                                && !["where", "timeColumn", "metricColumn", "key", "instant", "range"]
                                    .contains(&k.as_str())
                                && !v.is_null()
                        })
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect()
                })
                .unwrap_or_default();
            queries.push((
                MetricQuery {
                    expr,
                    legend,
                    format: target
                        .get("format")
                        .and_then(Value::as_str)
                        .filter(|f| !f.is_empty())
                        .map(str::to_owned),
                    ref_id: target.get("refId").and_then(Value::as_str).map(str::to_owned),
                    datasource: None,
                    key,
                    target: Some(extras).filter(|e| !e.is_empty()),
                },
                uid,
            ));
        }
        if queries.is_empty() {
            let panel_type = panel.get("type").and_then(Value::as_str).unwrap_or("panel");
            let why = if builtin > 0 {
                "it reads Grafana's own data (test data, expressions), which AVA can't run"
            } else {
                "it has no query"
            };
            return self.unsupported(block, label, panel_type, why);
        }
        if builtin + empty > 0 {
            let skipped = builtin + empty;
            self.notes.push(format!(
                "“{label}”: {skipped} of its queries {} left out (Grafana's own data, or no text).",
                if skipped == 1 { "is" } else { "are" },
            ));
        }
        if queries.len() > 8 {
            self.notes.push(format!("“{label}”: its first 8 queries are kept."));
            queries.truncate(8);
        }
        // The block reads its first query's source; a query on another (a mixed panel) says its own.
        let main = queries[0].1.clone();
        let mut seen = Vec::new();
        for (q, uid) in &mut queries {
            if !seen.contains(uid) {
                seen.push(uid.clone());
            }
            if *uid != main {
                q.datasource = Some(uid.clone());
            }
        }
        for uid in seen {
            self.map.used(&uid);
        }
        let number = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|v| v.is_finite());
        let min = number(default_of(panel, "min")).or_else(|| number(panel.pointer("/gauge/minValue")));
        let max = number(default_of(panel, "max")).or_else(|| number(panel.pointer("/gauge/maxValue")));
        block.kind = kind.into();
        block.datasource = Some(main);
        block.queries = queries.into_iter().map(|(q, _)| q).collect();
        block.unit = unit_of(panel);
        block.min = min;
        block.max = max;
        block.decimals = default_of(panel, "decimals")
            .or_else(|| panel.get("decimals"))
            .and_then(Value::as_u64)
            .map(|d| u8::try_from(d.min(10)).unwrap_or(10));
        block.thresholds = thresholds_of(panel, min, max, &mut self.notes);
        block.reduce = if kind == "metricStat" || kind == "metricGauge" {
            reduce_of(panel)
        } else {
            None
        };
        block.fields = fields_of(panel, label, &mut self.notes);
        block.range = panel
            .get("timeFrom")
            .and_then(Value::as_str)
            .and_then(|t| metrics::parse_duration(t.trim_start_matches("now-")))
            .map(metrics::window);
        if panel
            .get("timeShift")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
        {
            self.notes.push(format!("“{label}”: its time shift is left out."));
        }
        block
    }

    /// A panel AVA does not draw: a note with its title and what it was (its queries stay in Grafana).
    fn unsupported(&mut self, mut block: Block, label: &str, what: &str, why: &str) -> Block {
        block.kind = "note".into();
        block.title = Some(label.to_owned());
        block.text = Some(format!("**{label}** was a Grafana *{what}* panel: {why}."));
        self.notes.push(format!("“{label}” became a note: {why}."));
        block
    }
}

/// The panels in reading order: top to bottom, left to right; a collapsed row's own panels after it.
fn panels_in_order(dashboard: &Value) -> Vec<Value> {
    let mut top: Vec<Value> = dashboard
        .get("panels")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // Grafana 4's rows: each row's panels, side by side by their `span` (of 12), one row under the other.
    if top.is_empty()
        && let Some(rows) = dashboard.get("rows").and_then(Value::as_array)
    {
        let mut y = 0.0;
        for row in rows {
            let height = row
                .get("height")
                .and_then(|h| h.as_f64().or_else(|| h.as_str()?.trim_end_matches("px").parse().ok()))
                .unwrap_or(250.0);
            let h = (height / 30.0).round().max(3.0);
            if let Some(title) = row
                .get("title")
                .and_then(Value::as_str)
                .filter(|_| row.get("showTitle").and_then(Value::as_bool).unwrap_or(false))
            {
                top.push(json!({ "type": "row", "title": title, "gridPos": { "x": 0, "y": y, "w": 24, "h": 1 } }));
                y += 1.0;
            }
            let mut x = 0.0;
            for panel in row.get("panels").and_then(Value::as_array).into_iter().flatten() {
                let w = panel.get("span").and_then(Value::as_f64).unwrap_or(12.0) * 2.0;
                let mut panel = panel.clone();
                if let Some(map) = panel.as_object_mut() {
                    map.insert("gridPos".into(), json!({ "x": x, "y": y, "w": w, "h": h }));
                }
                top.push(panel);
                x += w;
            }
            y += h;
        }
    }
    let key = |p: &Value| {
        let pos = pos_of(p);
        (pos.y, pos.x)
    };
    top.sort_by(|a, b| key(a).partial_cmp(&key(b)).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = Vec::new();
    for panel in top {
        let nested: Vec<Value> = panel
            .get("panels")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        out.push(panel);
        let mut nested = nested;
        nested.sort_by(|a, b| key(a).partial_cmp(&key(b)).unwrap_or(std::cmp::Ordering::Equal));
        out.extend(nested);
    }
    out
}

/// A Grafana dashboard's JSON as a page. Its data sources are mapped to the project's `sources`: as `chosen` says
/// (uid → source id, empty for none), else as `previous` (the page made from it before) had them, else by default.
pub fn import(
    text: &str,
    sources: &[DataSource],
    previous: Option<&PageDoc>,
    chosen: &BTreeMap<String, String>,
) -> Result<Imported> {
    let value: Value = serde_json::from_str(text.trim()).map_err(|e| format!("This is not JSON: {e}."))?;
    // Grafana 13's export (a V2 resource) or a V1 resource: the classic dashboard it stands for.
    let value = crate::grafana_v2::classic_of(&value).unwrap_or(value);
    let dashboard = value.get("dashboard").filter(|d| d.is_object()).unwrap_or(&value);
    if dashboard.get("panels").is_none() && dashboard.get("rows").is_none() {
        return Err("This is not a Grafana dashboard: it has no panels.".into());
    }
    let title = dashboard
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("Grafana dashboard");
    let title: String = title.chars().take(80).collect();
    let inputs: HashMap<String, (String, String)> = value
        .get("__inputs")
        .or_else(|| dashboard.get("__inputs"))
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|i| {
                    let name = i.get("name")?.as_str()?.to_owned();
                    let plugin = i.get("pluginId")?.as_str()?.to_owned();
                    let label = i.get("label").and_then(Value::as_str).unwrap_or(&name).to_owned();
                    Some((name, (plugin, label)))
                })
                .collect()
        })
        .unwrap_or_default();
    let variables: HashMap<String, (String, Option<String>)> = dashboard
        .pointer("/templating/list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|v| v.get("type").and_then(Value::as_str) == Some("datasource"))
        .filter_map(|v| {
            let name = v.get("name")?.as_str()?.to_owned();
            let plugin = v.get("query").and_then(Value::as_str).unwrap_or_default().to_owned();
            let current = strings_of(v.pointer("/current/value")).into_iter().next();
            Some((name, (plugin, current.filter(|c| !c.is_empty() && !c.starts_with('$')))))
        })
        .collect();
    let mut notes = Vec::new();
    let time = |key: &str| {
        dashboard
            .pointer(&format!("/time/{key}"))
            .and_then(Value::as_str)
            .unwrap_or(if key == "to" { "now" } else { "now-6h" })
            .to_owned()
    };
    let range = range_of(&time("from"), &time("to"));
    if range.is_none() {
        notes.push(format!(
            "The dashboard's time range ({} to {}) is not a window back from now: the page shows the last {}.",
            time("from"),
            time("to"),
            metrics::DEFAULT_RANGE
        ));
    }
    let refresh = dashboard
        .get("refresh")
        .and_then(Value::as_str)
        .and_then(|r| metrics::clean_refresh(r).ok().flatten());
    let mut context = Context {
        sources: Sources { inputs, variables },
        map: Mapper {
            list: Vec::new(),
            uses: BTreeMap::new(),
            sources,
            previous,
            chosen,
        },
        columns: 6,
        notes,
    };
    let panels = panels_in_order(dashboard);
    context.columns = grid_of(&panels);
    let mut blocks = Vec::new();
    for panel in &panels {
        if blocks.len() == MAX_BLOCKS {
            context.notes.push(format!(
                "A page holds {MAX_BLOCKS} blocks: the dashboard's last {} panels are left out.",
                panels.len() - MAX_BLOCKS
            ));
            break;
        }
        let block = context.block(panel, blocks.len() + 1);
        blocks.push(block);
    }
    let page_variables = read_variables(dashboard, &context.sources, &mut context.map, &mut context.notes);
    let Context {
        map,
        mut notes,
        columns: context_columns,
        ..
    } = context;
    for ds in map.list.iter().filter(|d| d.source.is_none()) {
        let n = map.uses.get(&ds.uid).copied().unwrap_or_default();
        let name = ds.name.clone().unwrap_or_else(|| ds.uid.clone());
        let kind = ds
            .kind
            .as_deref()
            .map(type_label)
            .unwrap_or_else(|| "data source".into());
        notes.push(format!(
            "{n} {} {name} ({kind}), which no source of the project reads yet: map it, or add a source.",
            if n == 1 { "panel reads" } else { "panels read" },
        ));
    }
    let mut doc = PageDoc {
        title,
        origin: Origin::User,
        template: None,
        columns: context_columns,
        created: 0,
        range: range.filter(|r| r != metrics::DEFAULT_RANGE),
        refresh,
        grafana: dashboard
            .get("uid")
            .and_then(Value::as_str)
            .filter(|u| !u.is_empty())
            .map(|uid| GrafanaOrigin {
                uid: uid.to_owned(),
                version: dashboard.get("version").and_then(Value::as_u64),
            }),
        datasources: map.list,
        variables: page_variables,
        blocks,
    };
    pages::clean_monitoring(&mut doc)?;
    crate::profile::clean_page_blocks(&mut doc.blocks, doc.columns)?;
    let yaml = pages::to_yaml(&doc)?;
    Ok(Imported {
        doc,
        yaml,
        panels: panels.len(),
        notes,
        update: None,
        uses: map.uses,
    })
}

/// A page's monitoring blocks (and those stacked in its stacks) as YAML, to paste in another page or project.
pub fn monitoring_yaml(doc: &PageDoc) -> Result<String> {
    let blocks: Vec<Block> = doc
        .blocks
        .iter()
        .flat_map(|b| {
            if b.kind == "stack" {
                b.items.clone()
            } else {
                vec![b.clone()]
            }
        })
        .filter(|b| metrics::is_metric(&b.kind))
        .collect();
    if blocks.is_empty() {
        return Err(format!("“{}” has no monitoring blocks.", doc.title));
    }
    let mut value = json!({
        "title": doc.title,
        "columns": doc.columns,
        "range": doc.range,
        "refresh": doc.refresh,
        "datasources": doc.datasources,
        "variables": doc.variables,
        "blocks": blocks,
    });
    pages::prune(&mut value);
    let body = yaml_serde::to_string(&value).map_err(|e| e.to_string())?;
    Ok(format!(
        "# The monitoring blocks of “{}”, from AVA: a page's YAML (page_write takes it, or paste its blocks into a page).\n{body}",
        doc.title
    ))
}

/// The page made from the same dashboard before, if any.
pub fn existing(store: &Store, project_id: &str, doc: &PageDoc) -> Result<Option<Page>> {
    let Some(uid) = doc.grafana.as_ref().map(|g| g.uid.clone()) else {
        return Ok(None);
    };
    Ok(pages::list(store, project_id)?
        .into_iter()
        .find(|p| p.error.is_none() && p.doc.grafana.as_ref().is_some_and(|g| g.uid == uid)))
}

/// Writes an imported dashboard: over `update` (the page made from it before; its name, title and place kept), or as a
/// new page named after it (or `title`).
pub fn create(
    store: &Store,
    project_id: &str,
    imported: Imported,
    title: Option<&str>,
    origin: Origin,
    update: Option<Page>,
) -> Result<Page> {
    let mut doc = imported.doc;
    let title = title.map(str::trim).filter(|t| !t.is_empty());
    if let Some(before) = update {
        doc.title = title.map_or(before.doc.title, str::to_owned);
        doc.created = before.doc.created;
        return pages::save(
            store,
            project_id,
            Page {
                slug: before.slug,
                doc,
                error: None,
                file: None,
            },
            origin,
        );
    }
    if let Some(title) = title {
        title.clone_into(&mut doc.title);
    }
    let taken: Vec<String> = pages::list(store, project_id)?.into_iter().map(|p| p.slug).collect();
    let slug = pages::free_slug(&doc.title, &taken);
    pages::save(
        store,
        project_id,
        Page {
            slug,
            doc,
            error: None,
            file: None,
        },
        origin,
    )
}

fn sources_of(store: &Store, project_id: &str) -> Result<Vec<DataSource>> {
    store
        .read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == project_id)
                .map(|p| p.sources.clone())
        })
        .ok_or_else(crate::projects::not_found)
}

/// Imports a dashboard for an agent or the UI: mapped as `chosen` says, over the page made from it before when
/// `update`.
pub fn import_into(
    store: &Store,
    project_id: &str,
    json: &str,
    chosen: &BTreeMap<String, String>,
    title: Option<&str>,
    update: bool,
    origin: Origin,
) -> Result<(Page, Vec<String>)> {
    let sources = sources_of(store, project_id)?;
    let first = import(json, &sources, None, chosen)?;
    let before = existing(store, project_id, &first.doc)?.filter(|_| update);
    let imported = match &before {
        Some(page) => import(json, &sources, Some(&page.doc), chosen)?,
        None => first,
    };
    let notes = imported.notes.clone();
    Ok((create(store, project_id, imported, title, origin, before)?, notes))
}

/// The Grafana data source each map entry read through a Grafana source goes to, when the dashboard only names an
/// input, a variable or its default: the one of the same type (the default first), else Grafana's default.
pub fn pick_grafana_uids(
    doc: &mut PageDoc,
    sources: &[DataSource],
    lists: &HashMap<String, Vec<crate::grafana_proxy::GrafanaDatasource>>,
) {
    for ds in &mut doc.datasources {
        let Some(list) = ds.source.as_ref().and_then(|id| lists.get(id)) else {
            continue;
        };
        if !sources
            .iter()
            .any(|s| Some(&s.id) == ds.source.as_ref() && matches!(s.kind, SourceKind::Grafana { .. }))
        {
            continue;
        }
        let named = ds.grafana_uid.clone().unwrap_or_else(|| ds.uid.clone());
        if let Some(found) = list.iter().find(|g| g.uid == named || g.name == named) {
            ds.grafana_uid = Some(found.uid.clone()).filter(|u| *u != ds.uid);
            continue;
        }
        let same = |g: &&crate::grafana_proxy::GrafanaDatasource| ds.kind.as_deref().is_none_or(|k| g.kind == k);
        let pick = list
            .iter()
            .filter(same)
            .find(|g| g.is_default)
            .or_else(|| list.iter().find(same))
            .or_else(|| list.iter().find(|g| g.is_default));
        ds.grafana_uid = pick.map(|g| g.uid.clone());
    }
}

// The UI's commands.

/// What a dashboard's JSON would become, before it is imported: mapped as `mapping` says, and the page it would
/// update.
#[tauri::command]
pub fn grafana_preview(
    store: State<'_, Store>,
    project_id: String,
    json: String,
    mapping: Option<BTreeMap<String, String>>,
) -> Result<Imported> {
    let sources = sources_of(&store, &project_id)?;
    let chosen = mapping.unwrap_or_default();
    let first = import(&json, &sources, None, &chosen)?;
    let Some(before) = existing(&store, &project_id, &first.doc)? else {
        return Ok(first);
    };
    let mut imported = import(&json, &sources, Some(&before.doc), &chosen)?;
    imported.update = Some(Existing {
        slug: before.slug,
        title: before.doc.title,
    });
    Ok(imported)
}

/// Imports a dashboard's JSON as a page of the project: a new one, or over the one made from it before (`update`,
/// by default). Data sources read through a Grafana source get the Grafana data source they go to.
#[tauri::command]
pub async fn import_grafana_page(
    store: State<'_, Store>,
    project_id: String,
    json: String,
    title: Option<String>,
    mapping: Option<BTreeMap<String, String>>,
    update: Option<bool>,
) -> Result<Page> {
    let sources = sources_of(&store, &project_id)?;
    let chosen = mapping.unwrap_or_default();
    let first = import(&json, &sources, None, &chosen)?;
    let before = existing(&store, &project_id, &first.doc)?.filter(|_| update.unwrap_or(true));
    let mut imported = match &before {
        Some(page) => import(&json, &sources, Some(&page.doc), &chosen)?,
        None => first,
    };
    let mut lists = HashMap::new();
    for id in imported.doc.datasources.iter().filter_map(|d| d.source.clone()) {
        let grafana = sources
            .iter()
            .any(|s| s.id == id && matches!(s.kind, SourceKind::Grafana { .. }));
        if grafana && !lists.contains_key(&id) {
            let resolved = crate::datasources::resolve(&store, &project_id, Some(&id))?;
            // Grafana out of reach: the page still imports, and its map asks which data source later.
            if let Ok(list) = crate::grafana_proxy::datasources(&resolved).await {
                lists.insert(id, list);
            }
        }
    }
    pick_grafana_uids(&mut imported.doc, &sources, &lists);
    create(&store, &project_id, imported, title.as_deref(), Origin::User, before)
}

/// A page's monitoring blocks as YAML.
#[tauri::command]
pub fn page_monitoring_yaml(store: State<'_, Store>, project_id: String, slug: String) -> Result<String> {
    let page = pages::get(&store, &project_id, &slug)?;
    monitoring_yaml(&page.doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::datasources::SslMode;
    use crate::metrics::Auth;

    const CHECKOUT: &str = include_str!("../fixtures/grafana/checkout-service.json");
    const ARCHIVE: &str = include_str!("../fixtures/grafana/archive-operations.json");

    fn none() -> BTreeMap<String, String> {
        BTreeMap::new()
    }

    fn prometheus() -> DataSource {
        DataSource {
            id: "prometheus".into(),
            name: "Prometheus".into(),
            kind: SourceKind::Prometheus {
                url: "https://prom.example.com".into(),
                auth: Auth::None,
                user: None,
            },
            secret_saved: false,
        }
    }

    fn archive_db() -> DataSource {
        DataSource {
            id: "archive-db".into(),
            name: "Archive DB".into(),
            kind: SourceKind::Postgres {
                host: "db.example.com".into(),
                port: 5432,
                database: "archive".into(),
                user: "grafana_ro".into(),
                sslmode: SslMode::Require,
                timeout: None,
                max_rows: None,
            },
            secret_saved: true,
        }
    }

    fn grafana() -> DataSource {
        DataSource {
            id: "grafana".into(),
            name: "Grafana".into(),
            kind: SourceKind::Grafana {
                url: "https://grafana.example.com".into(),
            },
            secret_saved: true,
        }
    }

    fn block<'a>(doc: &'a PageDoc, title: &str) -> &'a Block {
        doc.blocks
            .iter()
            .find(|b| b.title.as_deref() == Some(title))
            .unwrap_or_else(|| panic!("no block {title}"))
    }

    #[test]
    fn imports_a_grafana_dashboard() {
        let imported = import(CHECKOUT, &[prometheus()], None, &none()).unwrap();
        let doc = &imported.doc;
        assert_eq!(doc.title, "Checkout service");
        let kinds: Vec<&str> = doc.blocks.iter().map(|b| b.kind.as_str()).collect();
        assert_eq!(
            kinds,
            [
                "heading",
                "metricStat",
                "metricStat",
                "metricGauge",
                "metricStat",
                "metricSeries",
                "metricSeries",
                "heading",
                "metricTable",
                "note",
                "note",
                "note",
                "heading",
                "metricSeries",
            ]
        );
        // gridPos: its stats of 6 make the page's grid 12 columns, where each is 3, the four of a row equal; 4 cells
        // high is a row; 12 by 8, half the page and two rows.
        assert_eq!(doc.columns, 12);
        let rps = block(doc, "Requests / s");
        assert_eq!((rps.w, rps.h), (3, 1));
        assert_eq!(rps.unit.as_deref(), Some("reqps"));
        assert_eq!(rps.reduce, None, "lastNotNull is the default");
        // The queries keep their variables: the page's pickers put them in.
        assert_eq!(
            rps.queries[0].expr,
            "sum(rate(http_requests_total{cluster=\"$cluster\", namespace=~\"$namespace\"}[$__rate_interval]))"
        );
        assert_eq!(rps.datasource.as_deref(), Some("${datasource}"));
        assert_eq!(
            doc.refresh.as_deref(),
            Some("30s"),
            "the dashboard's refresh is the page's"
        );
        assert_eq!(doc.range, None, "the dashboard's 6h is the default");
        let errors = block(doc, "Error rate");
        assert_eq!(errors.unit.as_deref(), Some("percentunit"));
        assert_eq!(errors.decimals, Some(2));
        assert_eq!(
            errors
                .thresholds
                .iter()
                .map(|t| (t.value, t.color.as_str()))
                .collect::<Vec<_>>(),
            [(None, "green"), (Some(0.01), "orange"), (Some(0.05), "red")]
        );
        assert_eq!(errors.reduce.as_deref(), Some("mean"));
        let cpu = block(doc, "CPU");
        assert_eq!(cpu.kind, "metricGauge");
        assert_eq!((cpu.min, cpu.max), (Some(0.0), Some(200.0)));
        assert_eq!(cpu.thresholds[1].value, Some(140.0));
        let by_status = block(doc, "Requests by status");
        assert_eq!((by_status.w, by_status.h), (6, 2));
        assert_eq!(by_status.queries.len(), 1, "the hidden target is left out");
        assert_eq!(by_status.queries[0].legend.as_deref(), Some("{{status}}"));
        assert_eq!(block(doc, "Latency p50 / p99").queries.len(), 2);
        let pods = block(doc, "Pods");
        assert_eq!(pods.kind, "metricTable");
        assert_eq!(pods.range.as_deref(), Some("1h"), "its own timeFrom");
        // A heatmap and a logs panel are notes that say what they were, without their queries.
        let heatmap = block(doc, "Latency distribution");
        assert!(heatmap.text.as_deref().unwrap().contains("*heatmap* panel"));
        let logs = block(doc, "Errors in the logs");
        assert!(
            logs.text.as_deref().unwrap().contains("*logs* panel"),
            "{:?}",
            logs.text
        );
        assert!(!logs.text.as_deref().unwrap().contains("```"), "no wall of queries");
        // The dashboard's variables are the page's; the data source variable is its map's.
        let names: Vec<&str> = doc.variables.iter().map(|v| v.name.as_str()).collect();
        assert_eq!(names, ["cluster", "namespace", "pod", "region"]);
        let namespace = &doc.variables[1];
        assert!(namespace.multi && namespace.include_all);
        assert_eq!(namespace.current, ["checkout", "payments"]);
        assert_eq!(namespace.kind, "query");
        assert_eq!(
            namespace.query.as_deref(),
            Some("label_values(kube_namespace_labels{cluster=\"$cluster\"}, namespace)")
        );
        assert_eq!(namespace.datasource.as_deref(), Some("${datasource}"));
        assert_eq!(doc.variables[2].current, [crate::metrics_vars::ALL]);
        assert_eq!(doc.variables[3].options.len(), 3, "a custom list's choices");
        let ds = &doc.datasources[0];
        assert_eq!(ds.uid, "${datasource}");
        assert_eq!(ds.kind.as_deref(), Some("prometheus"));
        assert_eq!(
            ds.source.as_deref(),
            Some("prometheus"),
            "mapped to the project's Prometheus"
        );
        assert_eq!(ds.grafana_uid.as_deref(), Some("prometheus-prod"));
        assert!(imported.notes.iter().any(|n| n.contains("Latency distribution")));
        assert_eq!(imported.panels, 14);
        assert_eq!(doc.grafana.as_ref().map(|g| g.uid.as_str()), Some("checkout-svc"));
        // The YAML reads back as the same page.
        assert!(imported.yaml.contains("kind: metricSeries"), "{}", imported.yaml);
        assert!(imported.yaml.contains("variables:"), "{}", imported.yaml);
        assert_eq!(pages::from_yaml(&imported.yaml).unwrap(), imported.doc);
    }

    #[test]
    fn imports_the_users_postgres_dashboard() {
        // No source yet: every panel still comes as a block, and the report says what to map.
        let bare = import(ARCHIVE, &[], None, &none()).unwrap();
        assert_eq!(bare.doc.datasources.len(), 1);
        assert_eq!(bare.doc.datasources[0].source, None);
        assert!(
            bare.notes
                .iter()
                .any(|n| n.contains("13 panels read P1809F7CD0C75ACF3 (PostgreSQL)")),
            "{:?}",
            bare.notes
        );
        assert!(
            bare.doc.blocks.iter().filter(|b| b.kind == "note").count() == 1,
            "only the text panel is a note"
        );
        // With a PostgreSQL source (and a Prometheus one), the database's panels map to it.
        let imported = import(ARCHIVE, &[prometheus(), archive_db()], None, &none()).unwrap();
        let doc = &imported.doc;
        assert_eq!(doc.title, "Archive operations");
        assert_eq!(
            doc.datasources[0].kind.as_deref(),
            Some("grafana-postgresql-datasource")
        );
        assert_eq!(doc.datasources[0].source.as_deref(), Some("archive-db"));
        assert_eq!(imported.uses.get("P1809F7CD0C75ACF3"), Some(&13));
        assert_eq!(doc.range.as_deref(), Some("1d"));
        assert_eq!(doc.refresh.as_deref(), Some("1m"));
        let kinds: Vec<&str> = doc.blocks.iter().map(|b| b.kind.as_str()).collect();
        assert_eq!(
            kinds,
            [
                "heading",
                "metricStat",
                "metricStat",
                "metricStat",
                "metricStat",
                "metricSeries",
                "metricTable",
                "metricSeries",
                "heading",
                "metricSeries",
                "metricSeries",
                "metricSeries",
                "metricTable",
                "metricTable",
                "heading",
                "metricStat",
                "note",
            ]
        );
        // A panel's SQL as written, its variables and macros kept for when it runs.
        let items = block(doc, "Items in catalog");
        assert_eq!(
            items.queries[0].expr,
            "SELECT count(*) AS items FROM pgstac.items WHERE collection IN (${collection:sqlstring})"
        );
        assert_eq!(items.queries[0].key.as_deref(), Some("rawSql"));
        assert_eq!(items.queries[0].format.as_deref(), Some("table"));
        assert_eq!(items.datasource.as_deref(), Some("P1809F7CD0C75ACF3"));
        assert!(items.queries[0].target.is_none(), "the SQL builder's state is left out");
        let total = block(doc, "Total archived");
        assert_eq!((total.unit.as_deref(), total.decimals), (Some("suffix: TB"), Some(1)));
        assert_eq!(block(doc, "Rate (last 30 min)").reduce.as_deref(), Some("mean"));
        // Two queries in one panel, each with its refId; the overrides by name come along.
        let products = block(doc, "Products per 5 minutes");
        assert_eq!(products.queries.len(), 2);
        assert_eq!(products.queries[1].ref_id.as_deref(), Some("B"));
        assert!(
            products.queries[0]
                .expr
                .contains("$__timeGroupAlias(j.\"endedAt\", '5m', 0)")
        );
        assert_eq!(products.queries[0].format.as_deref(), Some("time_series"));
        let failed = products.fields.iter().find(|f| f.name == "failed").unwrap();
        assert_eq!(
            (failed.rename.as_deref(), failed.color.as_deref()),
            (Some("Failed"), Some("red"))
        );
        let volume = block(doc, "Volume per month");
        assert_eq!(volume.fields[0].color.as_deref(), Some("green"));
        assert_eq!(volume.range.as_deref(), Some("400d"));
        assert!(
            imported
                .notes
                .iter()
                .any(|n| n.contains("Volume per month") && n.contains("byRegexp"))
        );
        // A table's renamed and hidden columns.
        let monthly = block(doc, "Monthly figures per mission");
        let field = |name: &str| monthly.fields.iter().find(|f| f.name == name).unwrap();
        assert_eq!(field("platform").rename.as_deref(), Some("Mission"));
        assert!(field("platform_id").hidden);
        assert_eq!(field("ingested_tb").unit.as_deref(), Some("suffix: TB"));
        assert_eq!(field("ingested_tb").rename.as_deref(), Some("Ingested"));
        assert!(
            imported
                .notes
                .iter()
                .any(|n| n.contains("Latest failures") && n.contains("sortBy"))
        );
        // The collapsed row's panels follow its heading.
        let last = block(doc, "Last lint");
        assert_eq!(last.unit.as_deref(), Some("dateTimeFromNow"));
        // The variables: a multi-valued query on the database, a custom month, a text box, a hidden constant.
        let vars = &doc.variables;
        assert_eq!(
            vars.iter()
                .map(|v| (v.name.as_str(), v.kind.as_str()))
                .collect::<Vec<_>>(),
            [
                ("collection", "query"),
                ("month", "custom"),
                ("stuck_minutes", "textbox"),
                ("retention_days", "constant")
            ]
        );
        assert_eq!(vars[0].datasource.as_deref(), Some("P1809F7CD0C75ACF3"));
        assert_eq!(vars[0].current, ["S2_MSIL1C", "S1_GRD"]);
        assert_eq!(vars[1].options.len(), 5);
        assert_eq!(vars[2].query.as_deref(), Some("30"));
        assert!(vars[3].hide);
        assert!(
            imported
                .notes
                .iter()
                .any(|n| n.contains("$filters") && n.contains("adhoc"))
        );
        // Its YAML reads back as the same page.
        assert_eq!(pages::from_yaml(&imported.yaml).unwrap(), imported.doc);
    }

    /// The user's own panels on a database shaped as theirs: every block's SQL, its macros and variables put in,
    /// runs and gives what its block draws. Against a throwaway PostgreSQL:
    /// `docker run --rm -d -p 55432:5432 -e POSTGRES_PASSWORD=ava postgres:17`, then
    /// `cargo test -- --ignored runs_the_users_panels_on_a_real_postgres`.
    #[test]
    #[ignore = "needs a PostgreSQL on localhost:55432"]
    fn runs_the_users_panels_on_a_real_postgres() {
        use crate::datasources::Resolved;
        use crate::metrics::{RunQuery, Window, run_query};
        const SCHEMA: &str = r#"
            DROP SCHEMA IF EXISTS pgstac CASCADE;
            DROP TABLE IF EXISTS archive_monthly, archive_monthly_collection, collections, collection_monitoring,
                job, product_type, processing_chain, task, product, collection_lint CASCADE;
            CREATE SCHEMA pgstac;
            CREATE TABLE pgstac.collections (id text);
            INSERT INTO pgstac.collections VALUES ('S1_GRD'), ('S2_MSIL1C'), ('LANDSAT_C2L2');
            CREATE TABLE pgstac.items (collection text);
            INSERT INTO pgstac.items SELECT (ARRAY['S1_GRD','S2_MSIL1C','LANDSAT_C2L2'])[1 + g % 3] FROM generate_series(1, 30) g;
            CREATE TABLE archive_monthly (month date, ingested_tb numeric, archived_tb numeric);
            INSERT INTO archive_monthly SELECT date_trunc('month', now()) - make_interval(months => g), 40 + g, 38.5 + g
                FROM generate_series(0, 5) g;
            CREATE TABLE archive_monthly_collection (month date, platform text, platform_id int, products int,
                ingested_tb numeric, archived_tb numeric);
            INSERT INTO archive_monthly_collection SELECT date_trunc('month', now()) - make_interval(months => g % 3),
                'Sentinel-' || (g % 2 + 1), g % 2, 100 * g, 2.5 * g, 2 * g FROM generate_series(1, 6) g;
            CREATE TABLE collections (id serial PRIMARY KEY, collection text, product_types text[]);
            INSERT INTO collections (collection, product_types) VALUES ('S2_MSIL1C', '{S2_MSIL1C}'), ('S1_GRD', '{S1_GRD,S1_SLC}');
            CREATE TABLE collection_monitoring (collection_id int, created_at timestamp, obtained_count int, expected_count int);
            INSERT INTO collection_monitoring SELECT 1 + g % 2, now() - make_interval(mins => 20 * g), 100 - g % 3, 100
                FROM generate_series(0, 30) g;
            CREATE TABLE product_type (id int, acronym text);
            INSERT INTO product_type VALUES (1, 'S2_MSIL1C'), (2, 'S1_GRD');
            CREATE TABLE processing_chain (id int, name text);
            INSERT INTO processing_chain VALUES (1, 'INGEST'), (2, 'ARCHIVE');
            CREATE TABLE task (id int, parameters jsonb);
            INSERT INTO task VALUES (1, '{"productType": "S1_GRD", "productId": "S1A_0001"}');
            CREATE TABLE product (id int, name text);
            INSERT INTO product VALUES (1, 'S2A_MSIL1C_0001');
            CREATE TABLE job (id serial, status text, "startedAt" timestamptz, "endedAt" timestamptz,
                "updatedAt" timestamptz, "lastError" text, product_type_id int, chain_id int, task_id int, product_id int);
            INSERT INTO job (status, "startedAt", "endedAt", "updatedAt", "lastError", product_type_id, chain_id, task_id, product_id)
                SELECT (ARRAY['done','failed','running'])[1 + g % 3], now() - make_interval(mins => 7 * g + 3),
                    now() - make_interval(mins => 7 * g), now() - make_interval(mins => 7 * g),
                    CASE WHEN g % 3 = 1 THEN 'timeout reading the archive' END, 1 + g % 2, 1 + g % 2, 1, 1
                FROM generate_series(0, 80) g;
            CREATE TABLE collection_lint (created_at timestamptz);
            INSERT INTO collection_lint VALUES (now() - interval '2 hours');
        "#;
        let source = DataSource {
            id: "archive-db".into(),
            name: "Archive DB".into(),
            kind: SourceKind::Postgres {
                host: "127.0.0.1".into(),
                port: 55432,
                database: "postgres".into(),
                user: "postgres".into(),
                sslmode: SslMode::Disable,
                timeout: None,
                max_rows: None,
            },
            secret_saved: true,
        };
        let resolved = Resolved {
            source: source.clone(),
            secret: Some("ava".into()),
        };
        let mut doc = import(ARCHIVE, std::slice::from_ref(&source), None, &none())
            .unwrap()
            .doc;
        tauri::async_runtime::block_on(async {
            let (client, connection) = tokio_postgres::connect(
                "host=127.0.0.1 port=55432 user=postgres password=ava",
                tokio_postgres::NoTls,
            )
            .await
            .unwrap();
            tauri::async_runtime::spawn(connection);
            client.batch_execute(SCHEMA).await.unwrap();
            // The collection picker's choices, from its query on the database.
            let collection = doc.variables.iter_mut().find(|v| v.name == "collection").unwrap();
            let window = Window::last(doc.range.as_deref(), Some(240)).unwrap();
            let table = crate::metrics_sql::run("p", &resolved, collection.query.as_deref().unwrap())
                .await
                .unwrap();
            collection.options = crate::metrics_vars::options_from(crate::metrics::table_values(&table), None).unwrap();
            assert_eq!(collection.options.len(), 3);
            let mut checked = 0;
            for all in [false, true] {
                if all {
                    let collection = doc.variables.iter_mut().find(|v| v.name == "collection").unwrap();
                    collection.current = vec![crate::metrics_vars::ALL.into()];
                }
                for block in doc.blocks.iter().filter(|b| metrics::is_metric(&b.kind)) {
                    let title = block.title.clone().unwrap_or_default();
                    let window = match block.range.as_deref() {
                        Some(range) => Window::last(Some(range), Some(240)).unwrap(),
                        None => window,
                    };
                    let table = block.kind == "metricTable";
                    let mut series = 0;
                    let mut rows = 0;
                    for (i, query) in block.queries.iter().enumerate() {
                        let run = RunQuery {
                            query: query.clone(),
                            source: Some("archive-db".into()),
                            grafana: None,
                            ds_type: Some("grafana-postgresql-datasource".into()),
                        };
                        let ran = run_query("p", &resolved, &run, &window, &doc.variables, table, i)
                            .await
                            .unwrap_or_else(|e| panic!("{title} (query {}): {e}", i + 1));
                        series += ran.series.len();
                        rows += ran.tables.iter().map(|t| t.rows.len()).sum::<usize>();
                    }
                    match title.as_str() {
                        "Conform collections" | "Last lint" => assert_eq!(rows, 1, "{title}: a text"),
                        _ if table => assert!(rows > 0, "{title}: no rows"),
                        "Products per 5 minutes" => assert_eq!(series, 2, "{title}: succeeded and failed"),
                        "INGEST job duration" => assert_eq!(series, 2, "{title}: mean and p95"),
                        "Delta per collection" => assert_eq!(series, 2, "{title}: one per collection"),
                        _ => assert!(series > 0, "{title}: no series"),
                    }
                    checked += 1;
                }
            }
            assert_eq!(checked, 26, "the 13 panels, with two collections and with All");
        });
    }

    /// Unset values (null, false, an empty list or map) left out: Rust's answer and `grafanaImport.ts`'s compared as
    /// data.
    fn normalized(value: Value) -> Value {
        match value {
            Value::Array(list) => Value::Array(list.into_iter().map(normalized).collect()),
            Value::Object(map) => Value::Object(
                map.into_iter()
                    .map(|(k, v)| (k, normalized(v)))
                    .filter(|(_, v)| match v {
                        Value::Null | Value::Bool(false) => false,
                        Value::Array(a) => !a.is_empty(),
                        Value::Object(o) => !o.is_empty(),
                        _ => true,
                    })
                    .collect(),
            ),
            other => other,
        }
    }

    /// The fixtures' imports as `fixtures/grafana/imports.expected.json` has them, which `lib/grafanaImport.ts` (the
    /// browser preview's copy) is held to as well: change the import here, write the answers again with
    /// `AVA_BLESS=1 cargo test imports_as_the_goldens_say`, and make the TypeScript follow (`pnpm test:ui`).
    #[test]
    fn imports_as_the_goldens_say() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures");
        let read = |path: &str| std::fs::read_to_string(format!("{dir}/{path}")).unwrap();
        let cases: Vec<Value> = serde_json::from_str(&read("grafana/import-cases.json")).unwrap();
        let mut answers = Map::new();
        for case in &cases {
            let name = case["name"].as_str().unwrap();
            let sources: Vec<DataSource> = serde_json::from_value(case["sources"].clone()).unwrap();
            let chosen: BTreeMap<String, String> =
                serde_json::from_value(case.get("chosen").cloned().unwrap_or_else(|| json!({}))).unwrap();
            let imported = import(&read(case["fixture"].as_str().unwrap()), &sources, None, &chosen)
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            let answer = json!({
                "doc": imported.doc,
                "notes": imported.notes,
                "panels": imported.panels,
                "uses": imported.uses,
            });
            answers.insert(name.to_owned(), normalized(answer));
        }
        let path = format!("{dir}/grafana/imports.expected.json");
        let answers = Value::Object(answers);
        if std::env::var_os("AVA_BLESS").is_some() {
            std::fs::write(&path, serde_json::to_string_pretty(&answers).unwrap() + "\n").unwrap();
        }
        let expected: Value = serde_json::from_str(&read("grafana/imports.expected.json")).unwrap();
        for (name, answer) in answers.as_object().unwrap() {
            assert_eq!(
                Some(answer),
                expected.get(name),
                "{name}: the import changed; AVA_BLESS=1 writes the answers again (grafanaImport.ts must follow)"
            );
        }
        assert_eq!(answers.as_object().unwrap().len(), expected.as_object().unwrap().len());
    }

    #[test]
    fn maps_to_a_grafana_source_first_and_keeps_the_map_on_reimport() {
        let sources = [archive_db(), grafana()];
        let imported = import(ARCHIVE, &sources, None, &none()).unwrap();
        assert_eq!(imported.doc.datasources[0].source.as_deref(), Some("grafana"));
        // The user picks the database instead; importing again keeps that choice.
        let chosen: BTreeMap<String, String> = [("P1809F7CD0C75ACF3".to_owned(), "archive-db".to_owned())].into();
        let first = import(ARCHIVE, &sources, None, &chosen).unwrap();
        assert_eq!(first.doc.datasources[0].source.as_deref(), Some("archive-db"));
        let again = import(ARCHIVE, &sources, Some(&first.doc), &none()).unwrap();
        assert_eq!(again.doc.datasources[0].source.as_deref(), Some("archive-db"));
        // Unmapped on purpose.
        let unmapped: BTreeMap<String, String> = [("P1809F7CD0C75ACF3".to_owned(), String::new())].into();
        assert_eq!(
            import(ARCHIVE, &sources, None, &unmapped).unwrap().doc.datasources[0].source,
            None
        );
        // Through a Grafana source, a dashboard's input names no real data source: the one of its type is picked.
        let mut doc = import(CHECKOUT, &[grafana()], None, &none()).unwrap().doc;
        doc.datasources[0].grafana_uid = None;
        let lists: HashMap<String, Vec<crate::grafana_proxy::GrafanaDatasource>> = [(
            "grafana".to_owned(),
            vec![
                crate::grafana_proxy::GrafanaDatasource {
                    uid: "loki1".into(),
                    name: "Loki".into(),
                    kind: "loki".into(),
                    is_default: true,
                },
                crate::grafana_proxy::GrafanaDatasource {
                    uid: "prom1".into(),
                    name: "Prometheus".into(),
                    kind: "prometheus".into(),
                    is_default: false,
                },
            ],
        )]
        .into();
        pick_grafana_uids(&mut doc, &[grafana()], &lists);
        assert_eq!(doc.datasources[0].grafana_uid.as_deref(), Some("prom1"));
    }

    #[test]
    fn importing_again_updates_the_page() {
        let store =
            Store::open(std::env::temp_dir().join(format!("ava-grafana-{}/ava.json", std::process::id()))).unwrap();
        let mut project: crate::store::Project =
            serde_json::from_str(r#"{"id":"p1","name":"Archive","createdAt":1}"#).unwrap();
        project.sources = vec![archive_db()];
        store
            .write(|d| -> Result<()> {
                d.projects.retain(|p| p.id != "p1");
                d.projects.push(project);
                Ok(())
            })
            .unwrap();
        let (page, _) = import_into(&store, "p1", ARCHIVE, &none(), Some("Ops"), true, Origin::User).unwrap();
        assert_eq!(page.slug, "ops");
        let (again, _) = import_into(&store, "p1", ARCHIVE, &none(), None, true, Origin::User).unwrap();
        assert_eq!(again.slug, "ops", "the same page");
        assert_eq!(again.doc.title, "Ops", "its title kept");
        assert_eq!(pages::list(&store, "p1").unwrap().len(), 1);
        let (other, _) = import_into(&store, "p1", ARCHIVE, &none(), None, false, Origin::User).unwrap();
        assert_eq!(other.slug, "archive-operations");
    }

    #[test]
    fn reads_the_apis_answer_and_old_dashboards() {
        let wrapped = format!("{{\"meta\":{{\"slug\":\"checkout\"}},\"dashboard\":{CHECKOUT}}}");
        assert_eq!(
            import(&wrapped, &[], None, &none()).unwrap().doc.title,
            "Checkout service"
        );
        let old = r##"{
            "title": "Legacy",
            "time": { "from": "now-24h", "to": "now" },
            "rows": [{
                "title": "Web", "showTitle": true, "height": "250px",
                "panels": [
                    { "type": "graph", "title": "Load", "span": 6, "targets": [{ "expr": "node_load1" }], "yaxes": [{ "format": "short" }] },
                    { "type": "singlestat", "title": "Up", "span": 6, "format": "percent", "thresholds": "50,80",
                      "colors": ["#d44a3a", "rgba(237, 129, 40, 0.89)", "#299c46"], "targets": [{ "expr": "avg(up)" }] }
                ]
            }]
        }"##;
        let doc = import(old, &[prometheus()], None, &none()).unwrap().doc;
        let kinds: Vec<&str> = doc.blocks.iter().map(|b| b.kind.as_str()).collect();
        assert_eq!(kinds, ["heading", "metricSeries", "metricStat"]);
        assert_eq!(doc.blocks[1].w, 3);
        assert_eq!(doc.range.as_deref(), Some("1d"));
        // Panels that name no data source read the dashboard's default, mapped to the project's first source.
        assert_eq!(doc.blocks[1].datasource.as_deref(), Some(DEFAULT_DS));
        assert_eq!(doc.datasources[0].source.as_deref(), Some("prometheus"));
        assert_eq!(
            doc.blocks[2]
                .thresholds
                .iter()
                .map(|t| t.color.as_str())
                .collect::<Vec<_>>(),
            ["red", "orange", "green"]
        );
        assert!(import("{\"title\":\"x\"}", &[], None, &none()).is_err());
        assert!(import("not json", &[], None, &none()).is_err());
    }

    #[test]
    fn keeps_long_windows_within_a_blocks_range() {
        let long = r#"{
            "title": "Capacity",
            "time": { "from": "now-2y", "to": "now" },
            "panels": [
                { "type": "timeseries", "title": "Disk", "gridPos": { "x": 0, "y": 0, "w": 12, "h": 8 },
                  "targets": [{ "expr": "node_filesystem_avail_bytes" }] },
                { "type": "stat", "title": "Growth", "timeFrom": "5y", "gridPos": { "x": 12, "y": 0, "w": 6, "h": 4 },
                  "targets": [{ "expr": "sum(node_filesystem_size_bytes)" }] }
            ]
        }"#;
        let doc = import(long, &[], None, &none()).unwrap().doc;
        assert_eq!(doc.range.as_deref(), Some("400d"));
        assert_eq!(doc.blocks[1].range.as_deref(), Some("400d"));
    }

    #[test]
    fn finds_and_fills_variables() {
        assert_eq!(
            variables_in("rate(x{a=\"$a\", b=~\"${b:regex}\", c=\"[[c]]\"}[$__rate_interval]) $a"),
            ["a", "b", "c", "__rate_interval"]
        );
        assert!(variables_in("up{job=~\"^api$|web$\"} $ 1").is_empty());
        assert!(variables_in("label_replace(up, \"host\", \"${1}\", \"instance\", \"(.*):.*\")").is_empty());
        assert_eq!(color_of("semi-dark-red"), "red");
        assert_eq!(color_of("#EAB839"), "yellow");
        assert_eq!(color_of("#7EB26D"), "green");
        assert_eq!(color_of("text"), "gray");
        assert_eq!(range_of("now-7d/d", "now").as_deref(), Some("7d"));
        assert_eq!(range_of("2026-01-01T00:00:00Z", "now"), None);
        assert!(speaks_sql("grafana-postgresql-datasource") && speaks_postgres("postgres"));
        assert!(speaks_sql("mysql") && !speaks_postgres("mysql"));
        assert_eq!(type_label("grafana-postgresql-datasource"), "PostgreSQL");
    }

    #[test]
    fn checks_monitoring_blocks_written_by_hand() {
        let mut doc =
            pages::from_yaml("title: X\nblocks:\n  - kind: metricStat\n    queries: [{ expr: up }]\n    range: 3s\n")
                .unwrap();
        assert!(crate::profile::clean_page_blocks(&mut doc.blocks, 6).is_err());
        let mut doc = pages::from_yaml(
            "title: X\nblocks:\n  - kind: note\n    text: hi\n    unit: s\n  - kind: metricGauge\n    queries: [{ expr: ' up ' }, { expr: '' }]\n    refresh: 1s\n    reduce: last\n    thresholds: [{ color: Red, value: 3 }, { color: green }]\n",
        )
        .unwrap();
        crate::profile::clean_page_blocks(&mut doc.blocks, 6).unwrap();
        assert_eq!(doc.blocks[0].unit, None, "a note has no unit");
        let gauge = &doc.blocks[1];
        assert_eq!(
            gauge.queries,
            vec![MetricQuery {
                expr: "up".into(),
                ..MetricQuery::default()
            }]
        );
        assert_eq!(gauge.refresh.as_deref(), Some("10s"));
        assert_eq!(gauge.reduce, None);
        assert_eq!(gauge.thresholds[0].color, "green", "the base step first");
        let mut doc =
            pages::from_yaml("title: X\nblocks:\n  - kind: metricTable\n    thresholds: [{ color: '#f00' }]\n")
                .unwrap();
        assert!(crate::profile::clean_page_blocks(&mut doc.blocks, 6).is_err());
    }

    #[test]
    fn exports_a_pages_monitoring_blocks() {
        let imported = import(ARCHIVE, &[archive_db()], None, &none()).unwrap();
        let yaml = monitoring_yaml(&imported.doc).unwrap();
        let back = pages::from_yaml(&yaml).unwrap();
        assert!(back.blocks.iter().all(|b| metrics::is_metric(&b.kind)));
        assert_eq!(
            back.blocks.len(),
            imported
                .doc
                .blocks
                .iter()
                .filter(|b| metrics::is_metric(&b.kind))
                .count()
        );
        assert_eq!(back.variables, imported.doc.variables, "the variables go along");
        assert_eq!(back.datasources, imported.doc.datasources);
        assert!(yaml.contains("queries:") && yaml.contains("thresholds:"), "{yaml}");
        let empty = pages::template_doc("weekly").unwrap();
        assert!(monitoring_yaml(&empty).is_err());
    }
}
