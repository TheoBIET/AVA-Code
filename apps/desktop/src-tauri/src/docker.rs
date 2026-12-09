//! The explorer's Docker view, in the manner of VS Code's Docker extension: containers (grouped by Compose project),
//! images, volumes and networks, read from the `docker` command, and their usual actions.

use std::collections::BTreeMap;
use std::process::Command;

use serde::Serialize;
use serde_json::Value;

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
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub name: String,
    pub driver: String,
    pub compose_project: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Network {
    pub id: String,
    pub name: String,
    pub driver: String,
    /// bridge, host and none come with Docker and cannot be removed.
    pub builtin: bool,
}

fn docker(args: &[&str]) -> Result<String> {
    let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
    let output = Command::new(program)
        .args(args)
        .output()
        .map_err(|e| format!("docker did not run: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if error.contains("Cannot connect to the Docker daemon") || error.contains("docker daemon is not running") {
            Err("Docker is not running.".into())
        } else {
            Err(error)
        }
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
            }
        })
        .collect();
    let volumes = lines(&docker(&["volume", "ls", "--format", "{{json .}}"])?)
        .iter()
        .map(|r| Volume {
            name: field(r, "Name"),
            driver: field(r, "Driver"),
            compose_project: label(&field(r, "Labels"), "com.docker.compose.project"),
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
            }
        })
        .collect();
    Ok(DockerOverview {
        error: None,
        containers,
        images,
        volumes,
        networks,
    })
}

#[tauri::command]
pub async fn docker_overview() -> DockerOverview {
    match tauri::async_runtime::spawn_blocking(read).await {
        Ok(Ok(overview)) => overview,
        Ok(Err(error)) => DockerOverview {
            error: Some(error),
            ..Default::default()
        },
        Err(e) => DockerOverview {
            error: Some(e.to_string()),
            ..Default::default()
        },
    }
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
}
