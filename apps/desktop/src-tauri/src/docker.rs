//! The explorer's Docker view, in the manner of VS Code's Docker extension: containers (grouped by Compose project),
//! images, volumes and networks, read from the `docker` command, and their usual actions. Each is marked as the
//! project's or not, from the project's Dockerfiles and Compose files and from Compose's labels; `docker_stats` reads
//! what the running containers use, for the monitoring cards.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DockerOverview {
    /// Why nothing could be read: Docker missing, or its engine stopped.
    pub error: Option<String>,
    pub containers: Vec<Container>,
    pub images: Vec<Image>,
    pub volumes: Vec<Volume>,
    pub networks: Vec<Network>,
    /// What the project holds of Docker; `None` without a project folder.
    pub scope: Option<Scope>,
}

/// The project's Docker files, and the Compose projects they make.
#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Scope {
    pub root: String,
    pub files: Vec<DockerFile>,
    pub compose_projects: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerFile {
    /// Relative to the project's folder.
    pub path: String,
    /// `dockerfile` or `compose`.
    pub kind: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub id: String,
    pub name: String,
    pub image: String,
    /// running, exited, paused, created, restarting, dead.
    pub state: String,
    /// "Up 2 hours", "Exited (0) 3 days ago".
    pub status: String,
    pub ports: Vec<Port>,
    pub compose_project: Option<String>,
    pub compose_service: Option<String>,
    /// Started from the project's files.
    pub in_project: bool,
    #[serde(skip)]
    working_dir: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    /// On this Mac.
    pub host: u16,
    pub container: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created: String,
    /// A container uses it.
    pub in_use: bool,
    pub in_project: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub name: String,
    pub driver: String,
    pub compose_project: Option<String>,
    pub in_project: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    pub id: String,
    pub name: String,
    pub driver: String,
    /// bridge, host and none come with Docker and cannot be removed.
    pub builtin: bool,
    pub in_project: bool,
}

pub(crate) fn docker(args: &[&str]) -> Result<String> {
    let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
    // The PATH of a terminal, not of an app: docker runs helpers of its own, such as docker-credential-osxkeychain for
    // a pull, and fails without them.
    let output = Command::new(program)
        .args(args)
        .env("PATH", crate::agents::program_path())
        .output()
        .map_err(|e| format!("docker did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(explain(String::from_utf8_lossy(&output.stderr).trim()))
    }
}

/// Docker's error, or what to do when its engine is not running (Docker Desktop, OrbStack, Colima stopped).
fn explain(error: &str) -> String {
    let stopped = [
        "Cannot connect to the Docker daemon",
        "docker daemon is not running",
        "failed to connect to the docker API",
        "Is the docker daemon running",
    ];
    if stopped.iter().any(|s| error.contains(s)) {
        "Docker is not running: start Docker Desktop, OrbStack or Colima.".into()
    } else {
        error.to_owned()
    }
}

/// One JSON object a line, as `--format '{{json .}}'` prints them.
fn lines(text: &str) -> Vec<BTreeMap<String, Value>> {
    text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

fn field(row: &BTreeMap<String, Value>, key: &str) -> String {
    row.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

/// `com.docker.compose.project=shop,com.docker.compose.service=web` → its value for `key`.
fn label(labels: &str, key: &str) -> Option<String> {
    labels
        .split(',')
        .find_map(|pair| pair.strip_prefix(key)?.strip_prefix('=').map(str::to_owned))
        .filter(|v| !v.is_empty())
}

/// `0.0.0.0:8080->80/tcp, :::8080->80/tcp` → 8080 → 80, once.
fn ports(text: &str) -> Vec<Port> {
    let mut out: Vec<Port> = Vec::new();
    for mapping in text.split(", ") {
        let Some((host, container)) = mapping.split_once("->") else {
            continue;
        };
        let host = host.rsplit(':').next().and_then(|p| p.parse().ok());
        let container = container.split('/').next().and_then(|p| p.parse().ok());
        if let (Some(host), Some(container)) = (host, container) {
            let port = Port { host, container };
            if !out.contains(&port) {
                out.push(port);
            }
        }
    }
    out
}

const SKIPPED: &[&str] = &[
    "node_modules",
    ".git",
    "target",
    "dist",
    "build",
    ".next",
    "vendor",
    ".venv",
    ".turbo",
];

fn is_compose(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    (name.starts_with("docker-compose") || name.starts_with("compose"))
        && (name.ends_with(".yml") || name.ends_with(".yaml"))
}

fn is_dockerfile(name: &str) -> bool {
    name == "Dockerfile" || name.starts_with("Dockerfile.") || name.ends_with(".Dockerfile") || name == "Containerfile"
}

/// The project's Dockerfiles and Compose files, a few folders deep.
fn docker_files(root: &Path) -> Vec<(PathBuf, &'static str)> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if path.is_dir() {
                if depth < 4 && !SKIPPED.contains(&name.as_str()) {
                    stack.push((path, depth + 1));
                }
            } else if is_compose(&name) {
                out.push((path, "compose"));
            } else if is_dockerfile(&name) {
                out.push((path, "dockerfile"));
            }
        }
    }
    out.sort();
    out
}

/// What a Compose file names: its project (`name:`, else its folder's name) and the images it runs.
fn compose_names(path: &Path) -> (String, Vec<String>) {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let unquote = |v: &str| v.trim().trim_matches(|c| c == '"' || c == '\'').to_owned();
    let project = text
        .lines()
        .find_map(|l| l.strip_prefix("name:").map(unquote))
        .filter(|n| !n.is_empty() && !n.contains('$'))
        .unwrap_or_else(|| {
            let folder = path
                .parent()
                .and_then(Path::file_name)
                .map(|n| n.to_string_lossy().into_owned());
            normalize(&folder.unwrap_or_default())
        });
    let images = text
        .lines()
        .filter(|l| l.starts_with([' ', '\t']))
        .filter_map(|l| l.trim().strip_prefix("image:").map(unquote))
        .filter(|i| !i.is_empty() && !i.contains('$'))
        .collect();
    (project, images)
}

/// Compose's project name for a folder: lowercase, letters, digits, `-` and `_`.
fn normalize(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

/// Marks what belongs to the project: started from its folders, from a Compose project of its own, or from an image
/// its files name or build.
fn mark(overview: &mut DockerOverview, roots: &[PathBuf]) {
    let Some(root) = roots.first() else {
        return;
    };
    let files = docker_files(root);
    let mut projects = BTreeSet::new();
    let mut images = BTreeSet::new();
    for (path, kind) in &files {
        if *kind == "compose" {
            let (project, named) = compose_names(path);
            projects.insert(project);
            images.extend(named);
        }
    }
    // The folder's name: images built by hand are often tagged after it.
    let folder = root
        .file_name()
        .map(|n| normalize(&n.to_string_lossy()))
        .unwrap_or_default();
    if !files.is_empty() && !folder.is_empty() {
        projects.insert(folder.clone());
    }
    let inside = |dir: &str| roots.iter().any(|r| Path::new(dir).starts_with(r));
    let built = |image: &str| {
        let repository = image.split(':').next().unwrap_or(image);
        let base = repository.rsplit('/').next().unwrap_or(repository);
        images.contains(image)
            || images.contains(repository)
            || projects
                .iter()
                .any(|p| base == p || base.starts_with(&format!("{p}-")) || base.starts_with(&format!("{p}_")))
    };
    for c in &mut overview.containers {
        c.in_project = c.working_dir.as_deref().is_some_and(inside)
            || c.compose_project.as_ref().is_some_and(|p| projects.contains(p))
            || (c.compose_project.is_none() && built(&c.image));
    }
    // A Compose project started from the project's folder is the project's, whatever its name.
    let started: Vec<String> = overview
        .containers
        .iter()
        .filter(|c| c.in_project)
        .filter_map(|c| c.compose_project.clone())
        .collect();
    projects.extend(started);
    let built = |image: &str| {
        let repository = image.split(':').next().unwrap_or(image);
        let base = repository.rsplit('/').next().unwrap_or(repository);
        images.contains(image)
            || images.contains(repository)
            || projects
                .iter()
                .any(|p| base == p || base.starts_with(&format!("{p}-")) || base.starts_with(&format!("{p}_")))
    };
    let used: BTreeSet<&str> = overview
        .containers
        .iter()
        .filter(|c| c.in_project)
        .map(|c| c.image.as_str())
        .collect();
    for image in &mut overview.images {
        let name = format!("{}:{}", image.repository, image.tag);
        image.in_project = used.contains(name.as_str())
            || (image.tag == "latest" && used.contains(image.repository.as_str()))
            || built(&name);
    }
    for volume in &mut overview.volumes {
        volume.in_project = volume.compose_project.as_ref().is_some_and(|p| projects.contains(p));
    }
    for network in &mut overview.networks {
        network.in_project = projects.iter().any(|p| network.name.starts_with(&format!("{p}_")));
    }
    overview.scope = Some(Scope {
        root: root.to_string_lossy().into_owned(),
        files: files
            .iter()
            .map(|(path, kind)| DockerFile {
                path: path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned(),
                kind: (*kind).to_owned(),
            })
            .collect(),
        compose_projects: projects.into_iter().collect(),
    });
}

/// The project's folder, its session's, and its sessions': containers started from any of them are the project's.
fn roots(store: &Store, project_id: &str) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(root) = crate::files::root(store, project_id) {
        roots.push(root);
    }
    let path = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .and_then(|p| p.path.clone())
    });
    if let Some(path) = path.map(PathBuf::from) {
        if !roots.contains(&path) {
            roots.push(path.clone());
        }
        // Sessions live next to the project, in `<folder>-sessions` or under `.worktrees`.
        if let Some(name) = path.file_name() {
            roots.push(path.with_file_name(format!("{}-sessions", name.to_string_lossy())));
        }
    }
    roots
}

fn read() -> Result<DockerOverview> {
    let containers: Vec<Container> = lines(&docker(&["ps", "-a", "--no-trunc", "--format", "{{json .}}"])?)
        .iter()
        .map(|r| {
            let labels = field(r, "Labels");
            Container {
                id: field(r, "ID"),
                name: field(r, "Names"),
                image: field(r, "Image"),
                state: field(r, "State"),
                status: field(r, "Status"),
                ports: ports(&field(r, "Ports")),
                compose_project: label(&labels, "com.docker.compose.project"),
                compose_service: label(&labels, "com.docker.compose.service"),
                in_project: false,
                working_dir: label(&labels, "com.docker.compose.project.working_dir"),
            }
        })
        .collect();
    let used: Vec<&str> = containers.iter().map(|c| c.image.as_str()).collect();
    let images = lines(&docker(&["images", "--format", "{{json .}}"])?)
        .iter()
        .map(|r| {
            let (repository, tag) = (field(r, "Repository"), field(r, "Tag"));
            let name = format!("{repository}:{tag}");
            Image {
                in_use: used.iter().any(|u| *u == name || (tag == "latest" && *u == repository)),
                id: field(r, "ID"),
                repository,
                tag,
                size: field(r, "Size"),
                created: field(r, "CreatedSince"),
                in_project: false,
            }
        })
        .collect();
    let volumes = lines(&docker(&["volume", "ls", "--format", "{{json .}}"])?)
        .iter()
        .map(|r| Volume {
            name: field(r, "Name"),
            driver: field(r, "Driver"),
            compose_project: label(&field(r, "Labels"), "com.docker.compose.project"),
            in_project: false,
        })
        .collect();
    let networks = lines(&docker(&["network", "ls", "--format", "{{json .}}"])?)
        .iter()
        .map(|r| {
            let name = field(r, "Name");
            Network {
                builtin: matches!(name.as_str(), "bridge" | "host" | "none"),
                id: field(r, "ID"),
                name,
                driver: field(r, "Driver"),
                in_project: false,
            }
        })
        .collect();
    Ok(DockerOverview {
        error: None,
        containers,
        images,
        volumes,
        networks,
        scope: None,
    })
}

/// Docker on this Mac; with a project, each item says whether it is the project's.
#[tauri::command]
pub async fn docker_overview(
    store: State<'_, Store>,
    project_id: Option<String>,
) -> std::result::Result<DockerOverview, String> {
    let roots = project_id.map(|id| roots(&store, &id)).unwrap_or_default();
    Ok(
        match tauri::async_runtime::spawn_blocking(move || {
            read().map(|mut overview| {
                mark(&mut overview, &roots);
                overview
            })
        })
        .await
        {
            Ok(Ok(overview)) => overview,
            Ok(Err(error)) => DockerOverview {
                error: Some(error),
                ..Default::default()
            },
            Err(e) => DockerOverview {
                error: Some(e.to_string()),
                ..Default::default()
            },
        },
    )
}

/// What a running container uses, at one moment; sizes in bytes.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub id: String,
    /// Percent of one core: 200 is two cores.
    pub cpu: f64,
    pub memory: u64,
    pub memory_limit: u64,
    /// Received and sent since it started.
    pub net_rx: u64,
    pub net_tx: u64,
    pub disk_read: u64,
    pub disk_write: u64,
    pub pids: u32,
}

/// `563.6MiB`, `50.6MB`, `543kB`, `0B` → bytes.
fn bytes(text: &str) -> u64 {
    let text = text.trim();
    let split = text.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let factor: f64 = match unit {
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        "TB" => 1e12,
        "KiB" => 1024.0,
        "MiB" => 1024.0 * 1024.0,
        "GiB" => 1024.0 * 1024.0 * 1024.0,
        "TiB" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => 1.0,
    };
    // Sizes fit in u64 and are never negative.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let value = (number.trim().parse::<f64>().unwrap_or(0.0) * factor).max(0.0) as u64;
    value
}

fn pair(text: &str) -> (u64, u64) {
    let (a, b) = text.split_once('/').unwrap_or((text, ""));
    (bytes(a), bytes(b))
}

fn stats_row(row: &BTreeMap<String, Value>) -> Stats {
    let (memory, memory_limit) = pair(&field(row, "MemUsage"));
    let (net_rx, net_tx) = pair(&field(row, "NetIO"));
    let (disk_read, disk_write) = pair(&field(row, "BlockIO"));
    Stats {
        id: field(row, "Container"),
        cpu: field(row, "CPUPerc").trim_end_matches('%').parse().unwrap_or(0.0),
        memory,
        memory_limit,
        net_rx,
        net_tx,
        disk_read,
        disk_write,
        pids: field(row, "PIDs").parse().unwrap_or(0),
    }
}

/// What every running container uses now (one `docker stats` sample, about a second).
#[tauri::command]
pub async fn docker_stats() -> Result<Vec<Stats>> {
    tauri::async_runtime::spawn_blocking(|| {
        let text = docker(&["stats", "--no-stream", "--no-trunc", "--format", "{{json .}}"])?;
        Ok(lines(&text).iter().map(stats_row).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// An action on a container, a Compose project, an image, a volume or a network.
#[tauri::command]
pub async fn docker_action(kind: String, target: String, action: String) -> Result<()> {
    if target.is_empty() || target.starts_with('-') {
        return Err("Nothing to act on.".into());
    }
    let args: Vec<&str> = match (kind.as_str(), action.as_str()) {
        ("container", "start" | "stop" | "restart" | "pause" | "unpause") => vec!["container", &action, &target],
        ("container", "remove") => vec!["container", "rm", "--force", &target],
        ("compose", "start" | "stop" | "restart" | "down") => vec!["compose", "--project-name", &target, &action],
        ("image", "remove") => vec!["image", "rm", &target],
        ("image", "pull") => vec!["image", "pull", &target],
        ("volume", "remove") => vec!["volume", "rm", &target],
        ("network", "remove") => vec!["network", "rm", &target],
        ("system", "prune") => vec!["system", "prune", "--force"],
        ("composefile", "up" | "down") => {
            let path = Path::new(&target);
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !path.is_absolute() || !path.is_file() || !is_compose(&name) {
                return Err("This is not a Compose file.".into());
            }
            if action == "up" {
                vec!["compose", "--file", &target, "up", "--detach"]
            } else {
                vec!["compose", "--file", &target, "down"]
            }
        }
        _ => return Err(format!("Unknown Docker action {action} on a {kind}.")),
    };
    let args: Vec<String> = args.into_iter().map(str::to_owned).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        docker(&args).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_when_docker_is_stopped() {
        let orbstack = "failed to connect to the docker API at unix:///Users/a/.orbstack/run/docker.sock; check if the \
                        path is correct and if the daemon is running";
        assert!(explain(orbstack).starts_with("Docker is not running"));
        assert_eq!(explain("No such image"), "No such image");
    }

    #[test]
    fn reads_ports_and_labels() {
        assert_eq!(
            ports("0.0.0.0:8080->80/tcp, :::8080->80/tcp, 5432/tcp"),
            vec![Port {
                host: 8080,
                container: 80
            }]
        );
        let labels = "com.docker.compose.project=shop,com.docker.compose.service=web,other=x";
        assert_eq!(label(labels, "com.docker.compose.project").as_deref(), Some("shop"));
        assert_eq!(label(labels, "com.docker.compose.service").as_deref(), Some("web"));
        assert_eq!(label(labels, "com.docker.compose.missing"), None);
    }

    #[test]
    fn reads_stats() {
        let row: BTreeMap<String, Value> = serde_json::from_str(
            r#"{"BlockIO":"1.84GB / 84MB","CPUPerc":"0.48%","Container":"3ec3","MemUsage":"563.6MiB / 4GiB","NetIO":"50.6MB / 543kB","PIDs":"45"}"#,
        )
        .unwrap();
        let stats = stats_row(&row);
        assert!((stats.cpu - 0.48).abs() < 1e-9);
        assert_eq!(stats.memory_limit, 4 * 1024 * 1024 * 1024);
        assert_eq!(stats.net_rx, 50_600_000);
        assert_eq!(stats.net_tx, 543_000);
        assert_eq!(stats.disk_write, 84_000_000);
        assert_eq!(stats.pids, 45);
    }

    #[test]
    fn scopes_to_the_project() {
        let dir = std::env::temp_dir().join(format!("ava-docker-{}", std::process::id()));
        let root = dir.join("Shop Web");
        std::fs::create_dir_all(root.join("apps/api")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::write(root.join("compose.yml"), "services:\n  db:\n    image: postgres:16\n").unwrap();
        std::fs::write(root.join("apps/api/Dockerfile"), "FROM node:22\n").unwrap();
        std::fs::write(root.join("node_modules/x/Dockerfile"), "").unwrap();
        let container = |name: &str, image: &str, project: Option<&str>| Container {
            id: name.into(),
            name: name.into(),
            image: image.into(),
            state: "running".into(),
            status: String::new(),
            ports: vec![],
            compose_project: project.map(str::to_owned),
            compose_service: None,
            in_project: false,
            working_dir: None,
        };
        let mut overview = DockerOverview {
            containers: vec![
                container("db", "postgres:16", Some("shopweb")),
                container("other", "postgres:16", Some("elsewhere")),
                container("api", "shopweb-api:latest", None),
                container("redis", "redis:7", None),
            ],
            ..Default::default()
        };
        mark(&mut overview, std::slice::from_ref(&root));
        let marked: Vec<bool> = overview.containers.iter().map(|c| c.in_project).collect();
        assert_eq!(marked, vec![true, false, true, false]);
        let scope = overview.scope.unwrap();
        assert_eq!(scope.files.len(), 2);
        assert!(scope.compose_projects.contains(&"shopweb".to_owned()));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
