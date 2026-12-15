//! AVA's own agent skills (`skills/` at the repository's root), built into the app and installed for Claude Code
//! (`~/.claude/skills`) and Codex (`~/.codex/skills`). An installed copy that differs from the app's is rewritten when
//! AVA starts, so the skills follow AVA's updates.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::agents::{AgentKind, home};
use crate::logging::LogErr;

type Result<T> = std::result::Result<T, String>;

const SKILLS: &[(&str, &str)] = &[
    ("draft", include_str!("../../../../skills/draft/SKILL.md")),
    ("ava-board", include_str!("../../../../skills/ava-board/SKILL.md")),
    ("ava-memory", include_str!("../../../../skills/ava-memory/SKILL.md")),
    ("ava-design", include_str!("../../../../skills/ava-design/SKILL.md")),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Installed {
    /// Not in the agent's skills folder.
    Missing,
    /// The app's copy.
    Current,
    /// An older or edited copy: AVA rewrites it.
    Outdated,
    /// A link to a folder of its own (a checkout of AVA, for one): left alone.
    Linked,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvaSkill {
    pub name: String,
    pub description: String,
    pub claude: Installed,
    pub codex: Installed,
}

/// The skills folder of an agent that reads skills from one.
fn folder(agent: AgentKind) -> Result<PathBuf> {
    match agent {
        AgentKind::Claude => Ok(home().join(".claude").join("skills")),
        AgentKind::Codex => Ok(home().join(".codex").join("skills")),
        _ => Err("Only Claude Code and Codex take AVA's skills.".into()),
    }
}

fn state(root: &Path, name: &str, body: &str) -> Installed {
    let dir = root.join(name);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Installed::Linked;
    }
    match fs::read_to_string(dir.join("SKILL.md")) {
        Ok(text) if text == body => Installed::Current,
        Ok(_) => Installed::Outdated,
        Err(_) => Installed::Missing,
    }
}

/// The `description` of a skill's front matter.
fn description(body: &str) -> String {
    body.lines()
        .find_map(|line| line.strip_prefix("description:"))
        .map(|d| d.trim().to_owned())
        .unwrap_or_default()
}

fn write(root: &Path, name: &str, body: &str) -> Result<()> {
    let dir = root.join(name);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    fs::write(dir.join("SKILL.md"), body).map_err(|e| format!("Could not write the skill {name}: {e}"))
}

#[tauri::command]
pub fn ava_skills() -> Vec<AvaSkill> {
    let claude = folder(AgentKind::Claude).ok();
    let codex = folder(AgentKind::Codex).ok();
    let of = |root: &Option<PathBuf>, name: &str, body: &str| {
        root.as_deref()
            .map_or(Installed::Missing, |root| state(root, name, body))
    };
    SKILLS
        .iter()
        .map(|(name, body)| AvaSkill {
            name: (*name).to_owned(),
            description: description(body),
            claude: of(&claude, name, body),
            codex: of(&codex, name, body),
        })
        .collect()
}

/// Installs every skill for the agent, or brings them up to date; linked ones stay as they are.
#[tauri::command]
pub fn install_ava_skills(agent: AgentKind) -> Result<()> {
    let root = folder(agent)?;
    for (name, body) in SKILLS {
        if state(&root, name, body) != Installed::Linked {
            write(&root, name, body)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn remove_ava_skills(agent: AgentKind) -> Result<()> {
    let root = folder(agent)?;
    for (name, body) in SKILLS {
        if matches!(state(&root, name, body), Installed::Current | Installed::Outdated) {
            fs::remove_dir_all(root.join(name)).map_err(|e| format!("Could not remove the skill {name}: {e}"))?;
        }
    }
    Ok(())
}

/// At launch: rewrites the outdated copies, for agents that have AVA's skills.
pub fn refresh() {
    for agent in [AgentKind::Claude, AgentKind::Codex] {
        let Ok(root) = folder(agent) else { continue };
        for (name, body) in SKILLS {
            if state(&root, name, body) == Installed::Outdated {
                write(&root, name, body).log_err(format!("could not update the {name} skill"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_skill_has_a_name_and_a_description() {
        for (name, body) in SKILLS {
            assert!(body.contains(&format!("name: {name}\n")), "{name}: front matter name");
            assert!(!description(body).is_empty(), "{name}: description");
        }
    }

    #[cfg(unix)]
    #[test]
    fn installs_updates_and_leaves_links_alone() {
        let root = std::env::temp_dir().join(format!("ava-skills-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        assert_eq!(state(&root, "draft", "v2"), Installed::Missing);
        write(&root, "draft", "v1").unwrap();
        assert_eq!(state(&root, "draft", "v2"), Installed::Outdated);
        write(&root, "draft", "v2").unwrap();
        assert_eq!(state(&root, "draft", "v2"), Installed::Current);
        std::os::unix::fs::symlink(root.join("draft"), root.join("linked")).unwrap();
        assert_eq!(state(&root, "linked", "v2"), Installed::Linked);
        fs::remove_dir_all(&root).unwrap();
    }
}
