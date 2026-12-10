//! A project's Railway deployment, through the Railway integration's key (in the keychain, see `integrations.rs`) or
//! else the Railway CLI's login, read from its session (`~/.railway/config.json`) on every call. Only the id of the
//! linked Railway project is kept, on the project.

use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{Emitter, State};

use crate::github::{blocking, client};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const API: &str = "https://backboard.railway.com/graphql/v2";
/// Apps started from the Dock get a minimal PATH, so the usual install folders are tried after it.
const CANDIDATES: [&str; 4] = [
    "railway",
    "/opt/homebrew/bin/railway",
    "/usr/local/bin/railway",
    "/usr/bin/railway",
];
/// Railway's published prices (Pro plan), per unit of what `usage` counts: vCPU-minutes, GB-minutes, GB sent.
const CPU_MINUTE: f64 = 20.0 / 43_200.0;
const MEMORY_MINUTE: f64 = 10.0 / 43_200.0;
const DISK_MINUTE: f64 = 0.15 / 43_200.0;
const EGRESS_GB: f64 = 0.05;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CliStatus {
    NotInstalled,
    SignedOut,
    Ready,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RailwayProject {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RailwayService {
    pub id: String,
    pub name: String,
    /// Railway's deployment status: `SUCCESS`, `DEPLOYING`, `FAILED`, `CRASHED`, `BUILDING`, `SLEEPING`…
    pub status: Option<String>,
    pub url: Option<String>,
    /// ISO 8601.
    pub deployed_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RailwayEnvironment {
    pub id: String,
    pub name: String,
    pub services: Vec<RailwayService>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub name: String,
    pub environments: Vec<RailwayEnvironment>,
}

/// One figure of the billing period: what was used, and what it costs at Railway's prices.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Total {
    /// `cpu`, `memory`, `network`, `disk`.
    pub kind: String,
    pub used: f64,
    pub cost: f64,
    /// At the end of the period, as Railway estimates.
    pub estimated: Option<f64>,
    pub estimated_cost: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// ISO 8601: the first day of the period.
    pub since: String,
    /// One value per day since then.
    pub cpu: Vec<f64>,
    pub memory: Vec<f64>,
    pub network_rx: Vec<f64>,
    pub network_tx: Vec<f64>,
    /// Daily cost over the period, from the totals' prices applied to each day.
    pub cost: Vec<f64>,
    pub totals: Vec<Total>,
}

#[tauri::command]
pub async fn railway_status(store: State<'_, Store>) -> Result<CliStatus> {
    if integration_key(&store, None).is_some() {
        return Ok(CliStatus::Ready);
    }
    blocking(|| {
        Ok(match cli_path() {
            None => CliStatus::NotInstalled,
            Some(cli) if token_at(&cli).is_some() => CliStatus::Ready,
            Some(_) => CliStatus::SignedOut,
        })
    })
    .await
}

#[tauri::command]
pub async fn railway_projects(store: State<'_, Store>) -> Result<Vec<RailwayProject>> {
    let key = integration_key(&store, None);
    // `me.projects` holds only the personal ones: those of the account's workspaces come workspace by workspace.
    let data = gql(
        &key,
        "{ me { projects { edges { node { id name } } } workspaces { id } } }",
        json!({}),
    )
    .await?;
    let mut projects = Vec::new();
    collect(&data["me"]["projects"], &mut projects);
    let workspaces: Vec<String> = data["me"]["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| text(&w["id"]))
        .collect();
    for workspace in workspaces {
        let data = gql(
            &key,
            "query($id: String!) { projects(workspaceId: $id) { edges { node { id name } } } }",
            json!({ "id": workspace }),
        )
        .await?;
        collect(&data["projects"], &mut projects);
    }
    projects.sort_by_key(|p| p.name.to_lowercase());
    Ok(projects)
}

/// Adds a connection's projects to `projects`, once each.
fn collect(connection: &Value, projects: &mut Vec<RailwayProject>) {
    for node in nodes(connection) {
        if let (Some(id), Some(name)) = (text(&node["id"]), text(&node["name"]))
            && !projects.iter().any(|p| p.id == id)
        {
            projects.push(RailwayProject { id, name });
        }
    }
}

#[tauri::command]
pub async fn railway_overview(store: State<'_, Store>, project_id: String) -> Result<Overview> {
    let key = integration_key(&store, Some(&project_id));
    let data = gql(
        &key,
        "query($id: String!) { project(id: $id) { name environments { edges { node { id name serviceInstances { edges { node {
            serviceId serviceName
            latestDeployment { status createdAt url staticUrl }
            domains { serviceDomains { domain } customDomains { domain } }
        } } } } } } } }",
        json!({ "id": project_id }),
    )
    .await?;
    Ok(parse_overview(&data["project"]))
}

#[tauri::command]
pub async fn railway_usage(
    store: State<'_, Store>,
    project_id: String,
    environment_id: Option<String>,
) -> Result<Usage> {
    let key = integration_key(&store, Some(&project_id));
    let now = chrono::Utc::now();
    let start = now.format("%Y-%m-01T00:00:00Z").to_string();
    let end = now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    // Each query on its own: a field Railway does not know loses its chart, not the others.
    let series = |measurement: &'static str| {
        let (project_id, environment_id, start, end, key) = (
            project_id.clone(),
            environment_id.clone(),
            start.clone(),
            end.clone(),
            key.clone(),
        );
        async move {
            let data = gql(
                &key,
                "query($p: String!, $e: String, $s: DateTime!, $t: DateTime!, $m: [MetricMeasurement!]!) {
                    metrics(projectId: $p, environmentId: $e, startDate: $s, endDate: $t, measurements: $m,
                        sampleRateSeconds: 86400, averagingWindowSeconds: 86400) { values { ts value } } }",
                json!({ "p": project_id, "e": environment_id, "s": start, "t": end, "m": [measurement] }),
            )
            .await
            .ok()?;
            Some(daily(&data["metrics"][0]["values"]))
        }
    };
    let totals = |measurements: &'static [&'static str], estimated: bool| {
        let (project_id, start, end, key) = (project_id.clone(), start.clone(), end.clone(), key.clone());
        async move {
            let data = if estimated {
                gql(
                    &key,
                    "query($p: String!, $m: [MetricMeasurement!]!) { estimatedUsage(projectId: $p, measurements: $m) { measurement estimatedValue } }",
                    json!({ "p": project_id, "m": measurements }),
                )
                .await
            } else {
                gql(
                    &key,
                    "query($p: String!, $s: DateTime!, $t: DateTime!, $m: [MetricMeasurement!]!) { usage(projectId: $p, startDate: $s, endDate: $t, measurements: $m) { measurement value } }",
                    json!({ "p": project_id, "s": start, "t": end, "m": measurements }),
                )
                .await
            };
            let list = data
                .ok()
                .map(|d| d[if estimated { "estimatedUsage" } else { "usage" }].clone());
            let key = if estimated { "estimatedValue" } else { "value" };
            let mut sums = std::collections::HashMap::<String, f64>::new();
            for row in list.iter().flat_map(|l| l.as_array().into_iter().flatten()) {
                if let (Some(m), Some(v)) = (row["measurement"].as_str(), row[key].as_f64()) {
                    *sums.entry(m.to_owned()).or_default() += v;
                }
            }
            sums
        }
    };
    const MEASURES: &[&str] = &["CPU_USAGE", "MEMORY_USAGE_GB", "NETWORK_TX_GB", "DISK_USAGE_GB"];
    let (cpu, memory, rx, tx, used, estimated) = tokio_join(
        series("CPU_USAGE"),
        series("MEMORY_USAGE_GB"),
        series("NETWORK_RX_GB"),
        series("NETWORK_TX_GB"),
        totals(MEASURES, false),
        totals(MEASURES, true),
    )
    .await;
    let (cpu, memory, network_rx, network_tx) = (
        cpu.unwrap_or_default(),
        memory.unwrap_or_default(),
        rx.unwrap_or_default(),
        tx.unwrap_or_default(),
    );
    let totals = totals_of(&used, &estimated);
    if cpu.is_empty() && memory.is_empty() && network_tx.is_empty() && totals.iter().all(|t| t.used == 0.0) {
        // Nothing came back at all: Railway refused, or the project has no usage yet.
        gql(&key, "{ me { id } }", json!({})).await?;
    }
    let days = cpu.len().max(memory.len()).max(network_tx.len());
    // Per day: a vCPU average held for a day is 1440 vCPU-minutes, memory likewise; network is already in GB.
    let cost = (0..days)
        .map(|i| {
            let at = |v: &[f64]| v.get(i).copied().unwrap_or(0.0);
            at(&cpu) * 1440.0 * CPU_MINUTE + at(&memory) * 1440.0 * MEMORY_MINUTE + at(&network_tx) * EGRESS_GB
        })
        .collect();
    Ok(Usage {
        since: start,
        cpu,
        memory,
        network_rx,
        network_tx,
        cost,
        totals,
    })
}

/// Links a Railway project to the Ava project; `None` unlinks it.
#[tauri::command]
pub fn set_railway_project(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    railway_project_id: Option<String>,
) -> Result<()> {
    let project = store.write(|d| {
        let project = crate::projects::find(d, &project_id)?;
        project.railway_project_id = railway_project_id.filter(|id| !id.trim().is_empty());
        Ok(project.clone())
    })?;
    let _ = app.emit("project-changed", &project);
    Ok(())
}

/// Six futures at once, without a new dependency: they are spawned on Tauri's runtime.
async fn tokio_join<A, B, C, D, E, F>(
    a: impl Future<Output = A> + Send + 'static,
    b: impl Future<Output = B> + Send + 'static,
    c: impl Future<Output = C> + Send + 'static,
    d: impl Future<Output = D> + Send + 'static,
    e: impl Future<Output = E> + Send + 'static,
    f: impl Future<Output = F> + Send + 'static,
) -> (A, B, C, D, E, F)
where
    A: Send + Default + 'static,
    B: Send + Default + 'static,
    C: Send + Default + 'static,
    D: Send + Default + 'static,
    E: Send + Default + 'static,
    F: Send + Default + 'static,
{
    use tauri::async_runtime::spawn;
    let (a, b, c, d, e, f) = (spawn(a), spawn(b), spawn(c), spawn(d), spawn(e), spawn(f));
    (
        a.await.unwrap_or_default(),
        b.await.unwrap_or_default(),
        c.await.unwrap_or_default(),
        d.await.unwrap_or_default(),
        e.await.unwrap_or_default(),
        f.await.unwrap_or_default(),
    )
}

use std::future::Future;

fn totals_of(
    used: &std::collections::HashMap<String, f64>,
    estimated: &std::collections::HashMap<String, f64>,
) -> Vec<Total> {
    let get = |m: &HashMapRef, k: &str| m.get(k).copied();
    type HashMapRef = std::collections::HashMap<String, f64>;
    type Price = fn(f64) -> f64;
    let kinds: [(&str, &str, Price); 4] = [
        ("cpu", "CPU_USAGE", |v| v * CPU_MINUTE),
        ("memory", "MEMORY_USAGE_GB", |v| v * MEMORY_MINUTE),
        ("network", "NETWORK_TX_GB", |v| v * EGRESS_GB),
        ("disk", "DISK_USAGE_GB", |v| v * DISK_MINUTE),
    ];
    kinds
        .iter()
        .map(|(kind, measurement, price)| {
            let u = get(used, measurement).unwrap_or(0.0);
            let e = get(estimated, measurement);
            Total {
                kind: (*kind).to_owned(),
                used: u,
                cost: price(u),
                estimated: e,
                estimated_cost: e.map(price),
            }
        })
        .collect()
}

fn parse_overview(project: &Value) -> Overview {
    let environments = nodes(&project["environments"])
        .filter_map(|env| {
            let services = nodes(&env["serviceInstances"])
                .filter_map(|s| {
                    let deployment = &s["latestDeployment"];
                    let domain = |kind: &str| {
                        s["domains"][kind]
                            .as_array()
                            .and_then(|l| l.first())
                            .and_then(|d| text(&d["domain"]))
                    };
                    let url = domain("customDomains")
                        .or_else(|| domain("serviceDomains"))
                        .or_else(|| text(&deployment["staticUrl"]))
                        .or_else(|| text(&deployment["url"]))
                        .map(|u| if u.contains("://") { u } else { format!("https://{u}") });
                    Some(RailwayService {
                        id: text(&s["serviceId"])?,
                        name: text(&s["serviceName"])?,
                        status: text(&deployment["status"]),
                        url,
                        deployed_at: text(&deployment["createdAt"]),
                    })
                })
                .collect();
            Some(RailwayEnvironment {
                id: text(&env["id"])?,
                name: text(&env["name"])?,
                services,
            })
        })
        .collect();
    Overview {
        name: text(&project["name"]).unwrap_or_default(),
        environments,
    }
}

/// The nodes of a GraphQL connection (`edges { node }`); none when the field is missing.
fn nodes(connection: &Value) -> impl Iterator<Item = &Value> {
    connection["edges"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|edge| &edge["node"])
}

fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn daily(values: &Value) -> Vec<f64> {
    values
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["value"].as_f64())
        .collect()
}

/// The Railway integration's key, from the project linked to `railway_project` if it has one.
fn integration_key(store: &Store, railway_project: Option<&str>) -> Option<String> {
    crate::integrations::key(store, "railway", "RAILWAY_API_TOKEN", |p| {
        railway_project.is_some_and(|id| p.railway_project_id.as_deref() == Some(id))
    })
}

/// A query to Railway's API, with the integration's `key`, else the CLI's login.
async fn gql(key: &Option<String>, query: &str, variables: Value) -> Result<Value> {
    let token = match key {
        Some(key) => key.clone(),
        None => blocking(token).await?,
    };
    let response = client()?
        .post(API)
        .bearer_auth(token)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|e| format!("Could not reach Railway: {e}"))?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err(if key.is_some() {
            "Railway rejected the integration's token: paste a new one in Settings › Integrations.".into()
        } else {
            "Railway rejected the CLI's login: run `railway login` in a terminal.".into()
        });
    }
    let body: Value = response
        .json()
        .await
        .map_err(|e| format!("Railway sent something unexpected: {e}"))?;
    match body.get("data").filter(|d| !d.is_null()) {
        Some(data) => Ok(data.clone()),
        None => {
            let message = body["errors"][0]["message"].as_str().unwrap_or("no answer");
            Err(if message == "Not Authorized" {
                "Railway rejected the CLI's login: run `railway login` in a terminal.".to_owned()
            } else {
                format!("Railway: {message}")
            })
        }
    }
}

fn cli_path() -> Option<PathBuf> {
    CANDIDATES.iter().map(PathBuf::from).find(|p| {
        Command::new(p)
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success())
    })
}

fn config() -> Option<Value> {
    let home = std::env::var_os("HOME")?;
    let text = std::fs::read_to_string(PathBuf::from(home).join(".railway/config.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// The CLI's session token. Its OAuth token lasts an hour: when it is about to expire, `railway whoami` makes the CLI
/// refresh it in its config, and it is read again.
fn token_at(cli: &PathBuf) -> Option<String> {
    let read = |config: &Value| {
        let user = &config["user"];
        let token = text(&user["accessToken"]).or_else(|| text(&user["token"]))?;
        let expires = user["tokenExpiresAt"].as_i64();
        Some((token, expires))
    };
    let now = chrono::Utc::now().timestamp();
    let (token, expires) = read(&config()?)?;
    if expires.is_none_or(|at| at > now + 60) {
        return Some(token);
    }
    let _ = Command::new(cli).arg("whoami").output();
    read(&config()?).map(|(token, _)| token)
}

fn token() -> Result<String> {
    let cli = cli_path().ok_or("The Railway CLI is not installed: run `brew install railway`.")?;
    token_at(&cli).ok_or_else(|| "The Railway CLI is signed out: run `railway login` in a terminal.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_services_with_their_best_url() {
        let project = json!({ "name": "Shop", "environments": { "edges": [{ "node": {
            "id": "e1", "name": "production",
            "serviceInstances": { "edges": [
                { "node": { "serviceId": "s1", "serviceName": "web",
                    "latestDeployment": { "status": "SUCCESS", "createdAt": "2026-05-01T10:00:00Z" },
                    "domains": { "serviceDomains": [{ "domain": "web.up.railway.app" }], "customDomains": [{ "domain": "shop.dev" }] } } },
                { "node": { "serviceId": "s2", "serviceName": "db" } },
            ] } } }] } });
        let overview = parse_overview(&project);
        let services = &overview.environments[0].services;
        assert_eq!(services[0].url.as_deref(), Some("https://shop.dev"));
        assert_eq!(services[0].status.as_deref(), Some("SUCCESS"));
        assert_eq!(services[1].url, None);
        assert_eq!(services[1].status, None);
    }

    #[test]
    fn prices_the_totals() {
        let used = [("CPU_USAGE".to_owned(), 43_200.0)].into_iter().collect();
        let totals = totals_of(&used, &Default::default());
        assert!((totals[0].cost - 20.0).abs() < 1e-9);
        assert_eq!(totals[1].used, 0.0);
    }

    /// Live check with the Railway CLI's login: `cargo test -- --ignored`.
    #[test]
    #[ignore = "network: needs `railway login`"]
    fn lists_projects_live() {
        tauri::async_runtime::block_on(async {
            let data = gql(&None, "{ me { projects { edges { node { id } } } } }", json!({}))
                .await
                .unwrap();
            assert!(nodes(&data["me"]["projects"]).next().is_some());
        });
    }
}
