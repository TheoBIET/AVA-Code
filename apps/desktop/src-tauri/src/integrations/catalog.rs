//! The services AVA can connect (`catalog.json`, compiled in): what each needs (its keys, where to create them) and
//! the MCP server it offers. Every config entry AVA writes is built from here, never from what the UI sends.

use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySpec {
    pub name: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
}

/// An integration's MCP server: a remote one, with the header that carries its key (`format` with `{KEY}`), or a
/// command, with the keys it reads from its environment.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Server {
    Remote {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        header: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        format: Option<String>,
    },
    Local {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub domain: String,
    pub keys: Vec<KeySpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<Server>,
    /// What identifies the same server already in a `.mcp.json`: a package name, a URL's host.
    #[serde(default)]
    pub matches: Vec<String>,
}

static CATALOG: LazyLock<Vec<Entry>> =
    LazyLock::new(|| serde_json::from_str(include_str!("catalog.json")).expect("catalog.json is valid"));

pub fn all() -> &'static [Entry] {
    &CATALOG
}

pub fn get(id: &str) -> Option<&'static Entry> {
    CATALOG.iter().find(|e| e.id == id)
}

impl Entry {
    /// Its server as `.mcp.json` declares it, each key as `${KEY}`: nothing secret, the file can be committed.
    pub fn mcp_entry(&self) -> Option<Value> {
        match self.server.as_ref()? {
            Server::Remote { url, header, format } => {
                let mut entry = json!({ "type": "http", "url": url });
                if let (Some(header), Some(format), Some(key)) = (header, format, self.keys.first()) {
                    entry["headers"] = json!({ header: format.replace("{KEY}", &format!("${{{}}}", key.name)) });
                }
                Some(entry)
            }
            Server::Local { command, args, env } => {
                let mut entry = json!({ "command": command, "args": args });
                if !env.is_empty() {
                    let vars: Map<String, Value> = env
                        .iter()
                        .map(|k| (k.clone(), Value::String(format!("${{{k}}}"))))
                        .collect();
                    entry["env"] = Value::Object(vars);
                }
                Some(entry)
            }
        }
    }

    /// Whether a `.mcp.json` entry runs this integration's server: its URL's host, or a word of its command line (a
    /// package, with or without its version), is one of `matches`.
    pub fn matches(&self, entry: &Value) -> bool {
        let host = entry
            .get("url")
            .and_then(Value::as_str)
            .and_then(|url| url.split("://").nth(1))
            .and_then(|rest| rest.split(['/', ':']).next());
        let words: Vec<&str> = entry
            .get("args")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .chain(entry.get("command").and_then(Value::as_str))
            .collect();
        self.matches.iter().any(|m| {
            host == Some(m.as_str())
                || words.iter().any(|w| {
                    w.strip_prefix(m.as_str())
                        .is_some_and(|rest| rest.is_empty() || rest.starts_with('@'))
                })
        })
    }
}

/// The catalog, for the UI.
#[tauri::command]
pub fn integrations_catalog() -> Vec<Entry> {
    CATALOG.clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_valid() {
        let mut ids = std::collections::HashSet::new();
        for entry in all() {
            assert!(super::super::valid_id(&entry.id), "{}", entry.id);
            assert!(ids.insert(&entry.id), "{} twice", entry.id);
            assert!(!entry.keys.is_empty(), "{} has no key", entry.id);
            for key in &entry.keys {
                assert!(super::super::valid_key(&key.name), "{}", key.name);
            }
            if let Some(server) = entry.mcp_entry() {
                assert!(!entry.matches.is_empty(), "{} has nothing to match", entry.id);
                let text = server.to_string();
                for part in text.split("${").skip(1) {
                    let name = part.split('}').next().unwrap_or_default();
                    assert!(entry.keys.iter().any(|k| k.name == name), "{}: {name}", entry.id);
                }
            }
        }
    }

    #[test]
    fn writes_mcp_entries() {
        assert_eq!(
            get("linear").unwrap().mcp_entry().unwrap(),
            json!({ "type": "http", "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "Bearer ${LINEAR_API_KEY}" } })
        );
        assert_eq!(
            get("sentry").unwrap().mcp_entry().unwrap(),
            json!({ "command": "npx", "args": ["-y", "@sentry/mcp-server@latest"], "env": { "SENTRY_AUTH_TOKEN": "${SENTRY_AUTH_TOKEN}" } })
        );
        assert!(get("vercel").unwrap().mcp_entry().is_none());
    }

    #[test]
    fn matches_servers_already_there() {
        let railway = get("railway").unwrap();
        assert!(railway.matches(&json!({ "command": "npx", "args": ["-y", "@railway/mcp-server"] })));
        assert!(railway.matches(&json!({ "command": "npx", "args": ["-y", "@railway/cli@4", "mcp"] })));
        assert!(!railway.matches(&json!({ "command": "npx", "args": ["shadcn@latest", "mcp"] })));
        let linear = get("linear").unwrap();
        assert!(linear.matches(&json!({ "type": "http", "url": "https://mcp.linear.app/sse" })));
        assert!(!linear.matches(&json!({ "type": "http", "url": "https://example.com/mcp.linear.app" })));
    }
}
