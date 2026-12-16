//! Starting a team member (WF-3): the runtime it works on, given its identity the way that runtime takes one, and only
//! the memory folders that are its own (WF-2).
//!
//! - Claude Code: `--append-system-prompt`, `--add-dir` on each memory folder, `--model`.
//! - Codex: `developer_instructions`, `notify` (events), the memory folders as writable roots, `--model`.
//! - OpenCode and Kilo: as Claude Code's flags, which opencode/ turns into their config (`instructions`, the memory
//!   folders as allowed outside folders) and `--model` (`provider/model`, an internal provider's too).
//! - Cursor and Antigravity take no system prompt: the identity leads the first prompt.

use std::path::Path;

use tauri::AppHandle;

use crate::agents::AgentKind;
use crate::bots::{self, MemberMemory};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

pub struct Launch {
    pub member: String,
    /// The bot's name.
    pub name: String,
    pub runtime: AgentKind,
    identity: String,
    memory: Option<MemberMemory>,
    model: Option<String>,
}

/// How to start a member of the project's team: refused for a disabled one.
pub fn member(app: &AppHandle, store: &Store, project_id: &str, member_id: &str) -> Result<Launch> {
    let memory = bots::memory_of(app, store, project_id, member_id);
    store.read(|d| {
        let project = d
            .projects
            .iter()
            .find(|p| p.id == project_id)
            .ok_or_else(crate::projects::not_found)?;
        let member = project
            .team
            .members
            .iter()
            .find(|m| m.id == member_id)
            .ok_or("This member is not in the team anymore.")?;
        if !member.enabled {
            return Err("This member is disabled: enable it in the project's Team tab first.".into());
        }
        let bot = bots::bot(d, project, &member.bot_id);
        let runtime = bots::runtime(project, member, bot);
        if crate::agents::find_command(runtime).is_none() {
            return Err(format!("{} is not installed on this Mac.", runtime.name()));
        }
        Ok(Launch {
            member: member.id.clone(),
            name: bot.map_or_else(|| "Agent".into(), |b| b.name.clone()),
            runtime,
            identity: bots::identity(d, project, member, memory.as_ref()),
            model: bots::model(project, member, bot, runtime),
            memory,
        })
    })
}

impl Launch {
    /// The runtime's own flags for the identity, the model and the memory folders.
    pub fn args(&self, claude_json: &Path) -> Vec<String> {
        let folders: Vec<String> = self
            .memory
            .as_ref()
            .map(MemberMemory::folders)
            .unwrap_or_default()
            .into_iter()
            .filter(|f| f.is_dir())
            .map(|f| f.to_string_lossy().into_owned())
            .collect();
        let mut out = Vec::new();
        match self.runtime {
            AgentKind::Claude => {
                if let Some(memory) = &self.memory {
                    crate::memory::trust(claude_json, &memory.vault);
                }
                // `--add-dir` takes several folders: a one-value flag after it ends the list before the prompt.
                for folder in folders {
                    out.push("--add-dir".into());
                    out.push(folder);
                }
                if let Some(model) = &self.model {
                    out.extend(["--model".into(), model.clone()]);
                }
                out.push("--append-system-prompt".into());
                out.push(self.identity.clone());
            }
            AgentKind::Codex => {
                out.push("-c".into());
                out.push(format!("developer_instructions={}", toml_string(&self.identity)));
                out.push("-c".into());
                out.push(crate::events::codex_notify());
                if !folders.is_empty() {
                    let roots: Vec<String> = folders.iter().map(|f| toml_string(f)).collect();
                    out.push("-c".into());
                    out.push(format!("sandbox_workspace_write.writable_roots=[{}]", roots.join(", ")));
                }
                if let Some(model) = &self.model {
                    out.extend(["--model".into(), model.clone()]);
                }
            }
            // Claude Code's flags, made OpenCode's own by opencode/ (nothing to trust in `.claude.json`).
            AgentKind::Kilo | AgentKind::Opencode => {
                if !folders.is_empty() {
                    out.push("--add-dir".into());
                    out.extend(folders);
                }
                if let Some(model) = &self.model {
                    out.extend(["--model".into(), model.clone()]);
                }
                out.push("--append-system-prompt".into());
                out.push(self.identity.clone());
            }
            AgentKind::Cursor | AgentKind::Antigravity => {
                if let Some(model) = &self.model {
                    out.extend(["--model".into(), model.clone()]);
                }
            }
        }
        out
    }

    /// For runtimes without a system prompt, the identity leads the first prompt (the last argument when it is not a
    /// flag), or is the prompt.
    pub fn prompt_first(&self, args: &mut Vec<String>) {
        if !matches!(self.runtime, AgentKind::Cursor | AgentKind::Antigravity) {
            return;
        }
        match args.last_mut().filter(|a| !a.starts_with('-')) {
            Some(prompt) => *prompt = format!("{}\n\n---\n\n{prompt}", self.identity),
            None => args.push(format!("{}\n\nWait for the user's request.", self.identity)),
        }
    }
}

/// A role given to an agent that is no team member (the project's orchestrator), the way its runtime takes one.
pub fn role_args(runtime: AgentKind, role: &str) -> Vec<String> {
    match runtime {
        AgentKind::Claude | AgentKind::Kilo | AgentKind::Opencode => {
            vec!["--append-system-prompt".into(), role.to_owned()]
        }
        AgentKind::Codex => vec!["-c".into(), format!("developer_instructions={}", toml_string(role))],
        AgentKind::Cursor | AgentKind::Antigravity => Vec::new(),
    }
}

/// A TOML basic string: JSON's escapes are TOML's.
fn toml_string(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch(runtime: AgentKind) -> Launch {
        Launch {
            member: "m".into(),
            name: "Developer".into(),
            runtime,
            identity: "You are \"Developer\".\nLine two.".into(),
            memory: None,
            model: Some("opus".into()),
        }
    }

    #[test]
    fn each_runtime_gets_the_identity_its_way() {
        let none = Path::new("/nonexistent/.claude.json");
        let claude = launch(AgentKind::Claude).args(none);
        assert_eq!(
            claude[claude.len() - 2],
            "--append-system-prompt",
            "last, so the prompt is not a folder"
        );
        assert!(claude.contains(&"--model".to_owned()));
        let codex = launch(AgentKind::Codex).args(none);
        assert_eq!(
            codex[1],
            "developer_instructions=\"You are \\\"Developer\\\".\\nLine two.\""
        );
        assert!(codex[3].starts_with("notify="));
        let mut args = vec!["--trust".to_owned(), "Fix the login".to_owned()];
        launch(AgentKind::Cursor).prompt_first(&mut args);
        assert!(args[1].starts_with("You are") && args[1].ends_with("Fix the login"));
        let mut empty = vec!["--trust".to_owned()];
        launch(AgentKind::Antigravity).prompt_first(&mut empty);
        assert_eq!(empty.len(), 2);
        let mut untouched = vec!["Fix".to_owned()];
        launch(AgentKind::Claude).prompt_first(&mut untouched);
        assert_eq!(untouched, vec!["Fix"]);
    }
}
