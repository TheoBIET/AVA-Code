//! Grafana's dashboards as resources (Grafana 12 and 13: `apiVersion: dashboard.grafana.app/…`) as the classic JSON
//! `grafana.rs` imports. Grafana 13's Export › Export as JSON gives the V2 resource by default (the classic model is
//! under Advanced options): its panels are `elements` placed by a `layout` (a grid, rows, tabs, an auto grid), its
//! queries `DataQuery` kinds, its variables `QueryVariable`… A V0 or V1 resource holds the classic dashboard in `spec`.
//! `lib/grafanaV2.ts` is the browser preview's copy, held to the same answers (`fixtures/grafana/imports.expected.json`).

use serde_json::{Map, Value, json};

/// Grafana's grid is 24 columns wide.
const COLUMNS: f64 = 24.0;
/// An auto grid's panel height in Grafana's cells (its "standard" rows, about 320 px).
const AUTO_HEIGHT: f64 = 9.0;

/// The classic dashboard a resource holds or stands for; `None` when `value` is not a dashboard resource.
pub fn classic_of(value: &Value) -> Option<Value> {
    let api = value.get("apiVersion")?.as_str()?;
    if !api.starts_with("dashboard.grafana.app/") {
        return None;
    }
    let spec = value.get("spec")?.as_object()?;
    let mut out = if spec.contains_key("elements") || spec.contains_key("layout") {
        from_v2(spec)
    } else {
        Value::Object(spec.clone())
    };
    // A resource's name is the dashboard's uid: what a page made from it is found by on the next import.
    if let (Some(map), Some(name)) = (
        out.as_object_mut(),
        value.pointer("/metadata/name").and_then(Value::as_str),
    ) {
        map.entry("uid").or_insert_with(|| json!(name));
    }
    Some(out)
}

fn text<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a str> {
    value?.get(key)?.as_str()
}

/// A V2 dashboard's spec as the classic model.
fn from_v2(spec: &Map<String, Value>) -> Value {
    let elements = spec.get("elements").and_then(Value::as_object);
    let mut panels = Vec::new();
    if let Some(layout) = spec.get("layout") {
        lay_out(layout, elements, 0.0, &mut panels);
    }
    let variables: Vec<Value> = spec
        .get("variables")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(variable)
        .collect();
    let time = spec.get("timeSettings");
    let mut out = Map::new();
    out.insert("title".into(), spec.get("title").cloned().unwrap_or(Value::Null));
    out.insert("panels".into(), Value::Array(panels));
    out.insert("templating".into(), json!({ "list": variables }));
    if let Some(from) = text(time, "from") {
        out.insert(
            "time".into(),
            json!({ "from": from, "to": text(time, "to").unwrap_or("now") }),
        );
    }
    if let Some(refresh) = text(time, "autoRefresh").filter(|r| !r.is_empty()) {
        out.insert("refresh".into(), json!(refresh));
    }
    Value::Object(out)
}

/// A layout's panels put in `out` from Grafana's row `top` down; gives the row under its last panel.
fn lay_out(layout: &Value, elements: Option<&Map<String, Value>>, top: f64, out: &mut Vec<Value>) -> f64 {
    let spec = layout.get("spec");
    let list = |key: &str| {
        spec.and_then(|s| s.get(key))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut bottom = top;
    match layout.get("kind").and_then(Value::as_str).unwrap_or_default() {
        "GridLayout" => {
            for item in list("items") {
                let Some(item) = item.get("spec") else { continue };
                let n = |key: &str, default: f64| item.get(key).and_then(Value::as_f64).unwrap_or(default);
                let (x, y, w, h) = (n("x", 0.0), top + n("y", 0.0), n("width", 12.0), n("height", 8.0));
                if let Some(panel) = panel_of(item.get("element"), elements, x, y, w, h) {
                    out.push(panel);
                }
                bottom = bottom.max(y + h);
            }
        }
        "AutoGridLayout" => {
            let columns = spec
                .and_then(|s| s.get("maxColumnCount"))
                .and_then(Value::as_f64)
                .filter(|c| *c >= 1.0)
                .unwrap_or(3.0)
                .min(COLUMNS);
            let w = (COLUMNS / columns).floor();
            for (i, item) in list("items").iter().enumerate() {
                #[allow(clippy::cast_precision_loss)]
                let i = i as f64;
                let (x, y) = ((i % columns) * w, top + (i / columns).floor() * AUTO_HEIGHT);
                let element = item.pointer("/spec/element");
                if let Some(panel) = panel_of(element, elements, x, y, w, AUTO_HEIGHT) {
                    out.push(panel);
                }
                bottom = bottom.max(y + AUTO_HEIGHT);
            }
        }
        // Rows and tabs: a row heading, its panels under it (a collapsed row's inside it, as Grafana keeps them).
        kind @ ("RowsLayout" | "TabsLayout") => {
            let key = if kind == "RowsLayout" { "rows" } else { "tabs" };
            for row in list(key) {
                let Some(row) = row.get("spec") else { continue };
                let collapsed = row.get("collapse").and_then(Value::as_bool).unwrap_or(false);
                let hidden = row.get("hideHeader").and_then(Value::as_bool).unwrap_or(false);
                let mut heading = json!({
                    "type": "row",
                    "title": text(Some(row), "title").unwrap_or_default(),
                    "collapsed": collapsed,
                    "gridPos": { "x": 0, "y": bottom, "w": COLUMNS, "h": 1 },
                });
                let start = if hidden { bottom } else { bottom + 1.0 };
                let mut inside = Vec::new();
                let end = row
                    .get("layout")
                    .map_or(start, |l| lay_out(l, elements, start, &mut inside));
                if hidden {
                    out.extend(inside);
                    bottom = end;
                } else if collapsed {
                    heading["panels"] = Value::Array(inside);
                    out.push(heading);
                    bottom = start;
                } else {
                    out.push(heading);
                    out.extend(inside);
                    bottom = end;
                }
            }
        }
        _ => {}
    }
    bottom
}

/// The classic `datasource` of a V2 query: its plugin (`group`) and the data source's uid (`datasource.name`).
fn datasource_of(query: &Value) -> Option<Value> {
    let kind = query
        .get("group")
        .and_then(Value::as_str)
        .or_else(|| query.get("kind").and_then(Value::as_str).filter(|k| *k != "DataQuery"));
    let uid = query.pointer("/datasource/name").and_then(Value::as_str);
    match (kind, uid) {
        (_, Some("-- Grafana --" | "grafana")) | (Some("grafana"), None) => {
            Some(json!({ "type": "datasource", "uid": "grafana" }))
        }
        (_, Some(uid @ ("-- Dashboard --" | "-- Mixed --"))) => Some(json!({ "type": "datasource", "uid": uid })),
        (Some(kind), Some(uid)) => Some(json!({ "type": kind, "uid": uid })),
        (None, Some(uid)) => Some(json!({ "uid": uid })),
        (Some(kind), None) => Some(json!({ "type": kind })),
        (None, None) => None,
    }
}

/// The element a layout item points at, as a classic panel at that place.
fn panel_of(
    reference: Option<&Value>,
    elements: Option<&Map<String, Value>>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Option<Value> {
    let name = reference?.get("name")?.as_str()?;
    let element = elements?.get(name)?;
    let spec = element.get("spec").filter(|s| s.is_object())?;
    let mut panel = Map::new();
    for key in ["id", "title", "description", "links", "transparent"] {
        if let Some(v) = spec.get(key) {
            panel.insert(key.into(), v.clone());
        }
    }
    panel.insert("gridPos".into(), json!({ "x": x, "y": y, "w": w, "h": h }));
    if element.get("kind").and_then(Value::as_str) == Some("LibraryPanel") {
        panel.insert(
            "libraryPanel".into(),
            spec.get("libraryPanel").cloned().unwrap_or(json!({})),
        );
        return Some(Value::Object(panel));
    }
    let viz = spec.get("vizConfig");
    let kind = text(viz, "group")
        .or_else(|| text(viz, "kind").filter(|k| *k != "VizConfig"))
        .unwrap_or("timeseries");
    panel.insert("type".into(), json!(kind));
    for key in ["options", "fieldConfig"] {
        if let Some(v) = viz.and_then(|v| v.pointer(&format!("/spec/{key}"))) {
            panel.insert(key.into(), v.clone());
        }
    }
    let data = spec.pointer("/data/spec");
    let mut targets = Vec::new();
    let mut sources: Vec<Value> = Vec::new();
    for q in data
        .and_then(|d| d.get("queries"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(q) = q.get("spec") else { continue };
        let query = q.get("query").cloned().unwrap_or(Value::Null);
        let mut target = query
            .get("spec")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        if let Some(r) = q.get("refId") {
            target.insert("refId".into(), r.clone());
        }
        if q.get("hidden").and_then(Value::as_bool) == Some(true) {
            target.insert("hide".into(), json!(true));
        }
        // Grafana 12.0's V2 (v2alpha1) kept the data source beside the query.
        let source = datasource_of(&query).or_else(|| q.get("datasource").cloned());
        if let Some(source) = source {
            if !sources.contains(&source) {
                sources.push(source.clone());
            }
            target.insert("datasource".into(), source);
        }
        targets.push(Value::Object(target));
    }
    match sources.as_slice() {
        [] => {}
        [one] => {
            panel.insert("datasource".into(), one.clone());
        }
        _ => {
            panel.insert(
                "datasource".into(),
                json!({ "type": "datasource", "uid": "-- Mixed --" }),
            );
        }
    }
    panel.insert("targets".into(), Value::Array(targets));
    let transformations: Vec<Value> = data
        .and_then(|d| d.get("transformations"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let spec = t.get("spec");
            let id = text(Some(t), "group")
                .or_else(|| text(spec, "id"))
                .or_else(|| text(Some(t), "kind").filter(|k| *k != "Transformation"))?;
            let mut out =
                json!({ "id": id, "options": spec.and_then(|s| s.get("options")).cloned().unwrap_or(json!({})) });
            if spec.and_then(|s| s.get("disabled")).and_then(Value::as_bool) == Some(true) {
                out["disabled"] = json!(true);
            }
            Some(out)
        })
        .collect();
    panel.insert("transformations".into(), Value::Array(transformations));
    if let Some(options) = data.and_then(|d| d.get("queryOptions")).and_then(Value::as_object) {
        for key in ["timeFrom", "timeShift", "interval", "maxDataPoints", "hideTimeOverride"] {
            if let Some(v) = options.get(key) {
                panel.insert(key.into(), v.clone());
            }
        }
    }
    Some(Value::Object(panel))
}

/// A V2 variable (`QueryVariable`, `CustomVariable`…) as a classic one (`query`, `custom`…).
fn variable(var: &Value) -> Option<Value> {
    let kind = var.get("kind")?.as_str()?;
    let mut out = var.get("spec")?.as_object()?.clone();
    let classic = match kind {
        "QueryVariable" => "query",
        "CustomVariable" => "custom",
        "TextVariable" => "textbox",
        "ConstantVariable" => "constant",
        "IntervalVariable" => "interval",
        "DatasourceVariable" => "datasource",
        "AdhocVariable" => "adhoc",
        "GroupByVariable" => "groupby",
        other => {
            return Some(json!({ "name": out.get("name"), "type": other.trim_end_matches("Variable").to_lowercase() }));
        }
    };
    out.insert("type".into(), json!(classic));
    let hide = match out.get("hide").and_then(Value::as_str) {
        Some("hideLabel") => 1,
        Some("hideVariable") => 2,
        _ => 0,
    };
    out.insert("hide".into(), json!(hide));
    if classic == "query"
        && let Some(query) = out.get("query").cloned()
    {
        if let Some(source) = datasource_of(&query) {
            out.insert("datasource".into(), source);
        }
        let spec = query.get("spec").cloned().unwrap_or(Value::Null);
        let legacy = spec.get("__legacyStringValue").filter(|s| s.is_string()).cloned();
        out.insert("query".into(), legacy.unwrap_or(spec));
    }
    if classic == "datasource"
        && let Some(plugin) = out.get("pluginId").cloned()
    {
        out.insert("query".into(), plugin);
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn fixture(path: &str) -> String {
        std::fs::read_to_string(format!("{}/fixtures/{path}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    /// Grafana 13's default export of the test stack's dashboard imports as its classic JSON does.
    #[test]
    fn a_v2_export_imports_as_the_classic_dashboard() {
        let classic = crate::grafana::import(
            &fixture("monitoring/grafana/dashboards/archive-operations.json"),
            &[],
            None,
            &BTreeMap::new(),
        )
        .unwrap();
        let v2 = crate::grafana::import(
            &fixture("grafana/archive-operations.v2.json"),
            &[],
            None,
            &BTreeMap::new(),
        )
        .unwrap();
        let (mut a, mut b) = (classic.doc, v2.doc);
        for doc in [&mut a, &mut b] {
            // Grafana keeps no version in a resource's spec, and gives a constant its value as the current one.
            if let Some(origin) = &mut doc.grafana {
                origin.version = None;
            }
            for var in doc.variables.iter_mut().filter(|v| v.kind == "constant") {
                var.current.clear();
            }
            // A table's columns come in the order Grafana writes its renames: alphabetical in a resource.
            for block in &mut doc.blocks {
                block.fields.sort_by(|x, y| x.name.cmp(&y.name));
            }
        }
        assert_eq!(serde_json::to_value(&b).unwrap(), serde_json::to_value(&a).unwrap());
        assert_eq!(v2.notes, classic.notes);
        assert_eq!(v2.panels, classic.panels);
    }

    #[test]
    fn a_v1_resource_is_its_spec() {
        let resource = json!({
            "apiVersion": "dashboard.grafana.app/v1beta1",
            "kind": "Dashboard",
            "metadata": { "name": "ops" },
            "spec": { "title": "Ops", "panels": [] },
        });
        assert_eq!(
            classic_of(&resource),
            Some(json!({ "title": "Ops", "panels": [], "uid": "ops" }))
        );
        assert_eq!(classic_of(&json!({ "dashboard": { "panels": [] } })), None);
    }

    #[test]
    fn lays_out_tabs_auto_grids_and_mixed_panels() {
        let element = |title: &str, sources: &[(&str, &str)]| {
            json!({ "kind": "Panel", "spec": { "title": title, "vizConfig": { "kind": "VizConfig", "group": "stat", "spec": {} },
                "data": { "kind": "QueryGroup", "spec": { "queries": sources.iter().map(|(g, n)| json!({ "kind": "PanelQuery",
                    "spec": { "refId": "A", "query": { "kind": "DataQuery", "group": g, "datasource": { "name": n }, "spec": { "expr": "up" } } } })).collect::<Vec<_>>() } } } })
        };
        let resource = json!({
            "apiVersion": "dashboard.grafana.app/v2",
            "metadata": { "name": "tabs" },
            "spec": {
                "title": "Tabs",
                "elements": {
                    "a": element("A", &[("prometheus", "p1")]),
                    "b": element("B", &[("prometheus", "p1"), ("loki", "l1")]),
                    "c": element("C", &[]),
                },
                "layout": { "kind": "TabsLayout", "spec": { "tabs": [
                    { "kind": "TabsLayoutTab", "spec": { "title": "One", "layout": { "kind": "AutoGridLayout", "spec": {
                        "maxColumnCount": 2,
                        "items": [
                            { "kind": "AutoGridLayoutItem", "spec": { "element": { "kind": "ElementReference", "name": "a" } } },
                            { "kind": "AutoGridLayoutItem", "spec": { "element": { "kind": "ElementReference", "name": "b" } } },
                            { "kind": "AutoGridLayoutItem", "spec": { "element": { "kind": "ElementReference", "name": "c" } } },
                        ] } } } },
                    { "kind": "TabsLayoutTab", "spec": { "title": "Two", "layout": { "kind": "GridLayout", "spec": { "items": [
                        { "kind": "GridLayoutItem", "spec": { "x": 0, "y": 0, "width": 24, "height": 4,
                            "element": { "kind": "ElementReference", "name": "a" } } },
                    ] } } } },
                ] } },
            },
        });
        let dashboard = classic_of(&resource).unwrap();
        let panels = dashboard["panels"].as_array().unwrap();
        let places: Vec<(String, Value)> = panels
            .iter()
            .map(|p| (p["title"].as_str().unwrap().to_owned(), p["gridPos"].clone()))
            .collect();
        assert_eq!(
            places,
            [
                ("One".into(), json!({ "x": 0, "y": 0.0, "w": 24.0, "h": 1 })),
                ("A".into(), json!({ "x": 0.0, "y": 1.0, "w": 12.0, "h": 9.0 })),
                ("B".into(), json!({ "x": 12.0, "y": 1.0, "w": 12.0, "h": 9.0 })),
                ("C".into(), json!({ "x": 0.0, "y": 10.0, "w": 12.0, "h": 9.0 })),
                ("Two".into(), json!({ "x": 0, "y": 19.0, "w": 24.0, "h": 1 })),
                ("A".into(), json!({ "x": 0.0, "y": 20.0, "w": 24.0, "h": 4.0 })),
            ]
        );
        assert_eq!(panels[1]["datasource"], json!({ "type": "prometheus", "uid": "p1" }));
        assert_eq!(panels[2]["datasource"]["uid"], "-- Mixed --");
        assert_eq!(
            panels[2]["targets"][1]["datasource"],
            json!({ "type": "loki", "uid": "l1" })
        );
        assert_eq!(dashboard["uid"], "tabs");
    }
}
