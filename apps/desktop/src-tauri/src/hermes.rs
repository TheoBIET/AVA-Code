//! The Home's Hermes tab: the Hermes Agent installs on this Mac (Docker containers of `nousresearch/hermes-agent`, or a
//! `~/.hermes` folder) and what one holds: its persona (SOUL.md), memory, configuration and the skills it proposed.
//! Read only: Hermes owns these files.

use std::path::PathBuf;

use serde::Serialize;
use serde_json::Value;

type Result<T> = std::result::Result<T, String>;

const IMAGE: &str = "nousresearch/hermes-agent";
/// Hermes's home inside its container.
const DATA: &str = "/opt/data";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    /// `docker:<container>` or `folder:<path>`.
    pub id: String,
    pub name: String,
    pub running: bool,
    /// The web dashboard on this Mac, when its port is published.
    pub dashboard: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub soul: Option<String>,
    /// MEMORY.md's entries, about the work and the environment.
    pub memory: Vec<String>,
    /// USER.md's entries, about the person.
    pub user: Vec<String>,
    pub config: Option<String>,
    pub model: Option<String>,
    pub pending_skills: Vec<PendingSkill>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingSkill {
    pub id: String,
    pub action: String,
    pub summary: String,
}

#[tauri::command]
pub async fn hermes_installs() -> Result<Vec<Install>> {
    crate::github::blocking(|| {
        let mut installs = Vec::new();
        let rows = crate::docker::docker(&["ps", "-a", "--format", "{{json .}}"]).unwrap_or_default();
        for row in rows.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
            if !text("Image").starts_with(IMAGE) {
                continue;
            }
            let name = text("Names");
            installs.push(Install {
                id: format!("docker:{name}"),
                running: text("State") == "running",
                dashboard: dashboard_port(&text("Ports")).map(|p| format!("http://127.0.0.1:{p}")),
                name,
            });
        }
        let folder = crate::agents::home().join(".hermes");
        if folder.is_dir() {
            installs.push(Install {
                id: format!("folder:{}", folder.display()),
                name: "~/.hermes".into(),
                running: true,
                dashboard: None,
            });
        }
        Ok(installs)
    })
    .await
}

/// The host port published for the dashboard (9119 in the container).
fn dashboard_port(ports: &str) -> Option<String> {
    ports.split(", ").find(|p| p.ends_with("->9119/tcp")).and_then(|p| {
        let host = p.split("->").next()?;
        host.rsplit(':').next().map(str::to_owned)
    })
}

#[tauri::command]
pub async fn hermes_overview(install: String) -> Result<Overview> {
    crate::github::blocking(move || {
        let read = |path: &str| read(&install, path);
        let config = read("config.yaml");
        Ok(Overview {
            soul: read("SOUL.md"),
            memory: entries(read("memories/MEMORY.md")),
            user: entries(read("memories/USER.md")),
            model: config.as_deref().and_then(model),
            config,
            pending_skills: pending(&install),
        })
    })
    .await
}

/// A file of Hermes's home, as text.
fn read(install: &str, path: &str) -> Option<String> {
    if let Some(container) = install.strip_prefix("docker:") {
        crate::docker::docker(&["exec", container, "cat", &format!("{DATA}/{path}")]).ok()
    } else {
        let root = PathBuf::from(install.strip_prefix("folder:")?);
        std::fs::read_to_string(root.join(path)).ok()
    }
}

/// Hermes's memory files hold short entries separated by `§`.
fn entries(text: Option<String>) -> Vec<String> {
    text.unwrap_or_default()
        .split('§')
        .map(|e| e.trim().to_owned())
        .filter(|e| !e.is_empty())
        .collect()
}

/// `model: { default: … }` or `model: …` in config.yaml, without a YAML parser.
fn model(config: &str) -> Option<String> {
    let mut lines = config.lines();
    while let Some(line) = lines.next() {
        if let Some(rest) = line.strip_prefix("model:") {
            let rest = rest.trim();
            if !rest.is_empty() {
                return Some(rest.trim_matches(['"', '\'']).to_owned());
            }
            for inner in lines.by_ref().take_while(|l| l.starts_with(' ')) {
                if let Some(value) = inner.trim().strip_prefix("default:") {
                    return Some(value.trim().trim_matches(['"', '\'']).to_owned());
                }
            }
            return None;
        }
    }
    None
}

/// The skills Hermes wrote and that wait for approval (`pending/skills/*.json`).
fn pending(install: &str) -> Vec<PendingSkill> {
    let text = if let Some(container) = install.strip_prefix("docker:") {
        let script = format!("cat {DATA}/pending/skills/*.json 2>/dev/null");
        crate::docker::docker(&["exec", container, "sh", "-c", &script]).unwrap_or_default()
    } else {
        let Some(root) = install.strip_prefix("folder:") else { return Vec::new() };
        std::fs::read_dir(PathBuf::from(root).join("pending/skills"))
            .map(|dir| {
                dir.flatten()
                    .filter_map(|e| std::fs::read_to_string(e.path()).ok())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default()
    };
    serde_json::Deserializer::from_str(&text)
        .into_iter::<Value>()
        .flatten()
        .map(|v| {
            let text = |key: &str| v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
            PendingSkill { id: text("id"), action: text("action"), summary: text("summary") }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_hermes_files() {
        assert_eq!(dashboard_port("127.0.0.1:9129->9119/tcp").as_deref(), Some("9129"));
        assert_eq!(dashboard_port("").as_deref(), None);
        assert_eq!(entries(Some("a fact\n§\nanother".into())), ["a fact", "another"]);
        assert_eq!(model("agent:\n  x: 1\nmodel:\n  default: gpt-5\n  provider: codex\n").as_deref(), Some("gpt-5"));
        assert_eq!(model("model: claude-opus\n").as_deref(), Some("claude-opus"));
    }
}
