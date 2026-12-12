//! Home's chat: conversations with the lead, the user's own agent (Claude Code or Codex) across every project, with
//! the boards and the vault. The chat itself is `chat.rs`'s, without a project; this keeps the list of conversations
//! to come back to: which agent and account, which folder, the agent's own conversation id to resume, a title.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::agents::AgentKind;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The conversations kept, the most recent first.
const KEPT: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeChat {
    /// The chat's id: its transcript is `chats/<id>.jsonl` in the app data dir.
    pub id: String,
    pub agent: AgentKind,
    /// An account id of the agent; the active one when `None`.
    #[serde(default)]
    pub account: Option<String>,
    /// The folder the agent works in; the home folder when `None`.
    #[serde(default)]
    pub folder: Option<String>,
    /// The agent's own conversation id, to resume it.
    #[serde(default)]
    pub conversation: Option<String>,
    /// What it is about: the first message, shortened.
    #[serde(default)]
    pub title: String,
    pub created_at: u64,
    pub updated_at: u64,
}

fn valid(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn sorted(mut list: Vec<HomeChat>) -> Vec<HomeChat> {
    list.sort_by_key(|c| std::cmp::Reverse(c.updated_at));
    list
}

/// Adds or changes a conversation, and keeps the latest `KEPT`.
fn upsert(list: &mut Vec<HomeChat>, chat: HomeChat) {
    match list.iter_mut().find(|c| c.id == chat.id) {
        Some(existing) => *existing = chat,
        None => list.push(chat),
    }
    if list.len() > KEPT {
        list.sort_by_key(|c| std::cmp::Reverse(c.updated_at));
        list.truncate(KEPT);
    }
}

#[tauri::command]
pub fn home_chats(store: State<'_, Store>) -> Vec<HomeChat> {
    sorted(store.read(|d| d.home_chats.clone()))
}

#[tauri::command]
pub fn home_chat_save(store: State<'_, Store>, chat: HomeChat) -> Result<Vec<HomeChat>> {
    if !valid(&chat.id) {
        return Err("That is not a chat.".into());
    }
    if !matches!(chat.agent, AgentKind::Claude | AgentKind::Codex) {
        return Err(format!("{} has no chat yet.", chat.agent.name()));
    }
    let list = store.write(|d| {
        upsert(&mut d.home_chats, chat);
        Ok(d.home_chats.clone())
    })?;
    Ok(sorted(list))
}

/// Forgets a conversation and its transcript (the agent's own log stays where the agent keeps it).
#[tauri::command]
pub fn home_chat_delete(app: AppHandle, store: State<'_, Store>, id: String) -> Result<Vec<HomeChat>> {
    if !valid(&id) {
        return Err("That is not a chat.".into());
    }
    let list = store.write(|d| {
        d.home_chats.retain(|c| c.id != id);
        Ok(d.home_chats.clone())
    })?;
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::remove_file(dir.join("chats").join(format!("{id}.jsonl")));
    }
    Ok(sorted(list))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str, at: u64) -> HomeChat {
        HomeChat {
            id: id.into(),
            agent: AgentKind::Claude,
            account: None,
            folder: None,
            conversation: None,
            title: String::new(),
            created_at: at,
            updated_at: at,
        }
    }

    #[test]
    fn keeps_the_latest_and_changes_in_place() {
        let mut list = Vec::new();
        for i in 0..(KEPT as u64 + 5) {
            upsert(&mut list, chat(&format!("c{i}"), i));
        }
        assert_eq!(list.len(), KEPT);
        assert!(!list.iter().any(|c| c.id == "c0"));
        let mut changed = chat("c10", 999);
        changed.title = "Plan the week".into();
        upsert(&mut list, changed);
        assert_eq!(list.len(), KEPT);
        assert_eq!(sorted(list)[0].title, "Plan the week");
    }

    #[test]
    fn ids_are_file_names() {
        assert!(valid("home-1f2e"));
        assert!(!valid("../x") && !valid(""));
    }

    #[test]
    fn old_files_load_without_home_chats() {
        let data: crate::store::Data = serde_json::from_str("{}").unwrap();
        assert!(data.home_chats.is_empty());
    }
}
