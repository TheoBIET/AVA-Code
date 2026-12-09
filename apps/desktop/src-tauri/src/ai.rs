//! The AI providers of the Code tab, behind one list: what each can do (ghost text, Ctrl+K…), whether it is installed
//! and signed in, and signing in and out. Each provider stays in its own module (`cursor.rs`, `copilot.rs`, the
//! agents' `commit::ask`, Ollama's `complete.rs`), so one can be replaced without touching the editor.

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::agents::{AgentKind, find_command};
use crate::copilot::{self, Copilot, DeviceCode};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What a provider can do. The editor offers only these: nothing is assumed of a provider.
#[derive(Serialize, Clone, Copy, Default)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    /// Ghost text as you type, Tab takes it.
    pub inline_completion: bool,
    /// Completions read the code after the cursor too.
    pub fill_in_middle: bool,
    /// Several suggestions to go through (⌥] and ⌥[).
    pub cycling: bool,
    /// Ctrl+K.
    pub inline_editing: bool,
    /// Ctrl+K's answer shows as it is written.
    pub streaming: bool,
    pub multi_file_editing: bool,
    pub chat: bool,
    pub code_actions: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: &'static str,
    pub name: &'static str,
    pub capabilities: Capabilities,
    /// How it is reached, and what it cannot do and why.
    pub detail: &'static str,
    /// What leaves the Mac, and to whom.
    pub sends: &'static str,
}

pub const CURSOR: &str = "cursor";
pub const COPILOT: &str = "github-copilot";

/// Every provider, in the order the settings show them: Cursor first, the default.
fn providers() -> Vec<Provider> {
    let edit_only = Capabilities {
        inline_editing: true,
        ..Capabilities::default()
    };
    vec![
        Provider {
            id: CURSOR,
            name: "Cursor",
            capabilities: Capabilities {
                inline_editing: true,
                streaming: true,
                ..Capabilities::default()
            },
            detail: "Through Cursor's official CLI, cursor-agent, on your Cursor plan. Cursor publishes no API for its \
                     Tab completions, so ghost text cannot come from Cursor.",
            sends: "Ctrl+K sends the instruction and the code around the cursor to Cursor.",
        },
        Provider {
            id: COPILOT,
            name: "GitHub Copilot",
            capabilities: Capabilities {
                inline_completion: true,
                fill_in_middle: true,
                cycling: true,
                inline_editing: true,
                streaming: true,
                ..Capabilities::default()
            },
            detail: "Through GitHub's official Copilot language server, on your Copilot plan (Free included): ghost \
                     text as you type, and Ctrl+K through its agent.",
            sends: "The open file and the project's folder name go to GitHub for completions; Ctrl+K sends the \
                    instruction and the code around the cursor.",
        },
        Provider {
            id: "claude",
            name: "Claude Code",
            capabilities: edit_only,
            detail: "Ctrl+K through Claude Code, the account chosen in Coding agents.",
            sends: "Ctrl+K sends the instruction and the code around the cursor to Anthropic.",
        },
        Provider {
            id: "codex",
            name: "Codex",
            capabilities: edit_only,
            detail: "Ctrl+K through Codex, the account chosen in Coding agents.",
            sends: "Ctrl+K sends the instruction and the code around the cursor to OpenAI.",
        },
        Provider {
            id: "ollama",
            name: "Ollama",
            capabilities: Capabilities {
                inline_completion: true,
                fill_in_middle: true,
                ..Capabilities::default()
            },
            detail: "A model on this Mac, served by Ollama: ghost text only, free and private.",
            sends: "Nothing leaves the Mac.",
        },
    ]
}

#[tauri::command]
pub fn ai_providers() -> Vec<Provider> {
    providers()
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub installed: bool,
    /// None when AVA cannot tell (Claude Code and Codex sign in in Coding agents).
    pub signed_in: Option<bool>,
    pub account: Option<String>,
    pub error: Option<String>,
}

/// Whether the provider is installed and signed in; Copilot's server starts if it is not running.
#[tauri::command]
pub async fn ai_provider_status(app: AppHandle, id: String) -> Result<ProviderStatus> {
    if id == "ollama" {
        let running = reqwest::Client::new()
            .get("http://127.0.0.1:11434/api/version")
            .timeout(std::time::Duration::from_secs(2))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success());
        return Ok(ProviderStatus {
            installed: running,
            signed_in: None,
            error: (!running).then(|| "Ollama is not running on this Mac.".to_owned()),
            ..ProviderStatus::default()
        });
    }
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        Ok(match id.as_str() {
            CURSOR => {
                let status = crate::cursor::status(&store);
                ProviderStatus {
                    installed: status.installed,
                    signed_in: status.installed.then_some(status.user.is_some()),
                    account: status.user,
                    error: status.error,
                }
            }
            COPILOT => {
                let status = copilot::status(&store, &app.state::<Copilot>());
                let account = status.account.unwrap_or_default();
                let error = status.error.or_else(|| match account.status.as_str() {
                    "NotAuthorized" => Some("This GitHub account has no Copilot plan.".to_owned()),
                    _ => None,
                });
                ProviderStatus {
                    installed: status.installed,
                    signed_in: status.installed.then_some(account.status == "OK"),
                    account: account.user,
                    error,
                }
            }
            other => {
                let kind = agent(other)?;
                ProviderStatus {
                    installed: find_command(kind).is_some(),
                    ..ProviderStatus::default()
                }
            }
        })
    })
    .await
}

/// The coding agent behind a provider id that is one.
pub fn agent(id: &str) -> Result<AgentKind> {
    match id {
        "claude" => Ok(AgentKind::Claude),
        "codex" => Ok(AgentKind::Codex),
        CURSOR => Ok(AgentKind::Cursor),
        _ => Err(format!("No AI provider {id}.")),
    }
}

/// Signs in: Cursor opens its page in the browser; Copilot answers with GitHub's device code (None: signed in
/// already), finished by `copilot_finish_sign_in`.
#[tauri::command]
pub async fn ai_sign_in(app: AppHandle, id: String) -> Result<Option<DeviceCode>> {
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        match id.as_str() {
            CURSOR => crate::cursor::sign_in(&store).map(|()| None),
            COPILOT => copilot::sign_in(&store, &app.state::<Copilot>()),
            _ => Err("Sign in to this one in Settings → Coding agents.".into()),
        }
    })
    .await
}

#[tauri::command]
pub async fn ai_sign_out(app: AppHandle, id: String) -> Result<()> {
    crate::github::blocking(move || {
        let store = app.state::<Store>();
        match id.as_str() {
            CURSOR => crate::cursor::sign_out(&store),
            COPILOT => copilot::sign_out(&store, &app.state::<Copilot>()),
            _ => Err("Sign out of this one in Settings → Coding agents.".into()),
        }
    })
    .await
}

/// Starts Copilot's server in the background, so the first suggestion does not wait for it.
#[tauri::command]
pub fn ai_warm_up(app: AppHandle, store: State<'_, Store>) {
    if copilot::installed(&store) {
        std::thread::spawn(move || copilot::warm_up(&app.state::<Store>(), &app.state::<Copilot>()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursor_comes_first_and_offers_no_ghost_text() {
        let all = providers();
        assert_eq!(all[0].id, CURSOR);
        assert!(!all[0].capabilities.inline_completion);
        assert!(all[0].capabilities.inline_editing);
        assert!(all.iter().any(|p| p.id == COPILOT && p.capabilities.inline_completion));
    }
}
