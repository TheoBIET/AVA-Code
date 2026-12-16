//! Ignored tests that drive the monitoring test stack: a real Grafana, the PostgreSQL it reads and a Prometheus, in
//! Docker (`fixtures/monitoring`). Start it with `pnpm monitoring:stack up`, then
//! `cargo test -- --ignored monitoring_stack`; `pnpm monitoring:stack down` removes it.
//!
//! They do what the user does: add the three kinds of source and test them, export the provisioned dashboard from
//! Grafana's API, import it mapped through Grafana (with an Admin's and a Viewer's token) and directly (PostgreSQL with
//! a read-only role, Prometheus), load the variables' choices and read every block as the page does.

use std::collections::{BTreeMap, HashMap};

use crate::datasources::{DataSource, Resolved, SourceKind, SslMode};
use crate::grafana_proxy::GrafanaDatasource;
use crate::metrics::{GrafanaRef, RunQuery, Window, run_query};
use crate::metrics_vars::{ALL, Variable};
use crate::pages::{PageDoc, PageSource};

const PROJECT: &str = "monitoring-stack";

/// What `pnpm monitoring:stack up` wrote: the stack's addresses and tokens.
fn stack() -> HashMap<String, String> {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures/monitoring/.stack.env");
    let text = std::fs::read_to_string(file).expect("the stack is not up: run `pnpm monitoring:stack up` first");
    text.lines()
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect()
}

fn source(id: &str, kind: SourceKind, secret: Option<&str>) -> Resolved {
    Resolved {
        source: DataSource {
            id: id.into(),
            name: id.into(),
            kind,
            secret_saved: secret.is_some(),
        },
        secret: secret.map(str::to_owned),
    }
}

fn grafana(env: &HashMap<String, String>, token: &str) -> Resolved {
    source(
        "grafana",
        SourceKind::Grafana {
            url: env["AVA_GRAFANA_URL"].clone(),
        },
        Some(&env[token]),
    )
}

fn postgres(env: &HashMap<String, String>) -> Resolved {
    source(
        "archive-db",
        SourceKind::Postgres {
            host: env["AVA_PG_HOST"].clone(),
            port: env["AVA_PG_PORT"].parse().unwrap(),
            database: env["AVA_PG_DATABASE"].clone(),
            user: env["AVA_PG_USER"].clone(),
            sslmode: SslMode::Disable,
            timeout: None,
            max_rows: None,
        },
        Some(&env["AVA_PG_PASSWORD"]),
    )
}

fn prometheus(env: &HashMap<String, String>) -> Resolved {
    source(
        "prometheus",
        SourceKind::Prometheus {
            url: env["AVA_PROMETHEUS_URL"].clone(),
            auth: crate::metrics::Auth::None,
            user: None,
        },
        None,
    )
}

/// The dashboard as the user gets it from Grafana: the API's `{ dashboard, meta }`.
async fn exported(env: &HashMap<String, String>) -> String {
    fetch(env, &format!("/api/dashboards/uid/{}", env["AVA_GRAFANA_DASHBOARD"])).await
}

/// The dashboard as Grafana 13's Export › Export as JSON gives it by default: the V2 resource.
async fn exported_v2(env: &HashMap<String, String>) -> String {
    let path = format!(
        "/apis/dashboard.grafana.app/v2/namespaces/default/dashboards/{}",
        env["AVA_GRAFANA_DASHBOARD"]
    );
    fetch(env, &path).await
}

async fn fetch(env: &HashMap<String, String>, path: &str) -> String {
    reqwest::Client::new()
        .get(format!("{}{path}", env["AVA_GRAFANA_URL"]))
        .bearer_auth(&env["AVA_GRAFANA_VIEWER_TOKEN"])
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .text()
        .await
        .unwrap()
}

/// Where a block's (or a query's, or a variable's) data source runs, as the page resolves it (`lib/dataSources.ts`).
fn run_of(doc: &PageDoc, sources: &[Resolved], uid: &str) -> (Resolved, Option<GrafanaRef>, Option<String>) {
    let entry: &PageSource = doc
        .datasources
        .iter()
        .find(|d| d.uid == uid)
        .unwrap_or_else(|| panic!("{uid} is not in the page's map"));
    let id = entry.source.as_deref().unwrap_or_else(|| panic!("{uid} is not mapped"));
    let resolved = sources.iter().find(|s| s.source.id == id).unwrap().clone();
    let grafana = matches!(resolved.source.kind, SourceKind::Grafana { .. }).then(|| GrafanaRef {
        uid: entry.grafana_uid.clone().unwrap_or_else(|| entry.uid.clone()),
        kind: entry.kind.clone(),
    });
    (resolved, grafana, entry.kind.clone())
}

/// What a block drew: its series' names, its tables' columns and rows, a stat's first value.
#[derive(Debug, Default)]
struct Drawn {
    series: Vec<String>,
    columns: Vec<String>,
    rows: usize,
    first: Option<String>,
}

/// Loads the query variables' choices, then reads every monitoring block as the page does.
async fn render(doc: &mut PageDoc, sources: &[Resolved]) -> BTreeMap<String, Drawn> {
    let page_window = Window::last(doc.range.as_deref(), Some(240)).unwrap();
    let snapshot = doc.clone();
    for i in 0..doc.variables.len() {
        if doc.variables[i].kind != "query" {
            continue;
        }
        let var: &Variable = &doc.variables[i];
        let (resolved, grafana, ds_type) = run_of(&snapshot, sources, var.datasource.as_deref().unwrap());
        let values = crate::metrics::variable_values(
            PROJECT,
            &resolved,
            grafana,
            ds_type,
            var.query.as_deref().unwrap(),
            &doc.variables,
            &page_window,
        )
        .await
        .unwrap_or_else(|e| panic!("${}'s choices: {e}", var.name));
        let options = crate::metrics_vars::options_from(values, var.regex.as_deref()).unwrap();
        assert!(!options.is_empty(), "${} has no choices", var.name);
        doc.variables[i].options = options;
    }
    let mut out = BTreeMap::new();
    for block in doc.blocks.iter().filter(|b| crate::metrics::is_metric(&b.kind)) {
        let title = block.title.clone().unwrap_or_default();
        let window = Window::last(block.range.as_deref().or(doc.range.as_deref()), Some(240)).unwrap();
        let table = block.kind == "metricTable";
        let mut drawn = Drawn::default();
        for (i, query) in block.queries.iter().enumerate() {
            let uid = query.datasource.as_deref().or(block.datasource.as_deref()).unwrap();
            let (resolved, grafana, ds_type) = run_of(doc, sources, uid);
            let run = RunQuery {
                query: query.clone(),
                source: Some(resolved.source.id.clone()),
                grafana,
                ds_type,
            };
            let ran = run_query(PROJECT, &resolved, &run, &window, &doc.variables, table, i)
                .await
                .unwrap_or_else(|e| panic!("“{title}” (query {}, through {}): {e}", i + 1, resolved.source.id));
            drawn.series.extend(ran.series.iter().map(|s| s.name.clone()));
            if drawn.first.is_none() {
                drawn.first = ran
                    .series
                    .first()
                    .and_then(|s| s.points.iter().rev().find_map(|p| p.1))
                    .map(|v| v.to_string())
                    .or_else(|| ran.tables.first()?.rows.first()?.first().map(ToString::to_string));
            }
            for t in &ran.tables {
                drawn.columns = t.columns.iter().map(|c| c.name.clone()).collect();
                drawn.rows += t.rows.len();
            }
        }
        drawn.series.sort();
        drawn.series.dedup();
        assert!(
            !drawn.series.is_empty() || drawn.rows > 0,
            "“{title}” drew nothing through {:?}",
            block.datasource
        );
        out.insert(title, drawn);
    }
    out
}

fn all(doc: &mut PageDoc, name: &str) {
    doc.variables.iter_mut().find(|v| v.name == name).unwrap().current = vec![ALL.into()];
}

/// What every mode must draw, whichever way it reads.
fn check(mode: &str, drawn: &BTreeMap<String, Drawn>) {
    let get = |title: &str| drawn.get(title).unwrap_or_else(|| panic!("{mode}: no “{title}”"));
    assert_eq!(drawn.len(), 18, "{mode}: every monitoring panel: {:?}", drawn.keys());
    assert_eq!(
        get("Products per 5 minutes").series.len(),
        2,
        "{mode}: succeeded and failed"
    );
    assert_eq!(get("INGEST job duration").series.len(), 2, "{mode}: mean and p95");
    assert!(
        get("Delta per collection").series.len() >= 2,
        "{mode}: one per collection"
    );
    assert!(get("Failures by cause").series.len() >= 2, "{mode}: a series per cause");
    assert!(get("CPU by mode").series.len() >= 2, "{mode}: user, system…");
    assert_eq!(
        get("Targets up").first.as_deref(),
        Some("3"),
        "{mode}: Prometheus, node, Grafana"
    );
    let jobs: f64 = get("Jobs in the range").first.as_deref().unwrap().parse().unwrap();
    assert!(jobs > 100.0, "{mode}: $__from and $__to filled: {jobs}");
    assert!(
        get("Stuck jobs").rows > 0,
        "{mode}: the running jobs over $stuck_minutes"
    );
    assert!(get("Latest failures").rows > 0, "{mode}");
    assert!(
        get("Conform collections").first.as_deref().unwrap().contains(" / "),
        "{mode}"
    );
}

#[test]
#[ignore = "needs the monitoring stack: pnpm monitoring:stack up"]
fn monitoring_stack_tests_every_source() {
    let env = stack();
    tauri::async_runtime::block_on(async {
        for token in ["AVA_GRAFANA_ADMIN_TOKEN", "AVA_GRAFANA_VIEWER_TOKEN"] {
            let list = crate::grafana_proxy::datasources(&grafana(&env, token)).await.unwrap();
            let uids: Vec<&str> = list.iter().map(|d| d.uid.as_str()).collect();
            assert!(
                uids.contains(&"P1809F7CD0C75ACF3") && uids.contains(&"ava-test-prometheus"),
                "{token}: {uids:?}"
            );
            let said = crate::datasources::test(PROJECT, &grafana(&env, token)).await.unwrap();
            assert!(said.contains("2 data sources"), "{said}");
        }
        let said = crate::datasources::test(PROJECT, &postgres(&env)).await.unwrap();
        assert!(said.contains("read-only") && !said.contains("superuser"), "{said}");
        let said = crate::datasources::test(PROJECT, &prometheus(&env)).await.unwrap();
        assert!(said.contains("answers"), "{said}");
        // A read can still call a function: the role is what keeps it from the server's files, and the transaction
        // from writing.
        let refused = crate::metrics_sql::run(PROJECT, &postgres(&env), "SELECT pg_read_file('/etc/passwd')")
            .await
            .unwrap_err();
        assert!(refused.contains("permission denied"), "{refused}");
        let refused = crate::metrics_sql::run(PROJECT, &postgres(&env), "SELECT nextval('job_id_seq')")
            .await
            .unwrap_err();
        assert!(
            refused.contains("read-only") || refused.contains("permission denied"),
            "{refused}"
        );
        // A bad token says why.
        let bad = source(
            "grafana",
            SourceKind::Grafana {
                url: env["AVA_GRAFANA_URL"].clone(),
            },
            Some("glsa_nope"),
        );
        let e = crate::datasources::test(PROJECT, &bad).await.unwrap_err();
        assert!(e.contains("refused"), "{e}");
    });
}

#[test]
#[ignore = "needs the monitoring stack: pnpm monitoring:stack up"]
fn monitoring_stack_renders_every_panel_through_grafana_and_directly() {
    let env = stack();
    tauri::async_runtime::block_on(async {
        let json = exported(&env).await;
        for token in ["AVA_GRAFANA_ADMIN_TOKEN", "AVA_GRAFANA_VIEWER_TOKEN"] {
            // Through Grafana: the import maps every data source to the Grafana source by itself.
            let sources = [grafana(&env, token), postgres(&env), prometheus(&env)];
            let listed: Vec<DataSource> = sources.iter().map(|s| s.source.clone()).collect();
            let imported = crate::grafana::import(&json, &listed, None, &BTreeMap::new()).unwrap();
            assert!(
                imported.notes.iter().all(|n| !n.contains("no source")),
                "{:?}",
                imported.notes
            );
            let mut doc = imported.doc;
            assert!(doc.datasources.iter().all(|d| d.source.as_deref() == Some("grafana")));
            let lists: HashMap<String, Vec<GrafanaDatasource>> = [(
                "grafana".to_owned(),
                crate::grafana_proxy::datasources(&sources[0]).await.unwrap(),
            )]
            .into();
            crate::grafana::pick_grafana_uids(&mut doc, &listed, &lists);
            let drawn = render(&mut doc, &sources).await;
            check(token, &drawn);
            all(&mut doc, "collection");
            let with_all = render(&mut doc, &sources).await;
            check(token, &with_all);
            assert!(
                with_all["Delta per collection"].series.len() > drawn["Delta per collection"].series.len(),
                "All reads every collection"
            );
        }
        // Directly: the database with the read-only role, Prometheus' own API.
        let sources = [postgres(&env), prometheus(&env)];
        let listed: Vec<DataSource> = sources.iter().map(|s| s.source.clone()).collect();
        let chosen: BTreeMap<String, String> = [
            ("P1809F7CD0C75ACF3".to_owned(), "archive-db".to_owned()),
            ("ava-test-prometheus".to_owned(), "prometheus".to_owned()),
        ]
        .into();
        let mut doc = crate::grafana::import(&json, &listed, None, &chosen).unwrap().doc;
        let direct = render(&mut doc, &sources).await;
        check("direct", &direct);
        all(&mut doc, "collection");
        check("direct, All", &render(&mut doc, &sources).await);
        // Grafana 13's default export, the V2 resource, reads the same.
        let mut doc = crate::grafana::import(&exported_v2(&env).await, &listed, None, &chosen)
            .unwrap()
            .doc;
        let v2 = render(&mut doc, &sources).await;
        check("direct, V2", &v2);
        for (title, d) in &direct {
            assert_eq!(
                d.columns, v2[title].columns,
                "“{title}”: the same columns from the V2 export"
            );
        }
        // Both ways draw the same series and columns.
        let mut doc = crate::grafana::import(
            &json,
            &[grafana(&env, "AVA_GRAFANA_ADMIN_TOKEN").source],
            None,
            &BTreeMap::new(),
        )
        .unwrap()
        .doc;
        let lists: HashMap<String, Vec<GrafanaDatasource>> = [(
            "grafana".to_owned(),
            crate::grafana_proxy::datasources(&grafana(&env, "AVA_GRAFANA_ADMIN_TOKEN"))
                .await
                .unwrap(),
        )]
        .into();
        crate::grafana::pick_grafana_uids(&mut doc, &[grafana(&env, "AVA_GRAFANA_ADMIN_TOKEN").source], &lists);
        let proxied = render(&mut doc, &[grafana(&env, "AVA_GRAFANA_ADMIN_TOKEN")]).await;
        // Prometheus' series come and go (a topk, handlers the test itself calls): the database's must match.
        let prometheus_panels = [
            "Targets up",
            "Scrape samples",
            "CPU by mode",
            "HTTP requests by handler",
        ];
        for (title, d) in direct.iter().filter(|(t, _)| !prometheus_panels.contains(&t.as_str())) {
            let p = &proxied[title];
            assert_eq!(d.series, p.series, "“{title}”: the same series both ways");
            assert_eq!(d.columns, p.columns, "“{title}”: the same columns both ways");
        }
    });
}
