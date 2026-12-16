//! Coding agents installed on the machine (Claude Code, Codex) and the accounts they run with.
//!
//! An account is a folder the CLI keeps its login in: `CLAUDE_CONFIG_DIR` for Claude Code, `CODEX_HOME` for Codex,
//! as Orca (MIT) does. The user's own login (`~/.claude`, `~/.codex`) is the default account; each added account
//! gets a folder in the app data dir, sharing settings, skills and plugins with the default one through symlinks.
//! Signing in and launching run the CLI in Terminal, so its own interactive login flow works unchanged.

use crate::wsl::Command;
use crate::wsl::Stdio;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

use crate::logging::LogErr;
use crate::projects::{not_found, now, required};
use crate::quota::{self, Quota, TapStatus};
use crate::store::Store;
use crate::usage::UsageState;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentKind {
    Claude,
    Codex,
    /// Cursor's CLI, `cursor-agent`.
    Cursor,
    /// Google Antigravity's CLI, `agy`.
    Antigravity,
    /// Kilo Code's CLI, `kilo` (a fork of OpenCode: the same command line).
    Kilo,
    /// OpenCode's CLI, `opencode`: any provider its config declares, internal ones included (`provider/model`).
    Opencode,
}

/// How a chat speaks with an agent's CLI, see [`AgentKind::chat_protocol`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChatProtocol {
    StreamJson,
    AppServer,
    Acp,
}

impl AgentKind {
    pub const ALL: [Self; 6] = [
        Self::Claude,
        Self::Codex,
        Self::Cursor,
        Self::Antigravity,
        Self::Kilo,
        Self::Opencode,
    ];

    /// Whether AVA can run it headless (runs, automations, delegations, members started by AVA): Claude Code's `-p`,
    /// Codex's `exec`, OpenCode's and Kilo's `run --format json`.
    pub fn headless(self) -> bool {
        matches!(self, Self::Claude | Self::Codex | Self::Kilo | Self::Opencode)
    }

    /// How a chat speaks with it (chat.rs): Claude Code's stream-json, Codex's app-server, and ACP (the Agent Client
    /// Protocol, `<cli> acp`) for the others: OpenCode, Kilo, Cursor's `cursor-agent acp`, Antigravity's `agy acp`.
    pub fn chat_protocol(self) -> ChatProtocol {
        match self {
            Self::Claude => ChatProtocol::StreamJson,
            Self::Codex => ChatProtocol::AppServer,
            Self::Cursor | Self::Antigravity | Self::Kilo | Self::Opencode => ChatProtocol::Acp,
        }
    }

    /// OpenCode or its fork Kilo: one command line, one config format, one JSON stream (opencode/).
    pub fn opencode_family(self) -> bool {
        matches!(self, Self::Kilo | Self::Opencode)
    }

    /// Takes its instructions as a system prompt AVA can give at launch: Claude Code's `--append-system-prompt`, and
    /// OpenCode's and Kilo's `instructions` (the same flag inside AVA, turned into their config by opencode/).
    pub fn takes_system_prompt(self) -> bool {
        matches!(self, Self::Claude | Self::Kilo | Self::Opencode)
    }

    /// Its id as the rest of AVA writes it (`claude`, `codex`…): the `AVA_AGENT` variable, authors of board changes.
    pub fn slug(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor",
            Self::Antigravity => "antigravity",
            Self::Kilo => "kilo",
            Self::Opencode => "opencode",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::Cursor => "Cursor",
            Self::Antigravity => "Antigravity",
            Self::Kilo => "Kilo",
            Self::Opencode => "OpenCode",
        }
    }

    pub(crate) fn command(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Cursor => "cursor-agent",
            Self::Antigravity => "agy",
            Self::Kilo => "kilo",
            Self::Opencode => "opencode",
        }
    }

    /// The variable that points the CLI at another login folder; `None` when it has none, so one account only.
    fn home_variable(self) -> Option<&'static str> {
        match self {
            Self::Claude => Some("CLAUDE_CONFIG_DIR"),
            Self::Codex => Some("CODEX_HOME"),
            Self::Cursor | Self::Kilo | Self::Opencode => None,
            Self::Antigravity => Some("ANTIGRAVITY_APP_DATA_DIR"),
        }
    }

    /// Whether AVA reads its logs for usage and costs (OpenCode's and Kilo's database through their CLI).
    pub fn tracks_usage(self) -> bool {
        matches!(self, Self::Claude | Self::Codex | Self::Opencode | Self::Kilo)
    }

    /// Where the CLI keeps its login when no folder is set.
    pub fn default_home(self) -> PathBuf {
        home().join(match self {
            Self::Claude => ".claude",
            Self::Codex => ".codex",
            Self::Cursor => ".cursor",
            Self::Antigravity => ".gemini/antigravity-cli",
            Self::Kilo => ".config/kilo",
            Self::Opencode => ".config/opencode",
        })
    }

    pub fn default_account_id(self) -> &'static str {
        match self {
            Self::Claude => "claude-default",
            Self::Codex => "codex-default",
            Self::Cursor => "cursor-default",
            Self::Antigravity => "antigravity-default",
            Self::Kilo => "kilo-default",
            Self::Opencode => "opencode-default",
        }
    }

    fn login_args(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["auth", "login"],
            Self::Codex | Self::Cursor => &["login"],
            // `agy` signs in on its first run.
            Self::Antigravity => &[],
            Self::Kilo | Self::Opencode => &["auth", "login"],
        }
    }

    /// What an added account shares with the default one.
    fn shared(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &[
                "settings.json",
                "CLAUDE.md",
                "commands",
                "agents",
                "skills",
                "plugins",
                "output-styles",
                "keybindings.json",
            ],
            Self::Codex => &[
                "config.toml",
                "AGENTS.md",
                "prompts",
                "skills",
                "rules",
                "plugins",
                "hooks.json",
            ],
            Self::Cursor | Self::Kilo | Self::Opencode => &[],
            Self::Antigravity => &["builtin"],
        }
    }
}

/// An account added in Ava. The default accounts are not stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAccount {
    pub id: String,
    pub kind: AgentKind,
    pub label: String,
    /// The folder the CLI keeps this account's login in.
    pub home: PathBuf,
    pub created_at: u64,
}

/// The account each agent launches with; `None` is the default account.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActiveAccounts {
    #[serde(default)]
    pub claude: Option<String>,
    #[serde(default)]
    pub codex: Option<String>,
    #[serde(default)]
    pub antigravity: Option<String>,
}

impl ActiveAccounts {
    fn get(&self, kind: AgentKind) -> Option<&String> {
        match kind {
            AgentKind::Claude => self.claude.as_ref(),
            AgentKind::Codex => self.codex.as_ref(),
            AgentKind::Antigravity => self.antigravity.as_ref(),
            // A single account.
            AgentKind::Cursor | AgentKind::Kilo | AgentKind::Opencode => None,
        }
    }

    fn set(&mut self, kind: AgentKind, id: Option<String>) {
        match kind {
            AgentKind::Claude => self.claude = id,
            AgentKind::Codex => self.codex = id,
            AgentKind::Antigravity => self.antigravity = id,
            AgentKind::Cursor | AgentKind::Kilo | AgentKind::Opencode => {}
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub agents: Vec<AgentInfo>,
    pub claude_quota_tracking: TapStatus,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub kind: AgentKind,
    pub name: &'static str,
    /// `None` when the CLI is not installed.
    pub path: Option<String>,
    pub version: Option<String>,
    pub accounts: Vec<AccountView>,
    #[serde(default)]
    pub balance: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub kind: AgentKind,
    pub label: String,
    pub home: String,
    /// The user's own login, not an account added in Ava.
    pub is_default: bool,
    pub active: bool,
    pub signed_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub organization: Option<String>,
    pub quota: Option<Quota>,
    /// Why there are no figures, when the provider says (Cursor).
    pub quota_note: Option<String>,
}

/// One account to show: the default one or an added one.
struct Account {
    id: String,
    kind: AgentKind,
    label: String,
    home: PathBuf,
    is_default: bool,
}

#[tauri::command]
pub async fn agents_overview(store: State<'_, Store>, usage: State<'_, UsageState>) -> Result<Overview> {
    let (accounts, active) = store.read(|d| (d.settings.agent_accounts.clone(), d.settings.active_agents.clone()));
    let data_dir = store.dir();
    let usage = usage.inner().clone();
    let mut result = tauri::async_runtime::spawn_blocking(move || overview(&accounts, &active, &data_dir, &usage))
        .await
        .map_err(|e| e.to_string())?;
    if let Some(kilo) = result
        .agents
        .iter_mut()
        .find(|a| a.kind == AgentKind::Kilo && a.path.is_some())
    {
        kilo.balance = kilo_balance().await;
    }
    if let Some(account) = result
        .agents
        .iter_mut()
        .find(|a| a.kind == AgentKind::Cursor && a.path.is_some())
        .and_then(|cursor| cursor.accounts.first_mut())
    {
        let usage = crate::cursor_usage::cursor_usage().await;
        account.signed_in |= usage.signed_in;
        account.email = account.email.take().or(usage.email);
        account.plan = usage.plan;
        account.quota = usage.quota;
        account.quota_note = usage.note;
    }
    Ok(result)
}

/// Adds an account and opens Terminal on its sign-in.
#[tauri::command]
pub fn agent_add_account(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
    kind: AgentKind,
    label: String,
) -> Result<()> {
    let label = required(label, "account name")?;
    if kind.home_variable().is_none() {
        return Err(format!(
            "{} has a single account: sign in again to change it.",
            kind.name()
        ));
    }
    let program = find_command(kind).ok_or_else(|| format!("{} is not installed.", kind.name()))?;
    let id = Uuid::new_v4().to_string();
    let home = store.dir().join("agent-accounts").join(kind.command()).join(&id);
    fs::create_dir_all(&home).map_err(|e| format!("could not create {}: {e}", home.display()))?;
    share_with_default(kind, &home);
    let account = AgentAccount {
        id,
        kind,
        label,
        home: home.clone(),
        created_at: now(),
    };
    store.write(|d| {
        d.settings.agent_accounts.push(account);
        Ok(())
    })?;
    crate::user_settings::publish(&settings, &store)?;
    open_in_terminal(&store.dir(), kind, &home, false, None, &program, kind.login_args())
}

/// Opens Terminal on the account's sign-in, to sign in again or into another account.
#[tauri::command]
pub fn agent_sign_in(store: State<'_, Store>, account_id: String) -> Result<()> {
    let account = find_account(&store, &account_id)?;
    let program = find_command(account.kind).ok_or_else(|| format!("{} is not installed.", account.kind.name()))?;
    open_in_terminal(
        &store.dir(),
        account.kind,
        &account.home,
        account.is_default,
        None,
        &program,
        account.kind.login_args(),
    )
}

/// Opens the agent in Terminal with this account, in `cwd` (the home folder by default).
#[tauri::command]
pub fn agent_open(store: State<'_, Store>, account_id: String, cwd: Option<String>) -> Result<()> {
    let account = find_account(&store, &account_id)?;
    let program = find_command(account.kind).ok_or_else(|| format!("{} is not installed.", account.kind.name()))?;
    let cwd = cwd.map(PathBuf::from).unwrap_or_else(home);
    open_in_terminal(
        &store.dir(),
        account.kind,
        &account.home,
        account.is_default,
        Some(&cwd),
        &program,
        &[],
    )
}

#[tauri::command]
pub fn agent_set_active(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
    kind: AgentKind,
    account_id: String,
) -> Result<()> {
    store.write(|d| {
        let id = if account_id == kind.default_account_id() {
            None
        } else if d
            .settings
            .agent_accounts
            .iter()
            .any(|a| a.id == account_id && a.kind == kind)
        {
            Some(account_id)
        } else {
            return Err(not_found());
        };
        d.settings.active_agents.set(kind, id);
        Ok(())
    })?;
    crate::user_settings::publish(&settings, &store)
}

/// Forgets an added account and deletes its folder and, for Claude Code on macOS, its keychain login.
#[tauri::command]
pub fn agent_remove_account(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
    account_id: String,
) -> Result<()> {
    let account = store.write(|d| {
        let at = d
            .settings
            .agent_accounts
            .iter()
            .position(|a| a.id == account_id)
            .ok_or_else(not_found)?;
        let account = d.settings.agent_accounts.remove(at);
        if d.settings.active_agents.get(account.kind) == Some(&account.id) {
            d.settings.active_agents.set(account.kind, None);
        }
        Ok(account)
    })?;
    crate::user_settings::publish(&settings, &store)?;
    if account.kind == AgentKind::Claude && cfg!(target_os = "macos") {
        // The account may never have signed in, so there may be no item to delete.
        let _ = run(
            Command::new("/usr/bin/security").args(["delete-generic-password", "-s", &keychain_service(&account.home)]),
            Duration::from_secs(5),
        );
    }
    // Only ever a folder Ava created for the account.
    if account.home.starts_with(store.dir()) {
        fs::remove_dir_all(&account.home).log_err(format!("could not remove {}", account.home.display()));
    }
    Ok(())
}

fn overview(accounts: &[AgentAccount], active: &ActiveAccounts, data_dir: &Path, usage: &UsageState) -> Overview {
    let agents = AgentKind::ALL
        .iter()
        .map(|&kind| {
            let path = find_command(kind);
            let version = path.as_deref().and_then(version_of);
            let active_id = active.get(kind).map_or(kind.default_account_id(), String::as_str);
            let accounts = all_accounts(kind, accounts)
                .into_iter()
                .map(|account| {
                    let quota = match kind {
                        AgentKind::Claude => quota::claude(data_dir, account.is_default, &account.home),
                        AgentKind::Codex => usage.codex_quota(&account.home),
                        AgentKind::Cursor | AgentKind::Antigravity | AgentKind::Kilo | AgentKind::Opencode => None,
                    };
                    view(account, active_id, quota)
                })
                .collect();
            AgentInfo {
                kind,
                name: kind.name(),
                path: path.map(|p| p.display().to_string()),
                version,
                accounts,
                balance: None,
            }
        })
        .collect();
    Overview {
        agents,
        claude_quota_tracking: quota::tap_status(data_dir),
    }
}

/// The default account, then the added ones.
fn all_accounts(kind: AgentKind, added: &[AgentAccount]) -> Vec<Account> {
    let default = Account {
        id: kind.default_account_id().to_owned(),
        kind,
        label: "Default".to_owned(),
        home: kind.default_home(),
        is_default: true,
    };
    let added = added.iter().filter(|a| a.kind == kind).map(|a| Account {
        id: a.id.clone(),
        kind,
        label: a.label.clone(),
        home: a.home.clone(),
        is_default: false,
    });
    std::iter::once(default).chain(added).collect()
}

/// Every account's agent and folder, for the usage scan.
pub fn usage_sources(added: &[AgentAccount]) -> Vec<(String, AgentKind, PathBuf)> {
    AgentKind::ALL
        .iter()
        .filter(|kind| kind.tracks_usage())
        .flat_map(|&kind| all_accounts(kind, added))
        .map(|a| (a.id, a.kind, a.home))
        .collect()
}

fn find_account(store: &Store, id: &str) -> Result<Account> {
    let added = store.read(|d| d.settings.agent_accounts.clone());
    AgentKind::ALL
        .iter()
        .flat_map(|&kind| all_accounts(kind, &added))
        .find(|a| a.id == id)
        .ok_or_else(not_found)
}

/// Read the CLI's credential at request time; never return it to the frontend.
fn kilo_token(text: &str) -> Option<String> {
    let data: serde_json::Value = serde_json::from_str(text).ok()?;
    let login = data.get("kilo")?;
    let token = match login.get("type")?.as_str()? {
        "oauth" => login.get("access")?,
        "api" => login.get("key")?,
        _ => return None,
    }
    .as_str()?;
    (!token.is_empty()).then(|| token.to_owned())
}

async fn kilo_balance() -> Option<f64> {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".local/share"));
    let token = kilo_token(&fs::read_to_string(data.join("kilo/auth.json")).ok()?)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    let response: serde_json::Value = client
        .get("https://api.kilo.ai/api/profile/balance")
        .bearer_auth(token)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    response.get("balance")?.as_f64().filter(|n| n.is_finite())
}

/// Kilo and OpenCode keep their logins in `$XDG_DATA_HOME/<cli>/auth.json` (`~/.local/share/kilo`, `…/opencode`), one
/// entry per provider: signed in when there is one. Only the provider names are read, never the tokens. A provider
/// declared in the CLI's own config (`~/.config/<cli>/<cli>.json`, an internal LLM) needs no login: it counts too.
fn xdg_auth_identity(cli: &str) -> Identity {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join(".local/share"));
    let mut providers: Vec<String> = fs::read_to_string(data.join(cli).join("auth.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(&text).ok())
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default();
    let config = home().join(".config").join(cli);
    for name in [format!("{cli}.json"), format!("{cli}.jsonc"), "config.json".to_owned()] {
        let declared = fs::read_to_string(config.join(name))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&crate::user_settings::strip_jsonc(&text)).ok())
            .and_then(|config| config.get("provider")?.as_object().cloned())
            .unwrap_or_default();
        for provider in declared.keys() {
            if !providers.contains(provider) {
                providers.push(provider.clone());
            }
        }
    }
    Identity {
        signed_in: !providers.is_empty(),
        plan: (!providers.is_empty()).then(|| providers.join(", ")),
        ..Identity::default()
    }
}

fn view(account: Account, active_id: &str, quota: Option<Quota>) -> AccountView {
    let identity = match account.kind {
        AgentKind::Claude => claude_identity(&account.home, account.is_default),
        AgentKind::Codex => codex_identity(&account.home),
        AgentKind::Cursor => cursor_identity(),
        AgentKind::Antigravity => antigravity_identity(&account.home),
        AgentKind::Kilo => xdg_auth_identity("kilo"),
        AgentKind::Opencode => xdg_auth_identity("opencode"),
    };
    AccountView {
        active: account.id == active_id,
        id: account.id,
        kind: account.kind,
        label: account.label,
        home: account.home.display().to_string(),
        is_default: account.is_default,
        signed_in: identity.signed_in,
        email: identity.email,
        plan: identity.plan,
        organization: identity.organization,
        quota,
        quota_note: None,
    }
}

#[derive(Default)]
struct Identity {
    signed_in: bool,
    email: Option<String>,
    plan: Option<String>,
    organization: Option<String>,
}

/// Claude Code keeps the signed-in account in `.claude.json`: next to `~/.claude` by default, inside the folder
/// otherwise.
fn claude_identity(home_dir: &Path, is_default: bool) -> Identity {
    let file = if is_default {
        home().join(".claude.json")
    } else {
        home_dir.join(".claude.json")
    };
    let Some(json) = read_json(&file) else {
        return Identity::default();
    };
    let account = &json["oauthAccount"];
    let text = |key: &str| account[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let email = text("emailAddress");
    Identity {
        signed_in: email.is_some(),
        email,
        plan: text("planDisplayName"),
        organization: text("organizationName"),
    }
}

/// Cursor keeps its login in the keychain: `cursor-agent status` says whether there is one.
fn cursor_identity() -> Identity {
    let Some(program) = find_command(AgentKind::Cursor) else {
        return Identity::default();
    };
    let output = run(Command::new(program).arg("status"), Duration::from_secs(5));
    let text = output
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    Identity {
        signed_in: text.contains("Logged in") && !text.contains("Not logged in"),
        ..Identity::default()
    }
}

/// Antigravity's CLI leaves its sign-in state in `cache/` and names the account in its login logs.
fn antigravity_identity(home_dir: &Path) -> Identity {
    if !home_dir.join("cache").join("acp-auth-state.json").exists() {
        return Identity::default();
    }
    let mut logs: Vec<PathBuf> = fs::read_dir(home_dir.join("log"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("acp-login-"))
        })
        .collect();
    logs.sort();
    let email = logs.last().and_then(|log| {
        let text = fs::read_to_string(log).ok()?;
        let line = text
            .lines()
            .rev()
            .find(|l| l.contains("authenticated successfully as "))?;
        Some(line.rsplit("authenticated successfully as ").next()?.trim().to_owned())
    });
    Identity {
        signed_in: true,
        email,
        ..Identity::default()
    }
}

/// Codex keeps its login in `auth.json`: a ChatGPT sign-in (an OpenID token naming the account) or an API key.
fn codex_identity(home_dir: &Path) -> Identity {
    let Some(auth) = read_json(&home_dir.join("auth.json")) else {
        return Identity::default();
    };
    if let Some(claims) = auth["tokens"]["id_token"].as_str().and_then(jwt_claims) {
        let email = claims["email"]
            .as_str()
            .or_else(|| claims["https://api.openai.com/profile"]["email"].as_str())
            .map(str::to_owned);
        let plan = claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
            .as_str()
            .map(capitalize);
        return Identity {
            signed_in: true,
            email,
            plan,
            organization: None,
        };
    }
    let api_key = auth["OPENAI_API_KEY"].as_str().is_some_and(|k| !k.is_empty());
    Identity {
        signed_in: api_key,
        plan: api_key.then(|| "API key".to_owned()),
        ..Identity::default()
    }
}

/// The claims of a JWT, unverified: only to show who is signed in.
fn jwt_claims(token: &str) -> Option<Value> {
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// Changes an agent's own config file (`.claude.json`, Codex's `config.toml`) in place: read right before it is
/// written, so the race with a running agent that writes it too stays small; `change` gives the new text, or `None` when
/// there is nothing to change. Written to a temporary file of its own beside it (`temporary_beside`), made with the
/// file's permissions before a byte goes in (a token in it is never readable by others), then renamed over it (the
/// target of a link). A missing file stays missing. Says whether it wrote.
pub(crate) fn rewrite_config(path: &Path, change: impl FnOnce(&str) -> Option<String>) -> std::io::Result<bool> {
    use std::io::Write;
    let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    let Some(changed) = change(&text) else {
        return Ok(false);
    };
    let permissions = fs::metadata(&path)?.permissions();
    let temporary = temporary_beside(&path);
    let written = create_like(&temporary, &permissions)
        .and_then(|mut file| {
            file.write_all(changed.as_bytes())?;
            file.sync_all()
        })
        // The umask may have taken bits off at creation: the file's own permissions, exactly.
        .and_then(|()| fs::set_permissions(&temporary, permissions))
        .and_then(|()| fs::rename(&temporary, &path));
    if let Err(e) = written {
        let _ = fs::remove_file(&temporary);
        return Err(e);
    }
    Ok(true)
}

/// A temporary name beside `path` that no other writer uses: `.<name>.<uuid>.ava`.
fn temporary_beside(path: &Path) -> std::path::PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.with_file_name(format!(".{name}.{}.ava", Uuid::new_v4().simple()))
}

/// Creates `path`, new (never an existing file or a link), with `permissions` from the start: it is never more open
/// than they are, even empty.
fn create_like(path: &Path, permissions: &fs::Permissions) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(permissions.mode() & 0o777);
    }
    #[cfg(not(unix))]
    let _ = permissions;
    options.open(path)
}

pub fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Links the default account's settings, skills and plugins into a new account's folder.
fn share_with_default(kind: AgentKind, account_home: &Path) {
    let default = kind.default_home();
    for name in kind.shared() {
        let (source, target) = (default.join(name), account_home.join(name));
        if source.exists() && fs::symlink_metadata(&target).is_err() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(&source, &target).log_err(format!("could not link {}", target.display()));
        }
    }
}

/// Claude Code's macOS keychain item for a config folder: its path's SHA-256, first 8 hex digits.
fn keychain_service(config_dir: &Path) -> String {
    let digest = Sha256::digest(config_dir.to_string_lossy().as_bytes());
    let hex: String = digest.iter().take(4).map(|b| format!("{b:02x}")).collect();
    format!("Claude Code-credentials-{hex}")
}

/// Runs the agent in a new Terminal window through a throwaway `.command` script (it deletes itself).
pub fn open_in_terminal(
    data_dir: &Path,
    kind: AgentKind,
    account_home: &Path,
    is_default: bool,
    cwd: Option<&Path>,
    program: &Path,
    args: &[&str],
) -> Result<()> {
    let mut script = String::from("#!/bin/sh\nrm -f -- \"$0\"\n");
    match (kind.home_variable(), is_default) {
        (Some(variable), true) => script.push_str(&format!("unset {variable}\n")),
        (Some(variable), false) => script.push_str(&format!(
            "export {variable}={}\n",
            quote(&account_home.to_string_lossy())
        )),
        (None, _) => {}
    }
    if !is_default && kind == AgentKind::Claude {
        // A key in the environment would win over the account's login.
        script.push_str("unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN\n");
    }
    if let Some(cwd) = cwd {
        script.push_str(&format!("cd {} || exit 1\n", quote(&cwd.to_string_lossy())));
    }
    script.push_str(&exec_line(program, args));
    launch(data_dir, &script)
}

/// Opens the agent in Terminal, in `cwd`, with the account it launches with (the default one if that is gone).
pub fn open_with_active(store: &Store, kind: AgentKind, cwd: &Path, args: &[&str]) -> Result<()> {
    let id = store
        .read(|d| d.settings.active_agents.get(kind).cloned())
        .unwrap_or_else(|| kind.default_account_id().to_owned());
    let account = find_account(store, &id).or_else(|_| find_account(store, kind.default_account_id()))?;
    let program = find_command(kind).ok_or_else(|| format!("{} is not installed.", kind.name()))?;
    open_in_terminal(
        &store.dir(),
        kind,
        &account.home,
        account.is_default,
        Some(cwd),
        &program,
        args,
    )
}

/// Opens the agent in Terminal for a project, in `cwd`. OpenCode and Kilo start as in AVA's own terminals: AVA's MCP
/// servers, the project's rules and the events plugin in their config variable, AVA's environment (the boards' token,
/// the project, the session's ports), the prompt as `--prompt`. The others start on their active account, as before.
pub fn open_for_project(
    app: &tauri::AppHandle,
    store: &Store,
    project_id: &str,
    kind: AgentKind,
    cwd: &Path,
    args: &[&str],
) -> Result<()> {
    if !kind.opencode_family() {
        return open_with_active(store, kind, cwd, args);
    }
    let command = crate::terminal::agent_command_as(
        app,
        store,
        project_id,
        kind,
        None,
        args.iter().map(|a| (*a).to_owned()).collect(),
        None,
        None,
        crate::asks::Seat::Terminal,
    )?;
    let env: Vec<EnvChange> = command
        .env
        .into_iter()
        .chain(crate::isolation::env_for(store, cwd))
        .collect();
    let args: Vec<&str> = command.args.iter().map(String::as_str).collect();
    launch(
        &store.dir(),
        &external_script(&env, cwd, Path::new(&command.program), &args),
    )
}

/// The script that runs a launch in Terminal: its environment set or cleared, in `cwd`.
fn external_script(env: &[EnvChange], cwd: &Path, program: &Path, args: &[&str]) -> String {
    let mut script = String::from("#!/bin/sh\nrm -f -- \"$0\"\n");
    for (variable, value) in env {
        // A name the shell would not take is left out rather than written into the script.
        if variable.is_empty() || !variable.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            continue;
        }
        match value {
            Some(value) => script.push_str(&format!("export {variable}={}\n", quote(value))),
            None => script.push_str(&format!("unset {variable}\n")),
        }
    }
    script.push_str(&format!("cd {} || exit 1\n", quote(&cwd.to_string_lossy())));
    script.push_str(&exec_line(program, args));
    script
}

/// A variable to set (`Some`) or to clear (`None`).
pub type EnvChange = (String, Option<String>);

/// How to start the agent with the account it launches with (the default one if that is gone): its program, and the
/// environment to set (`Some`) or clear (`None`). For AVA's own terminals.
pub fn active_launch(store: &Store, kind: AgentKind) -> Result<(PathBuf, Vec<EnvChange>)> {
    launch_for(store, kind, None)
}

/// As `active_launch`, with the account the project picked for this agent (`agents.<kind>.account`), if any.
pub fn launch_for(store: &Store, kind: AgentKind, project_id: Option<&str>) -> Result<(PathBuf, Vec<EnvChange>)> {
    let key = format!(
        "agents.{}.account",
        serde_json::to_value(kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default()
    );
    let chosen = project_id.and_then(|id| {
        store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .and_then(|p| p.settings.get(&key)?.as_str().map(str::to_owned))
        })
    });
    let id = chosen
        .or_else(|| store.read(|d| d.settings.active_agents.get(kind).cloned()))
        .unwrap_or_else(|| kind.default_account_id().to_owned());
    let account = find_account(store, &id).or_else(|_| find_account(store, kind.default_account_id()))?;
    account_launch(kind, &account)
}

/// As `launch_for`, with `account` (an account id of this agent) when one is given and still there: a headless run
/// set to an account of its own.
pub fn launch_with(
    store: &Store,
    kind: AgentKind,
    account: Option<&str>,
    project_id: Option<&str>,
) -> Result<(PathBuf, Vec<EnvChange>)> {
    match account
        .filter(|id| !id.is_empty())
        .and_then(|id| find_account(store, id).ok())
        .filter(|a| a.kind == kind)
    {
        Some(account) => account_launch(kind, &account),
        None => launch_for(store, kind, project_id),
    }
}

/// The account id `launch_with` starts the agent on: `account` when still there, else the project's, else the active one.
pub fn account_id_for(store: &Store, kind: AgentKind, account: Option<&str>, project_id: Option<&str>) -> String {
    if let Some(id) = account.filter(|id| !id.is_empty())
        && find_account(store, id).is_ok_and(|a| a.kind == kind)
    {
        return id.to_owned();
    }
    let key = format!("agents.{}.account", kind.slug());
    let chosen = project_id.and_then(|id| {
        store.read(|d| {
            d.projects
                .iter()
                .find(|p| p.id == id)
                .and_then(|p| p.settings.get(&key)?.as_str().map(str::to_owned))
        })
    });
    chosen
        .or_else(|| store.read(|d| d.settings.active_agents.get(kind).cloned()))
        .filter(|id| find_account(store, id).is_ok())
        .unwrap_or_else(|| kind.default_account_id().to_owned())
}

/// Every account of the agents that can take work over (Claude Code, Codex, installed), with its quota's fullest
/// window: what a usage limit falls back on (limits.rs).
pub fn fallback_candidates(
    added: &[AgentAccount],
    data_dir: &Path,
    usage: &UsageState,
) -> Vec<crate::limits::Candidate> {
    [AgentKind::Claude, AgentKind::Codex]
        .into_iter()
        .filter(|&kind| find_command(kind).is_some())
        .flat_map(|kind| {
            let accounts = all_accounts(kind, added);
            let several = accounts.len() > 1;
            accounts.into_iter().map(move |account| {
                let quota = match kind {
                    AgentKind::Claude => quota::claude(data_dir, account.is_default, &account.home),
                    _ => usage.codex_quota(&account.home),
                };
                let identity = match kind {
                    AgentKind::Claude => claude_identity(&account.home, account.is_default),
                    _ => codex_identity(&account.home),
                };
                let who = identity.email.clone().unwrap_or_else(|| account.label.clone());
                crate::limits::Candidate {
                    agent: kind,
                    label: if several {
                        format!("{} · {who}", kind.name())
                    } else {
                        kind.name().to_owned()
                    },
                    account_id: account.id,
                    signed_in: identity.signed_in,
                    used_percent: quota.and_then(|q| q.windows.iter().map(|w| w.used_percent).reduce(f64::max)),
                }
            })
        })
        .collect()
}

/// The usage-limit windows of the account `id`, as it last reported them.
pub fn account_quota(store: &Store, usage: &UsageState, id: &str) -> Option<quota::Quota> {
    let account = find_account(store, id).ok()?;
    match account.kind {
        AgentKind::Claude => quota::claude(&store.dir(), account.is_default, &account.home),
        AgentKind::Codex => usage.codex_quota(&account.home),
        _ => None,
    }
}

/// Claude Code's config folders: the default one (and `CLAUDE_CONFIG_DIR` when AVA was started with one), then each
/// added account's. Where its transcripts and its auto-memory are.
pub fn claude_config_dirs(store: &Store) -> Vec<PathBuf> {
    let added = store.read(|d| d.settings.agent_accounts.clone());
    let mut dirs: Vec<PathBuf> = all_accounts(AgentKind::Claude, &added)
        .into_iter()
        .map(|a| a.home)
        .collect();
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from)
        && !dirs.contains(&dir)
    {
        dirs.insert(1, dir);
    }
    dirs
}

/// How to start the agent with each of its accounts, the default one first: for what every account's config needs.
pub fn every_launch(store: &Store, kind: AgentKind) -> Vec<(PathBuf, Vec<EnvChange>)> {
    let added = store.read(|d| d.settings.agent_accounts.clone());
    all_accounts(kind, &added)
        .iter()
        .filter_map(|account| account_launch(kind, account).ok())
        .collect()
}

fn account_launch(kind: AgentKind, account: &Account) -> Result<(PathBuf, Vec<EnvChange>)> {
    let program = find_command(kind).ok_or_else(|| format!("{} is not installed.", kind.name()))?;
    let mut env = Vec::new();
    if let Some(variable) = kind.home_variable() {
        let value = (!account.is_default).then(|| account.home.to_string_lossy().into_owned());
        env.push((variable.to_owned(), value));
    }
    if !account.is_default && kind == AgentKind::Claude {
        for variable in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"] {
            env.push((variable.to_owned(), None));
        }
    }
    Ok((program, env))
}

/// Runs a command in a new Terminal window, in `cwd`, so the person sees it and can answer its questions.
pub fn run_in_terminal(data_dir: &Path, cwd: &Path, program: &Path, args: &[&str]) -> Result<()> {
    let script = format!(
        "#!/bin/sh\nrm -f -- \"$0\"\ncd {} || exit 1\n{}",
        quote(&cwd.to_string_lossy()),
        exec_line(program, args)
    );
    launch(data_dir, &script)
}

fn exec_line(program: &Path, args: &[&str]) -> String {
    let mut line = format!("exec {}", quote(&program.to_string_lossy()));
    for arg in args {
        line.push(' ');
        line.push_str(&quote(arg));
    }
    line.push('\n');
    line
}

/// Runs a shell command in a new Terminal window, in the login shell (Homebrew on its PATH).
pub(crate) fn run_script_in_terminal(data_dir: &Path, command: &str) -> Result<()> {
    launch(data_dir, &format!("#!{LOGIN_SHELL}\nrm -f \"$0\"\n{command}\n"))
}

/// A login shell every copy of the system has: zsh on a Mac, bash on Linux.
#[cfg(target_os = "macos")]
const LOGIN_SHELL: &str = "/bin/zsh -l";
#[cfg(not(target_os = "macos"))]
const LOGIN_SHELL: &str = "/bin/bash -l";

/// Writes the script as a `.command` file, which deletes itself, and opens it in Terminal.
fn launch(data_dir: &Path, script: &str) -> Result<()> {
    let dir = data_dir.join("launch");
    let file = dir.join(format!("{}.command", Uuid::new_v4()));
    // A script may carry secrets (AVA's local token, an integration's key in OpenCode's environment): it is the user's
    // alone from the start, deletes itself as it runs, and one Terminal never ran is gone at the next launch.
    sweep_launches(&dir, Duration::from_secs(10 * 60));
    let write = || -> std::io::Result<()> {
        fs::create_dir_all(&dir)?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o700);
        std::io::Write::write_all(&mut options.open(&file)?, script.as_bytes())?;
        Ok(())
    };
    write().map_err(|e| format!("could not write {}: {e}", file.display()))?;
    open_script(&file)
}

/// Removes the launch scripts older than `age` that never ran (a running one deletes itself first).
fn sweep_launches(dir: &Path, age: Duration) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|elapsed| elapsed > age);
        if old && path.extension().is_some_and(|e| e == "command") {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(target_os = "macos")]
fn open_script(file: &Path) -> Result<()> {
    let status = Command::new("/usr/bin/open")
        .args(["-a", "Terminal"])
        .arg(file)
        .status()
        .map_err(|e| format!("could not open Terminal: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Terminal did not open.".to_owned())
    }
}

#[cfg(not(target_os = "macos"))]
fn open_script(file: &Path) -> Result<()> {
    crate::files::open_terminal(file)
}

/// Single-quotes a word for `sh`.
fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map_or_else(|| PathBuf::from("/"), PathBuf::from)
}

/// The agent's CLI: on the login shell's PATH, then in the usual install folders. Apps started from the Dock get a
/// minimal PATH, so the login shell is asked for the real one once.
pub fn find_command(kind: AgentKind) -> Option<PathBuf> {
    find_program(kind.command())
}

/// A program on the login shell's PATH or in the usual install folders, e.g. `npx`.
pub fn find_program(name: &str) -> Option<PathBuf> {
    search_dirs()
        .iter()
        .map(|dir| dir.join(name))
        .find(|path| is_executable(path))
}

/// A PATH with every folder `find_program` looks in, for a program that runs others (`node` for a script).
pub fn program_path() -> std::ffi::OsString {
    std::env::join_paths(search_dirs()).unwrap_or_default()
}

fn search_dirs() -> Vec<PathBuf> {
    let home = home();
    let mut dirs: Vec<PathBuf> = login_path().to_vec();
    // Windows' own PATH holds Windows programs, while AVA's tools run in WSL.
    if let Some(path) = std::env::var_os("PATH").filter(|_| !crate::wsl::ACTIVE) {
        dirs.extend(std::env::split_paths(&path));
    }
    // Version managers before system folders, as Orca orders them.
    for dir in [
        ".local/bin",
        ".claude/local",
        // OpenCode's own installer (macOS, Linux and WSL alike).
        ".opencode/bin",
        ".volta/bin",
        ".asdf/shims",
        ".local/share/mise/shims",
        "Library/pnpm",
        ".local/share/pnpm",
        ".yarn/bin",
        ".npm-global/bin",
        ".bun/bin",
        ".linuxbrew/bin",
    ] {
        dirs.push(home.join(dir));
    }
    if let Ok(versions) = fs::read_dir(home.join(".nvm/versions/node")) {
        let mut nodes: Vec<PathBuf> = versions.flatten().map(|e| e.path().join("bin")).collect();
        nodes.sort();
        dirs.extend(nodes.into_iter().rev());
    }
    dirs.extend(
        [
            "/opt/homebrew/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/snap/bin",
        ]
        .map(crate::wsl::native_path),
    );
    dirs
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        // Windows: a link in WSL to an absolute Linux path (`~/.local/bin/claude`) does not resolve through the share;
        // WSL runs it all the same.
        return crate::wsl::ACTIVE && fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink());
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    meta.is_file()
}

/// The shell when `SHELL` is not set: each system's default.
#[cfg(target_os = "macos")]
pub(crate) const DEFAULT_SHELL: &str = "/bin/zsh";
#[cfg(not(target_os = "macos"))]
pub(crate) const DEFAULT_SHELL: &str = "/bin/bash";

/// The PATH the user's login shell sets up, read once.
fn login_path() -> &'static [PathBuf] {
    static PATH: OnceLock<Vec<PathBuf>> = OnceLock::new();
    PATH.get_or_init(|| {
        // Windows: the PATH of the login shell in WSL, its folders reached through the distro's share.
        if crate::wsl::ACTIVE {
            return crate::wsl::login_path()
                .unwrap_or_default()
                .split(':')
                .filter(|d| d.starts_with('/'))
                .map(crate::wsl::native_path)
                .collect();
        }
        const MARK: &str = "__AVA_PATH__";
        let shell = std::env::var("SHELL").unwrap_or_else(|_| DEFAULT_SHELL.to_owned());
        let output = run(
            Command::new(shell).args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")]),
            Duration::from_secs(5),
        );
        let text = output
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        let path = text.split(MARK).nth(1).unwrap_or_default();
        std::env::split_paths(path).collect()
    })
}

/// `2.1.339 (Claude Code)` or `codex-cli 0.169.0`: the first word that starts with a digit. Kilo's launcher takes
/// five seconds or more to answer, hence the long timeout.
pub fn version_of(program: &Path) -> Option<String> {
    let output = run(Command::new(program).arg("--version"), Duration::from_secs(15))?;
    let text = String::from_utf8_lossy(&output.stdout);
    text.split_whitespace()
        .find(|w| w.starts_with(|c: char| c.is_ascii_digit()))
        .map(str::to_owned)
}

/// Runs a command, killing it after `timeout`.
pub fn run(command: &mut Command, timeout: Duration) -> Option<Output> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    // Drain stdout meanwhile, so a chatty command never blocks on a full pipe.
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        bytes
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    Some(Output {
        status,
        stdout: reader.join().ok()?,
        stderr: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_scripts_never_run_are_swept() {
        let dir = std::env::temp_dir().join(format!("ava-launches-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("old.command"), "export AVA_LOCAL_TOKEN=x").unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();
        sweep_launches(&dir, Duration::from_secs(3600));
        assert!(dir.join("old.command").exists(), "a fresh one is about to run");
        std::thread::sleep(Duration::from_millis(20));
        sweep_launches(&dir, Duration::from_millis(1));
        assert!(!dir.join("old.command").exists());
        assert!(dir.join("notes.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_external_launch_carries_its_environment() {
        let env: Vec<EnvChange> = vec![
            ("OPENCODE_CONFIG_CONTENT".into(), Some(r#"{"mcp":{"it's":1}}"#.into())),
            ("AVA_TERMINAL_ID".into(), None),
            ("BAD NAME;rm".into(), Some("x".into())),
        ];
        let script = external_script(
            &env,
            Path::new("/w/s"),
            Path::new("/bin/opencode"),
            &["--prompt", "Fix it"],
        );
        assert_eq!(
            script,
            "#!/bin/sh\nrm -f -- \"$0\"\nexport OPENCODE_CONFIG_CONTENT='{\"mcp\":{\"it'\\''s\":1}}'\nunset \
             AVA_TERMINAL_ID\ncd '/w/s' || exit 1\nexec '/bin/opencode' '--prompt' 'Fix it'\n"
        );
    }

    #[test]
    fn rewrites_a_config_file_in_place() {
        let dir = std::env::temp_dir().join(format!("ava-rewrite-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(".claude.json");
        fs::write(&file, "before").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(rewrite_config(&file, |text| Some(format!("{text}, after"))).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "before, after");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600,
                "kept for the user alone"
            );
        }
        // Nothing to change: not written.
        assert!(!rewrite_config(&file, |_| None).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "before, after");
        // A missing file stays missing.
        assert!(!rewrite_config(&dir.join("none.json"), |_| Some("x".into())).unwrap());
        assert!(!dir.join("none.json").exists());
        let names: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(names, [".claude.json"], "no temporary file left behind");
        // A linked file (dotfiles) stays a link: its target changes.
        #[cfg(unix)]
        {
            let target = dir.join("real.json");
            fs::write(&target, "a").unwrap();
            let link = dir.join("link.json");
            std::os::unix::fs::symlink(&target, &link).unwrap();
            assert!(rewrite_config(&link, |_| Some("b".into())).unwrap());
            assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
            assert_eq!(fs::read_to_string(&target).unwrap(), "b");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_config_rewrite_uses_a_temporary_name_of_its_own() {
        let path = Path::new("/u/.codex/config.toml");
        let (one, two) = (temporary_beside(path), temporary_beside(path));
        assert_ne!(one, two, "two writers never share a temporary file");
        for t in [&one, &two] {
            assert_eq!(
                t.parent(),
                Some(Path::new("/u/.codex")),
                "beside it, so the rename stays on its disk"
            );
            let name = t.file_name().unwrap().to_str().unwrap();
            let id = name
                .strip_prefix(".config.toml.")
                .and_then(|rest| rest.strip_suffix(".ava"))
                .unwrap_or_else(|| panic!("{name}"));
            assert_eq!(id.len(), 32, "{name}");
            assert!(id.chars().all(|c| c.is_ascii_hexdigit()), "{name}");
        }
        // A writer's temporary file left behind (a crash) is not another's: the rewrite still goes through.
        let dir = std::env::temp_dir().join(format!("ava-rewrite-tmp-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.toml");
        fs::write(&file, "a = 1").unwrap();
        fs::write(dir.join("config.toml.ava"), "old fixed name").unwrap();
        assert!(rewrite_config(&file, |_| Some("a = 2".into())).unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "a = 2");
        assert_eq!(
            fs::read_to_string(dir.join("config.toml.ava")).unwrap(),
            "old fixed name"
        );
        // `create_like` never opens what is already there.
        let taken = dir.join(".taken");
        fs::write(&taken, "x").unwrap();
        assert!(create_like(&taken, &fs::metadata(&file).unwrap().permissions()).is_err());
        assert_eq!(fs::read_to_string(&taken).unwrap(), "x");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_config_rewrites_temporary_file_is_private_before_it_holds_anything() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("ava-rewrite-mode-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let temporary = dir.join(".claude.json.x.ava");
        let private = fs::Permissions::from_mode(0o600);
        let file = create_like(&temporary, &private).unwrap();
        // Empty, and already the user's alone: nothing is ever written to a file others can read.
        let meta = file.metadata().unwrap();
        assert_eq!(meta.len(), 0);
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        drop(file);
        // A file others may read keeps that, at most (the umask may take bits off; the rewrite sets them after).
        let shared = dir.join(".shared.x.ava");
        let mode = create_like(&shared, &fs::Permissions::from_mode(0o644))
            .unwrap()
            .metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode & !0o644, 0, "never more open than the original: {mode:o}");
        // Through the rewrite: a 0600 file stays 0600, a 0644 one 0644.
        for want in [0o600, 0o644] {
            let target = dir.join(format!("c-{want:o}.json"));
            fs::write(&target, "{}").unwrap();
            fs::set_permissions(&target, fs::Permissions::from_mode(want)).unwrap();
            assert!(rewrite_config(&target, |_| Some("{\"token\":\"t\"}".into())).unwrap());
            assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, want);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quotes_for_sh() {
        assert_eq!(quote("it's"), r"'it'\''s'");
    }

    #[test]
    fn names_the_keychain_item_like_claude_code() {
        let service = keychain_service(Path::new("/tmp/x"));
        assert!(service.starts_with("Claude Code-credentials-"));
        assert_eq!(service.len(), "Claude Code-credentials-".len() + 8);
    }

    #[test]
    fn reads_a_codex_login() {
        let claims = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"email":"a@b.c","https://api.openai.com/auth":{"chatgpt_plan_type":"plus"}}"#);
        let dir = std::env::temp_dir().join(format!("ava-codex-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("auth.json"),
            format!(r#"{{"tokens":{{"id_token":"h.{claims}.s"}}}}"#),
        )
        .unwrap();
        let id = codex_identity(&dir);
        assert!(id.signed_in);
        assert_eq!(id.email.as_deref(), Some("a@b.c"));
        assert_eq!(id.plan.as_deref(), Some("Plus"));
        fs::remove_dir_all(dir).unwrap();
    }

    /// Detection on this machine: `cargo test -- --ignored`.
    #[test]
    #[ignore = "needs Claude Code and Codex installed"]
    fn finds_the_installed_agents() {
        for kind in AgentKind::ALL {
            let path = find_command(kind).expect("installed");
            assert!(version_of(&path).is_some(), "{}", path.display());
        }
    }
}

#[cfg(test)]
mod kilo_balance_tests {
    use super::*;

    #[test]
    fn kilo_login_uses_only_kilo_credentials() {
        assert_eq!(
            kilo_token(r#"{"kilo":{"type":"oauth","access":"test-token"}}"#).as_deref(),
            Some("test-token")
        );
        assert_eq!(kilo_token(r#"{"other":{"type":"api","key":"secret"}}"#), None);
        assert_eq!(kilo_token(r#"{"kilo":{"type":"oauth","access":""}}"#), None);
    }
}
