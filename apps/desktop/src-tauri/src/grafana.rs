//! Grafana dashboards into AVA's pages, and a page's monitoring blocks back out: a dashboard's JSON (its file, as
//! Grafana exports it, or the API's `{ dashboard, meta }`) becomes a page's YAML. Panels become blocks (time series,
//! stat, gauge, table, text; the others a note that says what they were), `gridPos` the page's grid, targets the
//! blocks' PromQL queries, and `$variables` their current values (or stay as they are written).

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::State;

use crate::metrics::{self, MetricQuery, Threshold};
use crate::pages::{self, Page, PageDoc};
use crate::profile::{Block, Origin};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Grafana's grid is 24 columns of cells about 38 px high; a page's is 6 columns of rows about 160 px high.
const GRAFANA_COLUMNS: f64 = 24.0;
const GRAFANA_ROW: f64 = 38.0;
const PAGE_ROW: f64 = 160.0;
const MAX_BLOCKS: usize = 80;

/// A dashboard variable and what its uses became.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    pub name: String,
    /// The value put in its place; `None` when it was left as written.
    pub value: Option<String>,
}

/// A dashboard imported: the page, its YAML, and what did not come across as it was.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub doc: PageDoc,
    pub yaml: String,
    /// The dashboard's panels, rows included.
    pub panels: usize,
    pub variables: Vec<Variable>,
    /// One line for each thing that changed on the way: a panel AVA does not draw, a variable left as text…
    pub notes: Vec<String>,
}

// Variables.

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

/// Grafana's own variables (`$__rate_interval`, `$__range`…): AVA fills them when it runs the query.
fn builtin(name: &str) -> bool {
    name.starts_with("__")
}

/// A variable's current value as Grafana writes it into a Prometheus query: one value as it is, several as `(a|b)`,
/// All as its `allValue` or `.*`. `None` when it has none.
fn current_value(var: &Value) -> Option<String> {
    let kind = var.get("type").and_then(Value::as_str).unwrap_or_default();
    if kind == "datasource" || kind == "adhoc" {
        return None;
    }
    if kind == "constant" {
        return var
            .get("query")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .filter(|v| !v.is_empty());
    }
    let all = || {
        var.get("allValue")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .unwrap_or(".*")
            .to_owned()
    };
    let current = var.get("current")?.get("value")?;
    let values: Vec<String> = match current {
        Value::String(v) => vec![v.clone()],
        Value::Array(list) => list.iter().filter_map(Value::as_str).map(str::to_owned).collect(),
        Value::Number(n) => vec![n.to_string()],
        _ => Vec::new(),
    };
    if values.iter().any(|v| v == "$__all") {
        return Some(all());
    }
    let values: Vec<String> = values
        .into_iter()
        .map(|v| {
            // An interval variable on auto: Grafana's own step.
            if v.starts_with("$__auto") {
                "$__interval".to_owned()
            } else {
                v
            }
        })
        .filter(|v| !v.is_empty())
        .collect();
    match values.len() {
        0 => None,
        1 => values.into_iter().next(),
        _ => Some(format!("({})", values.join("|"))),
    }
}

/// The dashboard's variables: each one's value, when it has one and `substitute` asks for it.
fn read_variables(dashboard: &Value, substitute: bool) -> Vec<(String, Option<String>)> {
    dashboard
        .pointer("/templating/list")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|var| {
                    let name = var.get("name").and_then(Value::as_str)?.to_owned();
                    let kind = var.get("type").and_then(Value::as_str).unwrap_or_default();
                    if kind == "datasource" || kind == "adhoc" {
                        return None;
                    }
                    Some((name, current_value(var).filter(|_| substitute)))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Fills a text's variables: the known ones with their values, Grafana's own left for AVA, the others noted.
struct Filler<'a> {
    values: &'a HashMap<String, String>,
    used: BTreeMap<String, Option<String>>,
}

impl Filler<'_> {
    fn fill(&mut self, text: &str) -> String {
        let values = self.values;
        let used = &mut self.used;
        for_each_variable(text, |name, _| {
            if builtin(name) {
                return None;
            }
            let value = values.get(name).cloned();
            used.insert(name.to_owned(), value.clone());
            value
        })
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

/// The data source's plugin, when the dashboard says it: an object's `type`, a `${DS_…}` input's `pluginId`.
fn source_type(source: Option<&Value>, inputs: &HashMap<String, String>) -> Option<String> {
    let input = |text: &str| {
        let name = text
            .trim_start_matches("${")
            .trim_start_matches('$')
            .trim_end_matches('}');
        inputs.get(name).cloned()
    };
    match source? {
        Value::String(name) if name == "-- Mixed --" => Some("mixed".into()),
        Value::String(name) if name == "-- Grafana --" => Some("grafana".into()),
        Value::String(name) => input(name),
        Value::Object(map) => {
            let kind = map.get("type").and_then(Value::as_str).filter(|t| !t.is_empty());
            let uid = map.get("uid").and_then(Value::as_str).unwrap_or_default();
            match kind {
                Some("datasource") if uid == "-- Mixed --" => Some("mixed".into()),
                Some("datasource") if uid == "grafana" || uid == "-- Grafana --" => Some("grafana".into()),
                Some(kind) => Some(kind.to_owned()),
                None => input(uid),
            }
        }
        _ => None,
    }
}

/// Prometheus and the databases that speak its API.
fn speaks_promql(kind: &str) -> bool {
    ["prometheus", "victoria", "mimir", "cortex", "thanos"]
        .iter()
        .any(|k| kind.contains(k))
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

struct Context<'a> {
    inputs: HashMap<String, String>,
    filler: Filler<'a>,
    range: Option<String>,
    refresh: Option<String>,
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
            .map(|t| self.filler.fill(t.trim()))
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
            return self.unsupported(
                block,
                panel,
                &label,
                "library",
                "its content lives in Grafana's library",
            );
        }
        let Some(kind) = kind_of(panel_type) else {
            let mut why = format!("AVA does not draw {panel_type} panels yet");
            if let Some(source) =
                source_type(panel.get("datasource"), &self.inputs).filter(|s| s != "mixed" && !speaks_promql(s))
            {
                why.push_str(&format!(", and its data source is {source}"));
            }
            return self.unsupported(block, panel, &label, panel_type, &why);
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
                let text = self.filler.fill(content.trim());
                block.text = Some(if mode == "code" {
                    format!("```\n{text}\n```")
                } else {
                    text
                });
                block
            }
            _ => self.metric(block, panel, kind, &label),
        }
    }

    fn metric(&mut self, mut block: Block, panel: &Value, kind: &str, label: &str) -> Block {
        let panel_source = source_type(panel.get("datasource"), &self.inputs);
        if let Some(source) = panel_source.as_deref()
            && source != "mixed"
            && !speaks_promql(source)
        {
            return self.unsupported(
                block,
                panel,
                label,
                source,
                &format!("its data source is {source}, not Prometheus"),
            );
        }
        let mut queries = Vec::new();
        let mut skipped = 0;
        for target in panel.get("targets").and_then(Value::as_array).into_iter().flatten() {
            if target.get("hide").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let source = source_type(target.get("datasource"), &self.inputs).or_else(|| panel_source.clone());
            let Some(expr) = target
                .get("expr")
                .and_then(Value::as_str)
                .filter(|e| !e.trim().is_empty())
            else {
                skipped += 1;
                continue;
            };
            if source.as_deref().is_some_and(|s| s != "mixed" && !speaks_promql(s)) {
                skipped += 1;
                continue;
            }
            let legend = target
                .get("legendFormat")
                .and_then(Value::as_str)
                .filter(|l| !l.is_empty() && *l != "__auto")
                .map(|l| self.filler.fill(l));
            queries.push(MetricQuery {
                expr: self.filler.fill(expr.trim()),
                legend,
            });
        }
        if queries.is_empty() {
            let panel_type = panel.get("type").and_then(Value::as_str).unwrap_or("panel");
            return self.unsupported(block, panel, label, panel_type, "it has no Prometheus query");
        }
        if skipped > 0 {
            self.notes.push(format!(
                "“{label}”: {skipped} of its queries {} not PromQL and {} left out.",
                if skipped == 1 { "is" } else { "are" },
                if skipped == 1 { "is" } else { "are" },
            ));
        }
        if queries.len() > 8 {
            self.notes.push(format!("“{label}”: its first 8 queries are kept."));
            queries.truncate(8);
        }
        let number = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|v| v.is_finite());
        let min = number(default_of(panel, "min")).or_else(|| number(panel.pointer("/gauge/minValue")));
        let max = number(default_of(panel, "max")).or_else(|| number(panel.pointer("/gauge/maxValue")));
        block.kind = kind.into();
        block.queries = queries;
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
        block.range = panel
            .get("timeFrom")
            .and_then(Value::as_str)
            .and_then(|t| metrics::parse_duration(t.trim_start_matches("now-")))
            .map(metrics::window)
            .or_else(|| self.range.clone());
        block.refresh.clone_from(&self.refresh);
        if panel
            .get("timeShift")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
        {
            self.notes.push(format!("“{label}”: its time shift is left out."));
        }
        block
    }

    /// A panel AVA does not draw: a note with its title, what it was and its queries, so nothing is lost.
    fn unsupported(&mut self, mut block: Block, panel: &Value, label: &str, what: &str, why: &str) -> Block {
        let mut text = format!("**{label}** was a Grafana *{what}* panel: {why}.");
        let queries: Vec<&str> = panel
            .get("targets")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|t| {
                ["expr", "rawSql", "query"]
                    .iter()
                    .find_map(|k| t.get(*k).and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|q| !q.is_empty())
            .collect();
        if !queries.is_empty() {
            text.push_str("\n\nIts queries:\n");
            for query in queries {
                text.push_str(&format!("\n```\n{query}\n```\n"));
            }
        }
        block.kind = "note".into();
        block.title = Some(label.to_owned());
        block.text = Some(text.trim_end().to_owned());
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

/// A Grafana dashboard's JSON as a page. `substitute` puts the variables' current values in the queries; without it,
/// or for a variable with no value, they stay as written (a block then says which one to fill).
pub fn import(text: &str, substitute: bool) -> Result<Imported> {
    let value: Value = serde_json::from_str(text.trim()).map_err(|e| format!("This is not JSON: {e}."))?;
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
    let inputs: HashMap<String, String> = value
        .get("__inputs")
        .or_else(|| dashboard.get("__inputs"))
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|i| {
                    Some((
                        i.get("name")?.as_str()?.to_owned(),
                        i.get("pluginId")?.as_str()?.to_owned(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let declared = read_variables(dashboard, substitute);
    let values: HashMap<String, String> = declared
        .iter()
        .filter_map(|(name, value)| Some((name.clone(), value.clone()?)))
        .collect();
    let time = |key: &str| {
        dashboard
            .pointer(&format!("/time/{key}"))
            .and_then(Value::as_str)
            .unwrap_or(if key == "to" { "now" } else { "now-6h" })
            .to_owned()
    };
    let mut notes = Vec::new();
    let range = range_of(&time("from"), &time("to"));
    if range.is_none() {
        notes.push(format!(
            "The dashboard's time range ({} to {}) is not a window back from now: its blocks show the last {}.",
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
        inputs,
        filler: Filler {
            values: &values,
            used: BTreeMap::new(),
        },
        range: range.filter(|r| r != metrics::DEFAULT_RANGE),
        refresh,
        columns: 6,
        notes,
    };
    let panels = panels_in_order(dashboard);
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
    let used = std::mem::take(&mut context.filler.used);
    let mut notes = context.notes;
    let variables: Vec<Variable> = used.into_iter().map(|(name, value)| Variable { name, value }).collect();
    let left: Vec<String> = variables
        .iter()
        .filter(|v| v.value.is_none())
        .map(|v| format!("${}", v.name))
        .collect();
    if !left.is_empty() {
        notes.push(format!(
            "{} {} left as written: put {} in the queries that use {}.",
            left.join(", "),
            if left.len() == 1 { "is" } else { "are" },
            if left.len() == 1 { "its value" } else { "their values" },
            if left.len() == 1 { "it" } else { "them" },
        ));
    }
    let mut doc = PageDoc {
        title,
        origin: Origin::User,
        template: None,
        columns: 6,
        created: 0,
        blocks,
    };
    crate::profile::clean_page_blocks(&mut doc.blocks, doc.columns)?;
    let yaml = pages::to_yaml(&doc)?;
    Ok(Imported {
        doc,
        yaml,
        panels: panels.len(),
        variables,
        notes,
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
    let mut value = json!({ "title": doc.title, "columns": doc.columns, "blocks": blocks });
    pages::prune(&mut value);
    let body = yaml_serde::to_string(&value).map_err(|e| e.to_string())?;
    Ok(format!(
        "# The monitoring blocks of “{}”, from AVA: a page's YAML (page_write takes it, or paste its blocks into a page).\n{body}",
        doc.title
    ))
}

/// Writes an imported dashboard as a new page of the project, named after it (or `title`).
pub fn create(
    store: &Store,
    project_id: &str,
    imported: Imported,
    title: Option<&str>,
    origin: Origin,
) -> Result<Page> {
    let mut doc = imported.doc;
    if let Some(title) = title.map(str::trim).filter(|t| !t.is_empty()) {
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

// The UI's commands.

/// What a dashboard's JSON would become, before it is imported.
#[tauri::command]
pub fn grafana_preview(json: String, substitute: bool) -> Result<Imported> {
    import(&json, substitute)
}

/// Imports a dashboard's JSON as a new page of the project.
#[tauri::command]
pub fn import_grafana_page(
    store: State<'_, Store>,
    project_id: String,
    json: String,
    substitute: bool,
    title: Option<String>,
) -> Result<Page> {
    let imported = import(&json, substitute)?;
    create(&store, &project_id, imported, title.as_deref(), Origin::User)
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

    const CHECKOUT: &str = include_str!("../fixtures/grafana/checkout-service.json");

    #[test]
    fn imports_a_grafana_dashboard() {
        let imported = import(CHECKOUT, true).unwrap();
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
        let block = |title: &str| {
            doc.blocks
                .iter()
                .find(|b| b.title.as_deref() == Some(title))
                .unwrap_or_else(|| panic!("no block {title}"))
        };
        // gridPos: 6 of 24 columns and 4 cells high is a 1×1 tile; 12 by 8, half the page and two rows.
        let rps = block("Requests / s");
        assert_eq!((rps.w, rps.h), (2, 1));
        assert_eq!(rps.unit.as_deref(), Some("reqps"));
        assert_eq!(rps.reduce, None, "lastNotNull is the default");
        assert_eq!(
            rps.queries[0].expr,
            "sum(rate(http_requests_total{cluster=\"prod-eu-1\", namespace=~\"(checkout|payments)\"}[$__rate_interval]))"
        );
        assert_eq!(rps.refresh.as_deref(), Some("30s"));
        assert_eq!(rps.range.as_deref(), None, "the dashboard's 6h is the default");
        let errors = block("Error rate");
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
        let cpu = block("CPU");
        assert_eq!(cpu.kind, "metricGauge");
        assert_eq!((cpu.min, cpu.max), (Some(0.0), Some(200.0)));
        // A percentage threshold on a 0…200 gauge.
        assert_eq!(cpu.thresholds[1].value, Some(140.0));
        assert_eq!(cpu.thresholds[1].color, "yellow");
        let by_status = block("Requests by status");
        assert_eq!((by_status.w, by_status.h), (3, 2));
        assert_eq!(by_status.queries.len(), 1, "the hidden target is left out");
        assert_eq!(by_status.queries[0].legend.as_deref(), Some("{{status}}"));
        let latency = block("Latency p50 / p99");
        assert_eq!(latency.queries.len(), 2);
        assert_eq!(latency.unit.as_deref(), Some("s"));
        // The collapsed row's panels follow its heading; its table is an instant table.
        let pods = block("Pods");
        assert_eq!(pods.kind, "metricTable");
        assert_eq!((pods.w, pods.h), (6, 2));
        assert!(pods.queries[0].expr.contains("pod=~\".*\""), "{}", pods.queries[0].expr);
        assert_eq!(pods.range.as_deref(), Some("1h"), "its own timeFrom");
        // A heatmap and a Loki panel are notes that say what they were.
        let heatmap = block("Latency distribution");
        assert_eq!(heatmap.kind, "note");
        assert!(heatmap.text.as_deref().unwrap().contains("*heatmap* panel"));
        let logs = block("Errors in the logs");
        assert!(logs.text.as_deref().unwrap().contains("loki"), "{:?}", logs.text);
        let runbook = block("Runbook");
        assert!(
            runbook
                .text
                .as_deref()
                .unwrap()
                .contains("## When the error rate climbs")
        );
        assert!(
            runbook.text.as_deref().unwrap().contains("prod-eu-1"),
            "variables in text too"
        );
        // A variable without a value stays as written, and the report says so.
        let region = block("Traffic by region");
        assert!(region.queries[0].expr.contains("region=\"$region\""));
        assert!(
            imported.notes.iter().any(|n| n.contains("$region")),
            "{:?}",
            imported.notes
        );
        assert!(imported.notes.iter().any(|n| n.contains("Latency distribution")));
        assert_eq!(
            imported
                .variables
                .iter()
                .find(|v| v.name == "cluster")
                .unwrap()
                .value
                .as_deref(),
            Some("prod-eu-1")
        );
        assert_eq!(imported.panels, 14);
        // The YAML reads back as the same page.
        assert!(imported.yaml.contains("kind: metricSeries"), "{}", imported.yaml);
        assert_eq!(pages::from_yaml(&imported.yaml).unwrap(), imported.doc);
    }

    #[test]
    fn leaves_variables_as_written_when_asked() {
        let imported = import(CHECKOUT, false).unwrap();
        let rps = imported
            .doc
            .blocks
            .iter()
            .find(|b| b.title.as_deref() == Some("Requests / s"))
            .unwrap();
        assert!(
            rps.queries[0].expr.contains("cluster=\"$cluster\""),
            "{}",
            rps.queries[0].expr
        );
        assert!(rps.queries[0].expr.contains("[$__rate_interval]"));
        assert!(imported.variables.iter().all(|v| v.value.is_none()));
    }

    #[test]
    fn reads_the_apis_answer_and_old_dashboards() {
        let wrapped = format!("{{\"meta\":{{\"slug\":\"checkout\"}},\"dashboard\":{CHECKOUT}}}");
        assert_eq!(import(&wrapped, true).unwrap().doc.title, "Checkout service");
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
        let doc = import(old, true).unwrap().doc;
        let kinds: Vec<&str> = doc.blocks.iter().map(|b| b.kind.as_str()).collect();
        assert_eq!(kinds, ["heading", "metricSeries", "metricStat"]);
        assert_eq!(doc.blocks[1].w, 3);
        assert_eq!(doc.blocks[1].range.as_deref(), Some("1d"));
        assert_eq!(
            doc.blocks[2]
                .thresholds
                .iter()
                .map(|t| t.color.as_str())
                .collect::<Vec<_>>(),
            ["red", "orange", "green"]
        );
        assert!(import("{\"title\":\"x\"}", true).is_err());
        assert!(import("not json", true).is_err());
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
        let doc = import(long, true).unwrap().doc;
        assert_eq!(doc.blocks[0].range.as_deref(), Some("400d"));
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
                legend: None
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
        let imported = import(CHECKOUT, true).unwrap();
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
        assert!(yaml.contains("queries:") && yaml.contains("thresholds:"), "{yaml}");
        let empty = pages::template_doc("weekly").unwrap();
        assert!(monitoring_yaml(&empty).is_err());
    }
}
