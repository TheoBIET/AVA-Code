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
    /// The latest deployment, whose logs the Overview's Railway plate opens.
    pub deployment_id: Option<String>,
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
            latestDeployment { id status createdAt url staticUrl }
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
                        deployment_id: text(&deployment["id"]),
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

/// A volume mounted on a service: where, and how full.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeInfo {
    pub mount_path: String,
    pub size_mb: Option<f64>,
    pub used_mb: Option<f64>,
    /// `READY`, `MIGRATING`, `ERROR`…
    pub state: Option<String>,
}

/// One node of an environment's canvas: a service, a database or a volume.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasNode {
    /// The service's id, or the volume instance's.
    pub id: String,
    /// `service`, `database` or `volume`.
    pub kind: &'static str,
    pub name: String,
    /// What a database runs, read from its image: `postgres`, `mysql`, `redis`, `mongodb`…
    pub engine: Option<String>,
    pub image: Option<String>,
    /// `owner/name` on GitHub.
    pub repo: Option<String>,
    pub status: Option<String>,
    pub deployment_id: Option<String>,
    /// ISO 8601.
    pub deployed_at: Option<String>,
    pub domains: Vec<String>,
    /// The names of the service's own variables, never their values.
    pub variables: Vec<String>,
    /// A volume's service.
    pub service_id: Option<String>,
    pub volume: Option<VolumeInfo>,
    /// The automatic layout: the column, then the place in it.
    pub layer: usize,
    pub row: usize,
}

/// A service reading another's variables (`${{Postgres.DATABASE_URL}}`), or a volume's tie to its service.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CanvasEdge {
    pub from: String,
    pub to: String,
    /// The variables of `from` that reference `to`; none for a volume.
    pub variables: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Canvas {
    pub nodes: Vec<CanvasNode>,
    pub edges: Vec<CanvasEdge>,
}

/// One deployment of a service, with the commit it built.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deployment {
    pub id: String,
    pub status: String,
    /// ISO 8601.
    pub created_at: String,
    /// When it succeeded or failed, for its duration; none while it runs, and for the others.
    pub finished_at: Option<String>,
    pub commit_hash: Option<String>,
    pub commit_message: Option<String>,
    pub author: Option<String>,
    pub branch: Option<String>,
    /// Why it started: `deploy`, `redeploy`, `rollback`, `migrate`…
    pub reason: Option<String>,
    pub can_redeploy: bool,
    pub can_rollback: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentPage {
    pub deployments: Vec<Deployment>,
    /// The cursor of the next page, when there is one.
    pub next: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub timestamp: String,
    pub message: String,
    /// `info`, `warn`, `error`, `debug`.
    pub severity: String,
}

/// A service's last day, one value every half hour.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceMetrics {
    /// vCPU.
    pub cpu: Vec<f64>,
    /// GB.
    pub memory: Vec<f64>,
    pub network_rx: Vec<f64>,
    pub network_tx: Vec<f64>,
}

/// An environment as Railway draws it: its services, databases and volumes, and who reads whose variables.
#[tauri::command]
pub async fn railway_environment(
    store: State<'_, Store>,
    project_id: String,
    environment_id: String,
) -> Result<Canvas> {
    let key = integration_key(&store, Some(&project_id));
    let data = gql(
        &key,
        "query($id: String!) { environment(id: $id) {
            serviceInstances { edges { node {
                serviceId serviceName source { image repo }
                latestDeployment { id status createdAt }
                domains { serviceDomains { domain } customDomains { domain } }
            } } }
            volumeInstances { edges { node { id serviceId mountPath currentSizeMB sizeMB state volume { name } } } }
            variables { edges { node { name serviceId references } } }
        } }",
        json!({ "id": environment_id }),
    )
    .await?;
    Ok(parse_canvas(&data["environment"]))
}

/// A service's deployments in an environment, newest first, a page at a time.
#[tauri::command]
pub async fn railway_deployments(
    store: State<'_, Store>,
    project_id: String,
    environment_id: String,
    service_id: String,
    after: Option<String>,
) -> Result<DeploymentPage> {
    let key = integration_key(&store, Some(&project_id));
    let data = gql(
        &key,
        "query($input: DeploymentListInput!, $after: String) { deployments(first: 20, after: $after, input: $input) {
            pageInfo { hasNextPage endCursor }
            edges { node { id status createdAt statusUpdatedAt canRedeploy canRollback meta creator { name } } }
        } }",
        json!({
            "input": { "projectId": project_id, "environmentId": environment_id, "serviceId": service_id },
            "after": after,
        }),
    )
    .await?;
    Ok(parse_deployments(&data["deployments"]))
}

/// A deployment's build or deploy logs (`kind`), the last 2000 lines, or those since `since` (ISO 8601) to follow it.
#[tauri::command]
pub async fn railway_logs(
    store: State<'_, Store>,
    project_id: String,
    deployment_id: String,
    kind: String,
    since: Option<String>,
) -> Result<Vec<LogLine>> {
    let key = integration_key(&store, Some(&project_id));
    let field = if kind == "build" { "buildLogs" } else { "deploymentLogs" };
    let data = gql(
        &key,
        &format!(
            "query($id: String!, $since: DateTime) {{ {field}(deploymentId: $id, limit: 2000, startDate: $since) {{
                timestamp message severity attributes {{ key value }} }} }}"
        ),
        json!({ "id": deployment_id, "since": since }),
    )
    .await?;
    Ok(parse_logs(&data[field]))
}

/// CPU, memory and network of a service over the last 24 hours, in one call.
#[tauri::command]
pub async fn railway_service_metrics(
    store: State<'_, Store>,
    project_id: String,
    environment_id: String,
    service_id: String,
) -> Result<ServiceMetrics> {
    let key = integration_key(&store, Some(&project_id));
    let start = (chrono::Utc::now() - chrono::Duration::hours(24)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let data = gql(
        &key,
        "query($p: String!, $e: String, $s: String, $t: DateTime!) {
            metrics(projectId: $p, environmentId: $e, serviceId: $s, startDate: $t,
                sampleRateSeconds: 1800, averagingWindowSeconds: 1800,
                measurements: [CPU_USAGE, MEMORY_USAGE_GB, NETWORK_RX_GB, NETWORK_TX_GB]) { measurement values { ts value } } }",
        json!({ "p": project_id, "e": environment_id, "s": service_id, "t": start }),
    )
    .await?;
    let mut metrics = ServiceMetrics::default();
    for result in data["metrics"].as_array().into_iter().flatten() {
        let values = daily(&result["values"]);
        match result["measurement"].as_str() {
            Some("CPU_USAGE") => metrics.cpu = values,
            Some("MEMORY_USAGE_GB") => metrics.memory = values,
            Some("NETWORK_RX_GB") => metrics.network_rx = values,
            Some("NETWORK_TX_GB") => metrics.network_tx = values,
            _ => {}
        }
    }
    Ok(metrics)
}

/// Redeploys, restarts or rolls back to a deployment (`action`): the UI asks first.
#[tauri::command]
pub async fn railway_deployment_action(
    store: State<'_, Store>,
    project_id: String,
    deployment_id: String,
    action: String,
) -> Result<()> {
    let key = integration_key(&store, Some(&project_id));
    let query = match action.as_str() {
        "redeploy" => "mutation($id: String!) { deploymentRedeploy(id: $id) { id } }",
        "restart" => "mutation($id: String!) { deploymentRestart(id: $id) }",
        "rollback" => "mutation($id: String!) { deploymentRollback(id: $id) }",
        _ => return Err(format!("Unknown Railway action: {action}")),
    };
    gql(&key, query, json!({ "id": deployment_id })).await?;
    Ok(())
}

/// Images that are databases, by what their name holds, and the engine each one is.
const ENGINES: [(&str, &str); 10] = [
    ("postgis", "postgres"),
    ("timescale", "postgres"),
    ("postgres", "postgres"),
    ("mysql", "mysql"),
    ("mariadb", "mariadb"),
    ("redis", "redis"),
    ("valkey", "redis"),
    ("mongo", "mongodb"),
    ("clickhouse", "clickhouse"),
    ("minio", "minio"),
];

/// The database a service runs: from its image, or from its name when it has neither an image nor a repository (the
/// old plugins).
fn engine_of(image: Option<&str>, repo: Option<&str>, name: &str) -> Option<String> {
    let looked = match (image, repo) {
        (Some(image), _) => image.rsplit('/').next().unwrap_or(image),
        (None, None) => name,
        (None, Some(_)) => return None,
    }
    .to_lowercase();
    ENGINES
        .iter()
        .find(|(needle, _)| looked.contains(needle))
        .map(|(_, engine)| (*engine).to_owned())
}

fn parse_canvas(environment: &Value) -> Canvas {
    let mut list: Vec<CanvasNode> = nodes(&environment["serviceInstances"])
        .filter_map(|s| {
            let id = text(&s["serviceId"])?;
            let name = text(&s["serviceName"])?;
            let image = text(&s["source"]["image"]);
            let repo = text(&s["source"]["repo"]);
            let engine = engine_of(image.as_deref(), repo.as_deref(), &name);
            let deployment = &s["latestDeployment"];
            let domains = ["customDomains", "serviceDomains"]
                .iter()
                .flat_map(|kind| s["domains"][*kind].as_array().into_iter().flatten())
                .filter_map(|d| text(&d["domain"]))
                .collect();
            Some(CanvasNode {
                id,
                kind: if engine.is_some() { "database" } else { "service" },
                name,
                engine,
                image,
                repo,
                status: text(&deployment["status"]),
                deployment_id: text(&deployment["id"]),
                deployed_at: text(&deployment["createdAt"]),
                domains,
                variables: Vec::new(),
                service_id: None,
                volume: None,
                layer: 0,
                row: 0,
            })
        })
        .collect();

    let variables: Vec<(Option<String>, String, Vec<String>)> = nodes(&environment["variables"])
        .filter_map(|v| {
            let references = v["references"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(text)
                .collect();
            Some((text(&v["serviceId"]), text(&v["name"])?, references))
        })
        .collect();
    let services: Vec<(String, String)> = list.iter().map(|n| (n.id.clone(), n.name.clone())).collect();
    let mut edges = reference_edges(&services, &variables);
    for node in &mut list {
        node.variables = variables
            .iter()
            .filter(|(service, ..)| service.as_deref() == Some(node.id.as_str()))
            .map(|(_, name, _)| name.clone())
            .collect();
        node.variables.sort();
        node.variables.dedup();
    }

    for v in nodes(&environment["volumeInstances"]) {
        let (Some(id), Some(mount_path)) = (text(&v["id"]), text(&v["mountPath"])) else {
            continue;
        };
        let service_id = text(&v["serviceId"]);
        if let Some(service) = &service_id {
            edges.push(CanvasEdge {
                from: service.clone(),
                to: id.clone(),
                variables: Vec::new(),
            });
        }
        list.push(CanvasNode {
            id,
            kind: "volume",
            name: text(&v["volume"]["name"]).unwrap_or_else(|| mount_path.clone()),
            engine: None,
            image: None,
            repo: None,
            status: None,
            deployment_id: None,
            deployed_at: None,
            domains: Vec::new(),
            variables: Vec::new(),
            service_id,
            volume: Some(VolumeInfo {
                mount_path,
                size_mb: v["sizeMB"].as_f64(),
                used_mb: v["currentSizeMB"].as_f64(),
                state: text(&v["state"]),
            }),
            layer: 0,
            row: 0,
        });
    }

    let index = |id: &str| list.iter().position(|n| n.id == id);
    let places: Vec<Place> = list
        .iter()
        .map(|n| Place {
            name: &n.name,
            // An unmounted volume sits with the databases.
            last: n.kind == "database" || (n.kind == "volume" && n.service_id.is_none()),
            on: n.service_id.as_deref().and_then(index),
        })
        .collect();
    let links: Vec<(usize, usize)> = edges
        .iter()
        .filter(|e| !e.variables.is_empty())
        .filter_map(|e| Some((index(&e.from)?, index(&e.to)?)))
        .collect();
    let spots = layout(&places, &links);
    for (node, (layer, row)) in list.iter_mut().zip(spots) {
        node.layer = layer;
        node.row = row;
    }
    Canvas { nodes: list, edges }
}

/// Who reads whose variables. A reference is `<serviceId>.<VARIABLE>` (Railway resolves the names typed as
/// `${{Postgres.DATABASE_URL}}`), or `Postgres.DATABASE_URL` as typed; a bare `VARIABLE` is the service's own.
fn reference_edges(
    services: &[(String, String)],
    variables: &[(Option<String>, String, Vec<String>)],
) -> Vec<CanvasEdge> {
    let mut found = std::collections::BTreeMap::<(String, String), std::collections::BTreeSet<String>>::new();
    for (from, name, references) in variables {
        let Some(from) = from else { continue };
        for reference in references {
            let reference = reference.trim().trim_start_matches("${{").trim_end_matches("}}").trim();
            let Some((target, _)) = reference.split_once('.') else {
                continue;
            };
            let Some((to, _)) = services.iter().find(|(id, n)| id == target || n == target) else {
                continue;
            };
            if to != from {
                found
                    .entry((from.clone(), to.clone()))
                    .or_default()
                    .insert(name.clone());
            }
        }
    }
    found
        .into_iter()
        .map(|((from, to), names)| CanvasEdge {
            from,
            to,
            variables: names.into_iter().collect(),
        })
        .collect()
}

/// What the layout needs of a node: its name (ties), whether it goes in the last column, the node it hangs under.
struct Place<'a> {
    name: &'a str,
    last: bool,
    on: Option<usize>,
}

/// A layered layout: `(column, row)` per place. Columns by the longest path from what nobody references, so readers
/// sit left of what they read, and databases in the last column; rows by the mean row of what points at them, then
/// by name. A place hung `on` another takes the rows right under it.
fn layout(places: &[Place], edges: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let n = places.len();
    let free: Vec<bool> = places.iter().map(|p| p.on.is_none()).collect();
    let mut layer = vec![0usize; n];
    // Relaxed n times at most, and never past n - 1, so a cycle of references cannot loop.
    for _ in 0..n {
        let mut changed = false;
        for &(a, b) in edges {
            if a != b && free[a] && free[b] && layer[b] < layer[a] + 1 && layer[a] + 1 < n {
                layer[b] = layer[a] + 1;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    let apps = (0..n).any(|i| free[i] && !places[i].last);
    let deepest = (0..n)
        .filter(|&i| free[i])
        .map(|i| layer[i])
        .max()
        .unwrap_or(0)
        .max(usize::from(apps));
    for i in 0..n {
        if free[i] && places[i].last {
            layer[i] = deepest;
        }
    }

    let mut row = vec![0usize; n];
    for column in 0..=deepest {
        let mean = |i: usize, row: &[usize]| {
            let from: Vec<usize> = edges
                .iter()
                .filter(|&&(a, b)| b == i && free[a] && layer[a] < column)
                .map(|&(a, _)| row[a])
                .collect();
            if from.is_empty() {
                f64::INFINITY
            } else {
                from.iter().sum::<usize>() as f64 / from.len() as f64
            }
        };
        let mut members: Vec<usize> = (0..n).filter(|&i| free[i] && layer[i] == column).collect();
        let keys: Vec<f64> = members.iter().map(|&i| mean(i, &row)).collect();
        let mut keyed: Vec<(f64, usize)> = keys.into_iter().zip(members.drain(..)).collect();
        keyed.sort_by(|(ka, a), (kb, b)| {
            ka.total_cmp(kb)
                .then_with(|| places[*a].name.to_lowercase().cmp(&places[*b].name.to_lowercase()))
        });
        let mut next = 0;
        for (_, i) in keyed {
            row[i] = next;
            next += 1;
            let mut hung: Vec<usize> = (0..n).filter(|&j| places[j].on == Some(i)).collect();
            hung.sort_by_key(|&j| places[j].name.to_lowercase());
            for j in hung {
                layer[j] = column;
                row[j] = next;
                next += 1;
            }
        }
    }
    layer.into_iter().zip(row).collect()
}

fn parse_deployments(connection: &Value) -> DeploymentPage {
    let deployments = nodes(connection)
        .filter_map(|d| {
            let status = text(&d["status"])?;
            let meta = &d["meta"];
            Some(Deployment {
                id: text(&d["id"])?,
                finished_at: matches!(status.as_str(), "SUCCESS" | "FAILED")
                    .then(|| text(&d["statusUpdatedAt"]))
                    .flatten(),
                status,
                created_at: text(&d["createdAt"])?,
                commit_hash: text(&meta["commitHash"]),
                commit_message: text(&meta["commitMessage"]),
                author: text(&meta["commitAuthor"]).or_else(|| text(&d["creator"]["name"])),
                branch: text(&meta["branch"]),
                reason: text(&meta["reason"]),
                can_redeploy: d["canRedeploy"].as_bool().unwrap_or(false),
                can_rollback: d["canRollback"].as_bool().unwrap_or(false),
            })
        })
        .collect();
    let page = &connection["pageInfo"];
    DeploymentPage {
        deployments,
        next: page["hasNextPage"]
            .as_bool()
            .unwrap_or(false)
            .then(|| text(&page["endCursor"]))
            .flatten(),
    }
}

fn parse_logs(lines: &Value) -> Vec<LogLine> {
    lines
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|line| {
            let level = line["attributes"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|a| a["key"] == "level")
                .and_then(|a| text(&a["value"]));
            let severity = text(&line["severity"]).or(level).unwrap_or_else(|| "info".to_owned());
            Some(LogLine {
                timestamp: text(&line["timestamp"])?,
                message: line["message"].as_str()?.to_owned(),
                severity: match severity.to_lowercase().as_str() {
                    "err" | "error" | "fatal" | "critical" => "error",
                    "warn" | "warning" => "warn",
                    "debug" | "trace" => "debug",
                    _ => "info",
                }
                .to_owned(),
            })
        })
        .collect()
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
    // Refreshes the token: the read below says whether it worked.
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

    /// An environment as Railway's API answers it (ids shortened): web reads api, api and worker read Postgres,
    /// worker reads Redis by the name typed in Railway, Postgres has a volume.
    fn recorded_environment() -> Value {
        json!({
            "serviceInstances": { "edges": [
                { "node": { "serviceId": "svc-web", "serviceName": "web", "source": { "image": null, "repo": "halden/store-web" },
                    "latestDeployment": { "id": "dep-web", "status": "SUCCESS", "createdAt": "2026-12-10T09:00:00Z" },
                    "domains": { "serviceDomains": [{ "domain": "web-production.up.railway.app" }], "customDomains": [{ "domain": "store.halden.dev" }] } } },
                { "node": { "serviceId": "svc-api", "serviceName": "api", "source": { "image": null, "repo": "halden/store-api" },
                    "latestDeployment": { "id": "dep-api", "status": "SUCCESS", "createdAt": "2026-12-10T08:00:00Z" },
                    "domains": { "serviceDomains": [], "customDomains": [] } } },
                { "node": { "serviceId": "svc-worker", "serviceName": "worker", "source": { "image": null, "repo": "halden/store-api" },
                    "latestDeployment": { "id": "dep-worker", "status": "FAILED", "createdAt": "2026-12-11T07:00:00Z" },
                    "domains": { "serviceDomains": [], "customDomains": [] } } },
                { "node": { "serviceId": "svc-pg", "serviceName": "Postgres", "source": { "image": "ghcr.io/railwayapp-templates/postgres-ssl:17", "repo": null },
                    "latestDeployment": { "id": "dep-pg", "status": "SUCCESS", "createdAt": "2026-10-01T08:00:00Z" },
                    "domains": { "serviceDomains": [], "customDomains": [] } } },
                { "node": { "serviceId": "svc-redis", "serviceName": "Redis", "source": { "image": "redis:8.2.9", "repo": null },
                    "latestDeployment": null, "domains": { "serviceDomains": [], "customDomains": [] } } },
            ] },
            "volumeInstances": { "edges": [
                { "node": { "id": "vol-pg", "serviceId": "svc-pg", "mountPath": "/var/lib/postgresql/data",
                    "currentSizeMB": 876.3, "sizeMB": 5000, "state": "READY", "volume": { "name": "postgres-volume" } } },
            ] },
            "variables": { "edges": [
                { "node": { "name": "API_URL", "serviceId": "svc-web", "references": ["svc-api.RAILWAY_PRIVATE_DOMAIN", "svc-api.PORT"] } },
                { "node": { "name": "DATABASE_URL", "serviceId": "svc-api", "references": ["svc-pg.DATABASE_URL"] } },
                { "node": { "name": "DATABASE_URL", "serviceId": "svc-worker", "references": ["svc-pg.DATABASE_URL"] } },
                { "node": { "name": "REDIS_URL", "serviceId": "svc-worker", "references": ["${{Redis.REDIS_URL}}"] } },
                { "node": { "name": "PGHOST", "serviceId": "svc-pg", "references": ["RAILWAY_PRIVATE_DOMAIN"] } },
                { "node": { "name": "SENTRY_DSN", "serviceId": "svc-api", "references": [] } },
                { "node": { "name": "SHARED_SECRET", "serviceId": null, "references": [] } },
            ] },
        })
    }

    #[test]
    fn reads_an_environment_as_a_canvas() {
        let canvas = parse_canvas(&recorded_environment());
        let node = |id: &str| canvas.nodes.iter().find(|n| n.id == id).unwrap();
        assert_eq!(node("svc-web").kind, "service");
        assert_eq!(
            node("svc-web").domains,
            ["store.halden.dev", "web-production.up.railway.app"]
        );
        assert_eq!(node("svc-pg").kind, "database");
        assert_eq!(node("svc-pg").engine.as_deref(), Some("postgres"));
        assert_eq!(node("svc-redis").engine.as_deref(), Some("redis"));
        assert_eq!(node("svc-redis").status, None);
        assert_eq!(node("svc-worker").deployment_id.as_deref(), Some("dep-worker"));
        assert_eq!(node("svc-api").variables, ["DATABASE_URL", "SENTRY_DSN"]);
        let volume = node("vol-pg");
        assert_eq!(volume.kind, "volume");
        assert_eq!(volume.name, "postgres-volume");
        assert_eq!(volume.service_id.as_deref(), Some("svc-pg"));
        assert_eq!(volume.volume.as_ref().and_then(|v| v.used_mb), Some(876.3));
        // Values never travel: the payload holds names and references only.
        assert!(!serde_json::to_string(&canvas).unwrap().contains("REDIS_URL\":\""));
    }

    #[test]
    fn draws_edges_from_references() {
        let canvas = parse_canvas(&recorded_environment());
        let edge = |from: &str, to: &str| canvas.edges.iter().find(|e| e.from == from && e.to == to);
        assert_eq!(edge("svc-web", "svc-api").unwrap().variables, ["API_URL"]);
        assert_eq!(edge("svc-api", "svc-pg").unwrap().variables, ["DATABASE_URL"]);
        assert_eq!(edge("svc-worker", "svc-redis").unwrap().variables, ["REDIS_URL"]);
        assert!(edge("svc-pg", "vol-pg").unwrap().variables.is_empty());
        // Postgres's own `RAILWAY_PRIVATE_DOMAIN` is no edge.
        assert_eq!(canvas.edges.len(), 5);
    }

    #[test]
    fn references_to_unknown_or_own_services_make_no_edge() {
        let services = [("a".to_owned(), "web".to_owned()), ("b".to_owned(), "api".to_owned())];
        let variables = [
            (Some("a".to_owned()), "X".to_owned(), vec!["a.PORT".to_owned()]),
            (
                Some("a".to_owned()),
                "Y".to_owned(),
                vec!["gone.URL".to_owned(), "PORT".to_owned()],
            ),
            (
                Some("a".to_owned()),
                "Z".to_owned(),
                vec!["api.URL".to_owned(), "b.HOST".to_owned()],
            ),
            (Some("a".to_owned()), "W".to_owned(), vec!["b.PORT".to_owned()]),
            (None, "SHARED".to_owned(), vec!["b.URL".to_owned()]),
        ];
        let edges = reference_edges(&services, &variables);
        assert_eq!(
            edges,
            [CanvasEdge {
                from: "a".into(),
                to: "b".into(),
                variables: vec!["W".into(), "Z".into()]
            }]
        );
    }

    #[test]
    fn lays_readers_left_of_what_they_read() {
        let canvas = parse_canvas(&recorded_environment());
        let spot = |id: &str| {
            let n = canvas.nodes.iter().find(|n| n.id == id).unwrap();
            (n.layer, n.row)
        };
        // web → api → Postgres; worker → Postgres and Redis. Databases share the last column.
        assert_eq!(spot("svc-web"), (0, 0));
        assert_eq!(spot("svc-worker"), (0, 1));
        assert_eq!(spot("svc-api"), (1, 0));
        assert_eq!(spot("svc-pg"), (2, 0));
        assert_eq!(spot("vol-pg"), (2, 1));
        assert_eq!(spot("svc-redis"), (2, 2));
    }

    #[test]
    fn lays_out_cycles_and_lone_databases() {
        let place = |name, last| Place { name, last, on: None };
        // A cycle ends within n columns.
        let spots = layout(&[place("a", false), place("b", false)], &[(0, 1), (1, 0)]);
        assert!(spots.iter().all(|&(layer, _)| layer < 2));
        // Databases alone stay in the first column, by name.
        assert_eq!(
            layout(&[place("redis", true), place("pg", true)], &[]),
            [(0, 1), (0, 0)]
        );
        // A database nobody reads still goes right of the services.
        assert_eq!(layout(&[place("web", false), place("pg", true)], &[]), [(0, 0), (1, 0)]);
    }

    #[test]
    fn reads_deployments_with_their_commit() {
        let page = parse_deployments(&json!({
            "pageInfo": { "hasNextPage": true, "endCursor": "R1BDOlM6MTQ3" },
            "edges": [
                { "node": { "id": "d1", "status": "FAILED", "createdAt": "2026-12-10T12:42:40.326Z",
                    "statusUpdatedAt": "2026-12-10T12:42:54.553Z", "canRedeploy": false, "canRollback": false,
                    "creator": { "name": "dav" },
                    "meta": { "branch": "main", "commitAuthor": "TheoBIET", "commitHash": "302edeacf4f40caba2d231362d007e0f282c241e",
                        "commitMessage": "📦 use pnpm", "reason": "redeploy", "repo": "TheoBIET/theobiet.dev" } } },
                { "node": { "id": "d2", "status": "REMOVED", "createdAt": "2026-05-01T10:34:31.837Z",
                    "statusUpdatedAt": "2026-05-02T10:36:24.078Z", "canRedeploy": true, "canRollback": true,
                    "creator": { "name": "dav" }, "meta": null } },
            ],
        }));
        assert_eq!(page.next.as_deref(), Some("R1BDOlM6MTQ3"));
        let [failed, removed] = &page.deployments[..] else {
            panic!()
        };
        assert_eq!(failed.commit_message.as_deref(), Some("📦 use pnpm"));
        assert_eq!(failed.author.as_deref(), Some("TheoBIET"));
        assert_eq!(failed.finished_at.as_deref(), Some("2026-12-10T12:42:54.553Z"));
        assert_eq!(removed.author.as_deref(), Some("dav"));
        assert_eq!(removed.finished_at, None);
        assert!(removed.can_rollback);
    }

    #[test]
    fn reads_log_lines_and_their_level() {
        let lines = parse_logs(&json!([
            { "timestamp": "2026-12-10T12:42:47.714589976Z", "message": "unpacking archive", "severity": "info", "attributes": [] },
            { "timestamp": "2026-12-10T12:42:48.051998821Z", "message": "error TS2345: Argument of type", "severity": "error", "attributes": [] },
            { "timestamp": "2026-12-10T12:42:49Z", "message": "deprecated", "severity": null, "attributes": [{ "key": "level", "value": "warning" }] },
            { "timestamp": "2026-12-10T12:42:50Z", "message": "", "severity": null, "attributes": [] },
        ]));
        let levels: Vec<&str> = lines.iter().map(|l| l.severity.as_str()).collect();
        assert_eq!(levels, ["info", "error", "warn", "info"]);
        assert_eq!(lines[3].message, "");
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
