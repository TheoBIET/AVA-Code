//! AVA's MCP servers, one per concern, each at an endpoint of its own on the boards' port (board.rs serves them):
//! `ava-board` (tasks, `/mcp/board`), `ava-orchestrator` (team, delegations, messages), `ava-ask` (asks to the user),
//! `ava-memory` (the vault), `ava-design` (the canvas) and `ava-pages` (the Overview's pages). The old `/mcp`
//! still answers with every tool, for the agents configured before (the user-scope `ava-boards`).
//!
//! An agent AVA launches in a project (terminal, chat, headless run, member) gets the servers its project's add-ons
//! need on its command line, nothing written anywhere: Claude Code a `--mcp-config` whose headers read AVA's terminal's
//! variables, Codex `-c mcp_servers.<name>…` overrides. Its user-scope `ava-boards` is then left empty (Claude Code: the
//! `X-Ava-Servers` header, from `AVA_MCP_SERVERS`) or turned off for the launch (Codex: `enabled=false`), so no tool is
//! listed twice. Same auth as before: AVA's local token in `X-Ava-Token`, the project as a bearer token.

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::Manager;

use crate::board::{
    AGENT_VARIABLE, ASK_WAIT_HEADER, BRANCH_VARIABLE, CLIENT_TIMEOUT_SECS, CLIENT_WAIT_SECS, Caller, MEMBER_HEADER,
    MEMBER_VARIABLE, PORT, PROJECT_VARIABLE, TERMINAL_HEADER, TERMINAL_VARIABLE, TOKEN_HEADER, TOKEN_VARIABLE,
};
use crate::store::{Project, Store};

/// The header that says which of AVA's servers an agent got at launch (`board,orchestrator,ask`): the old `/mcp`
/// lists none of its tools to such an agent, which has them from those servers.
pub const SERVERS_HEADER: &str = "X-Ava-Servers";
/// The environment variable that carries it, set by AVA for the agents it launches with their own servers.
pub const SERVERS_VARIABLE: &str = "AVA_MCP_SERVERS";

/// One of AVA's MCP servers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Server {
    Board,
    Orchestrator,
    Ask,
    Memory,
    Design,
    Pages,
}

/// Every server, in the order Settings lists them.
pub const SERVERS: [Server; 6] = [
    Server::Board,
    Server::Orchestrator,
    Server::Ask,
    Server::Memory,
    Server::Design,
    Server::Pages,
];

/// The tasks' tools: `ava-board`. Every other tool that is not the canvas's, an ask or the vault's is the team's.
const BOARD_TOOLS: [&str; 9] = [
    "list_projects",
    "list_tasks",
    "create_task",
    "update_task",
    "add_comment",
    "archive_task",
    "delete_task",
    "release_task",
    "claim_task",
];

impl Server {
    pub fn slug(self) -> &'static str {
        match self {
            Self::Board => "board",
            Self::Orchestrator => "orchestrator",
            Self::Ask => "ask",
            Self::Memory => "memory",
            Self::Design => "design",
            Self::Pages => "pages",
        }
    }

    /// Its name in an agent's MCP servers: `ava-board`.
    pub fn name(self) -> String {
        format!("ava-{}", self.slug())
    }

    /// Where an agent reaches it: on Windows, the address agents in WSL reach (`wsl_host`).
    pub fn url(self) -> String {
        format!("http://{}:{PORT}/mcp/{}", crate::board::wsl_host::host(), self.slug())
    }

    /// The project's add-on that brings it; `None` for the core ones, which every project's agents get.
    pub fn addon(self) -> Option<&'static str> {
        match self {
            Self::Memory => Some("memory"),
            Self::Design => Some("design"),
            _ => None,
        }
    }

    fn from_slug(slug: &str) -> Option<Self> {
        SERVERS.into_iter().find(|s| s.slug() == slug)
    }

    /// What it is for, as Settings says it.
    pub fn about(self) -> &'static str {
        match self {
            Self::Board => "Tasks: list, create, move, comment and claim them.",
            Self::Orchestrator => "The team: members, bots, messages, handoffs and delegations.",
            Self::Ask => "Questions to the user, answered from AVA's inbox.",
            Self::Memory => "The agents' shared vault: list, search, read and write notes.",
            Self::Design => "The Design canvas: frames, sections, captures, comments and picks.",
            Self::Pages => "The project's Overview pages: list, read, write and delete them as YAML.",
        }
    }

    /// What its clients are told at `initialize` (Claude Code shows it to the model).
    pub fn instructions(self) -> &'static str {
        match self {
            Self::Board => {
                "The task boards of the projects in AVA Code: which tasks there are, who holds each one and how far \
                 they are. The user reads the same board in AVA."
            }
            Self::Orchestrator => {
                "The project's team of agents in AVA Code: who is on it, what each does, the messages between them, \
                 handoffs and delegated tasks."
            }
            Self::Ask => {
                "Questions to the user: when you would ask the user to choose, call ask_user. They answer from AVA's \
                 inbox."
            }
            Self::Memory => {
                "The agents' shared memory, an Obsidian vault: search it before large work, and write what is worth \
                 remembering as notes, as the vault's AGENTS.md says."
            }
            Self::Design => "The project's Design canvas in AVA: live frames of its app, variants, comments and picks.",
            Self::Pages => {
                "The project's Overview pages in AVA: tabs of blocks (task lists, charts, counts, notes, services) \
                 that the team reads. Each is a YAML document (`.ava/pages/<slug>.yaml` in the project's folder): \
                 read one with page_read, change it and give it back to page_write; page_kinds lists the blocks."
            }
        }
    }
}

/// The server a tool belongs to.
pub fn server_of(tool: &str) -> Server {
    if tool.starts_with("design_") {
        Server::Design
    } else if tool.starts_with("ask_") {
        Server::Ask
    } else if tool.starts_with(crate::memory_mcp::PREFIX) {
        Server::Memory
    } else if tool.starts_with(crate::pages::PREFIX) {
        Server::Pages
    } else if BOARD_TOOLS.contains(&tool) {
        Server::Board
    } else {
        Server::Orchestrator
    }
}

/// Whether a tool an agent called (`mcp__ava-board__claim_task`) is one of AVA's servers', the old `ava-boards` too:
/// those record their events themselves.
pub fn is_own_tool(tool: &str) -> bool {
    tool.strip_prefix("mcp__")
        .and_then(|rest| rest.split_once("__"))
        .is_some_and(|(server, _)| server == "ava-boards" || SERVERS.iter().any(|s| s.name() == server))
}

/// Which endpoint a request is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Endpoint {
    /// `/mcp`, and any path that is none of the others: every tool, as before the split.
    Legacy,
    Server(Server),
    /// `/mcp/<something AVA does not serve>`.
    Unknown,
}

pub fn endpoint(path: &str) -> Endpoint {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let Some(rest) = path.strip_prefix("/mcp/") else {
        return Endpoint::Legacy;
    };
    let slug = rest.trim_end_matches('/');
    if slug.is_empty() {
        return Endpoint::Legacy;
    }
    Server::from_slug(slug).map_or(Endpoint::Unknown, Endpoint::Server)
}

/// The tools an endpoint lists to the caller: one server's, or every one for the old `/mcp` (none for an agent that got
/// AVA's servers at launch: it has them there).
pub fn tools(at: Endpoint, caller: &Caller, all: Vec<Value>) -> Vec<Value> {
    match at {
        Endpoint::Legacy if caller.split => Vec::new(),
        Endpoint::Legacy => all,
        Endpoint::Server(server) => all
            .into_iter()
            .filter(|t| t["name"].as_str().is_some_and(|n| server_of(n) == server))
            .collect(),
        Endpoint::Unknown => Vec::new(),
    }
}

/// Why `tool` is refused at `at`: it is another server's.
pub fn misplaced(at: Endpoint, tool: &str) -> Option<String> {
    let Endpoint::Server(server) = at else {
        return None;
    };
    let owner = server_of(tool);
    (owner != server).then(|| format!("{tool} is not a tool of {}: it is on {}.", server.name(), owner.name()))
}

/// What an endpoint's clients are told at `initialize`.
pub fn instructions(at: Endpoint, caller: &Caller, legacy: &'static str) -> &'static str {
    match at {
        Endpoint::Server(server) => server.instructions(),
        Endpoint::Legacy if caller.split => {
            "AVA gave this session its own servers (ava-board, ava-orchestrator, ava-ask…): use their tools. This \
             older entry lists none."
        }
        _ => legacy,
    }
}

/// Whether a project has an add-on. A project from before add-ons (`addons` unset) has the ones its sidebar listed: the
/// views it placed and did not hide, else the ones not hidden by default (Design and Docker are; Railway and Cloudflare
/// until linked). Mirrors `useProjectAddons` in the UI, but for a Cloudflare token kept in the keychain.
pub fn has_addon(project: &Project, id: &str) -> bool {
    if let Some(addons) = &project.addons {
        return addons.iter().any(|a| a == id);
    }
    if let Some(layout) = &project.tab_layout
        && layout.order.iter().any(|o| o == id)
    {
        return !layout.hidden.iter().any(|h| h == id);
    }
    let hidden_by_default = match id {
        "design" | "docker" => true,
        "railway" => project.railway_project_id.is_none(),
        "cloudflare" => project.cloudflare_zone_id.is_none(),
        _ => false,
    };
    !hidden_by_default
}

/// Whether the server has tools.
fn has_tools(server: Server) -> bool {
    match server {
        Server::Memory => !crate::memory_mcp::tools().is_empty(),
        Server::Pages => !crate::pages::tools().is_empty(),
        _ => true,
    }
}

/// Why a server is not given to the agents of a project (`None`: it is given). `project` is `None` for the lead, in
/// Home's chat, which gets every server; `vault` whether the user set the memory's vault.
pub fn left_out(server: Server, project: Option<&Project>, vault: bool) -> Option<String> {
    if !has_tools(server) {
        return Some("No tools yet.".into());
    }
    if server == Server::Memory && !vault {
        return Some("Set the memory's vault first.".into());
    }
    match (server.addon(), project) {
        (Some(addon), Some(project)) if !has_addon(project, addon) => {
            let view = if addon == "memory" { "Memory" } else { "Design" };
            Some(format!("Add the {view} view to give it."))
        }
        _ => None,
    }
}

/// The servers an agent launched in the project gets.
pub fn for_project(project: Option<&Project>, vault: bool) -> Vec<Server> {
    SERVERS
        .into_iter()
        .filter(|&s| left_out(s, project, vault).is_none())
        .collect()
}

/// The servers of a launch: in `project_id` (empty for the lead), with or without a vault.
pub fn for_launch(store: &Store, project_id: &str, vault: bool) -> Vec<Server> {
    if project_id.is_empty() {
        return for_project(None, vault);
    }
    let project = store.read(|d| d.projects.iter().find(|p| p.id == project_id).cloned());
    match project {
        Some(project) => for_project(Some(&project), vault),
        None => Vec::new(),
    }
}

/// The value of `AVA_MCP_SERVERS` for a launch: the servers' slugs, comma-separated.
pub fn servers_value(servers: &[Server]) -> String {
    servers.iter().map(|s| s.slug()).collect::<Vec<_>>().join(",")
}

/// Claude Code's `--mcp-config` entries: each server by URL, its headers read from AVA's terminal when Claude Code
/// starts (`${VAR:-}`), so the token never shows in `ps`; a timeout long enough for `ask_user`.
pub fn claude_entries(servers: &[Server]) -> Map<String, Value> {
    let headers = json!({
        "Authorization": format!("Bearer ${{{PROJECT_VARIABLE}:-}}"),
        "X-Ava-Agent": format!("${{{AGENT_VARIABLE}:-}}"),
        MEMBER_HEADER: format!("${{{MEMBER_VARIABLE}:-}}"),
        "X-Ava-Branch": format!("${{{BRANCH_VARIABLE}:-}}"),
        TERMINAL_HEADER: format!("${{{TERMINAL_VARIABLE}:-}}"),
        ASK_WAIT_HEADER: CLIENT_WAIT_SECS.to_string(),
        TOKEN_HEADER: format!("${{{TOKEN_VARIABLE}:-}}"),
    });
    servers
        .iter()
        .map(|s| {
            let mut entry = json!({ "type": "http", "url": s.url(), "headers": headers });
            if *s == Server::Ask {
                entry["timeout"] = json!(CLIENT_TIMEOUT_SECS * 1000);
            }
            (s.name(), entry)
        })
        .collect()
}

/// Codex's `-c` overrides for the servers: each by URL, the project as its bearer token (`in_project`: Codex refuses to
/// start a server whose bearer variable is empty, as it is for the lead) and the other headers from AVA's terminal
/// (`env_http_headers`), a tool timeout long enough for `ask_user`. `old_boards`: the account's config.toml has the
/// user-scope `ava-boards`, turned off for this launch (only then: an override alone would make a table without a URL).
pub fn codex_args(servers: &[Server], old_boards: bool, in_project: bool) -> Vec<String> {
    let mut args = Vec::new();
    if old_boards && !servers.is_empty() {
        args.extend(["-c".to_owned(), "mcp_servers.ava-boards.enabled=false".to_owned()]);
    }
    for server in servers {
        let name = server.name();
        args.extend(["-c".to_owned(), format!("mcp_servers.{name}.url=\"{}\"", server.url())]);
        if in_project {
            args.extend([
                "-c".to_owned(),
                format!("mcp_servers.{name}.bearer_token_env_var=\"{PROJECT_VARIABLE}\""),
            ]);
        }
        args.extend([
            "-c".to_owned(),
            format!(
                "mcp_servers.{name}.env_http_headers={{ \"X-Ava-Agent\" = \"{AGENT_VARIABLE}\", \"{MEMBER_HEADER}\" = \"{MEMBER_VARIABLE}\", \"X-Ava-Branch\" = \"{BRANCH_VARIABLE}\", \"{TERMINAL_HEADER}\" = \"{TERMINAL_VARIABLE}\", \"{TOKEN_HEADER}\" = \"{TOKEN_VARIABLE}\" }}"
            ),
            "-c".to_owned(),
            format!("mcp_servers.{name}.http_headers={{ \"{ASK_WAIT_HEADER}\" = \"{CLIENT_WAIT_SECS}\" }}"),
            "-c".to_owned(),
            format!("mcp_servers.{name}.tool_timeout_sec={CLIENT_TIMEOUT_SECS}"),
        ]);
    }
    args
}

/// One of AVA's servers as Settings › Agents shows it for a project.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvaServer {
    pub id: Server,
    pub name: String,
    pub url: String,
    pub about: &'static str,
    pub tools: Vec<String>,
    /// The add-on that brings it, `None` for a core one.
    pub addon: Option<&'static str>,
    /// Whether the project's agents get it at launch.
    pub given: bool,
    /// Why not, when they do not.
    pub reason: Option<String>,
}

/// AVA's servers and which ones a project's agents get (the lead's, in Home's chat, without a project).
#[tauri::command]
pub fn ava_mcp_servers(app: tauri::AppHandle, project_id: Option<String>) -> Result<Vec<AvaServer>, String> {
    let store = app.state::<Store>();
    let project = match project_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => Some(
            store
                .read(|d| d.projects.iter().find(|p| p.id == id).cloned())
                .ok_or("This project is gone.")?,
        ),
        None => None,
    };
    let vault = app
        .try_state::<crate::user_settings::SettingsPath>()
        .is_some_and(|s| crate::memory::vault(&s.0).is_some());
    let caller = Caller {
        project: project.as_ref().map(|p| p.id.clone()),
        ..Caller::default()
    };
    let all = crate::board::every_tool(&caller);
    Ok(SERVERS
        .into_iter()
        .map(|server| {
            let reason = left_out(server, project.as_ref(), vault);
            AvaServer {
                id: server,
                name: server.name(),
                url: server.url(),
                about: server.about(),
                tools: tools(Endpoint::Server(server), &caller, all.clone())
                    .iter()
                    .filter_map(|t| t["name"].as_str().map(str::to_owned))
                    .collect(),
                addon: server.addon(),
                given: reason.is_none(),
                reason,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(addons: Option<Vec<&str>>) -> Project {
        let mut project: Project = serde_json::from_str(r#"{"id":"p1","name":"A","createdAt":1}"#).unwrap();
        project.addons = addons.map(|a| a.into_iter().map(str::to_owned).collect());
        project
    }

    #[test]
    fn reads_the_endpoint_from_the_path() {
        assert_eq!(endpoint("/mcp"), Endpoint::Legacy);
        assert_eq!(endpoint("/"), Endpoint::Legacy);
        assert_eq!(endpoint("/mcp/"), Endpoint::Legacy);
        assert_eq!(endpoint("/mcp/board"), Endpoint::Server(Server::Board));
        assert_eq!(endpoint("/mcp/board/"), Endpoint::Server(Server::Board));
        assert_eq!(endpoint("/mcp/memory?x=1"), Endpoint::Server(Server::Memory));
        assert_eq!(endpoint("/mcp/orchestrator"), Endpoint::Server(Server::Orchestrator));
        assert_eq!(endpoint("/mcp/nope"), Endpoint::Unknown);
    }

    #[test]
    fn every_tool_is_on_one_server_and_the_old_endpoint_lists_them_all() {
        let caller = Caller::default();
        let all = crate::board::every_tool(&caller);
        let mut seen = 0;
        for server in SERVERS {
            let listed = tools(Endpoint::Server(server), &caller, all.clone());
            for tool in &listed {
                let name = tool["name"].as_str().unwrap();
                assert_eq!(server_of(name), server, "{name}");
                assert!(misplaced(Endpoint::Server(server), name).is_none());
            }
            seen += listed.len();
        }
        assert_eq!(seen, all.len(), "no tool is left out of the servers");
        assert_eq!(tools(Endpoint::Legacy, &caller, all.clone()).len(), all.len());
        // An agent that got AVA's servers at launch sees nothing at the old endpoint.
        let split = Caller {
            split: true,
            ..Caller::default()
        };
        assert!(tools(Endpoint::Legacy, &split, all.clone()).is_empty());
        let names = |server| -> Vec<String> {
            tools(Endpoint::Server(server), &caller, all.clone())
                .iter()
                .map(|t| t["name"].as_str().unwrap().to_owned())
                .collect()
        };
        for name in BOARD_TOOLS {
            assert!(names(Server::Board).iter().any(|n| n == name), "{name} is a board tool");
        }
        assert!(names(Server::Orchestrator).contains(&"delegate_task".to_owned()));
        assert!(names(Server::Orchestrator).contains(&"send_message".to_owned()));
        assert_eq!(names(Server::Ask), ["ask_user", "ask_answer", "ask_cancel"]);
        assert!(names(Server::Memory).contains(&"memory_search".to_owned()));
        assert!(names(Server::Design).iter().all(|n| n.starts_with("design_")));
        assert!(names(Server::Pages).iter().all(|n| n.starts_with("page_")));
        assert!(names(Server::Pages).contains(&"page_write".to_owned()));
        assert_eq!(
            misplaced(Endpoint::Server(Server::Design), "list_tasks").as_deref(),
            Some("list_tasks is not a tool of ava-design: it is on ava-board.")
        );
        assert!(misplaced(Endpoint::Legacy, "list_tasks").is_none());
    }

    #[test]
    fn a_project_gets_its_core_servers_and_its_add_ons() {
        let core = [Server::Board, Server::Orchestrator, Server::Ask, Server::Pages];
        assert_eq!(for_project(Some(&project(Some(vec![]))), true), core);
        assert_eq!(
            for_project(Some(&project(Some(vec!["memory", "railway"]))), true),
            [
                Server::Board,
                Server::Orchestrator,
                Server::Ask,
                Server::Memory,
                Server::Pages
            ]
        );
        // Without a vault there is no memory to give.
        assert_eq!(for_project(Some(&project(Some(vec!["memory"]))), false), core);
        assert_eq!(
            for_project(Some(&project(Some(vec!["design"]))), true),
            [
                Server::Board,
                Server::Orchestrator,
                Server::Ask,
                Server::Design,
                Server::Pages
            ]
        );
        // The lead gets every server that has tools.
        assert_eq!(
            for_project(None, true),
            [
                Server::Board,
                Server::Orchestrator,
                Server::Ask,
                Server::Memory,
                Server::Design,
                Server::Pages
            ]
        );
        assert_eq!(
            left_out(Server::Design, Some(&project(Some(vec![]))), true).as_deref(),
            Some("Add the Design view to give it.")
        );
        assert_eq!(left_out(Server::Pages, None, true), None);
    }

    #[test]
    fn a_project_from_before_add_ons_keeps_what_its_sidebar_listed() {
        let mut old = project(None);
        assert!(has_addon(&old, "memory"));
        assert!(!has_addon(&old, "design"));
        old.tab_layout = Some(crate::store::TabLayout {
            order: vec!["overview".into(), "design".into(), "memory".into()],
            hidden: vec!["memory".into()],
        });
        assert!(has_addon(&old, "design"));
        assert!(!has_addon(&old, "memory"));
        assert!(has_addon(&project(Some(vec!["design"])), "design"));
    }

    #[test]
    fn claude_gets_the_servers_with_headers_read_from_its_terminal() {
        let entries = claude_entries(&[Server::Board, Server::Ask]);
        let board = &entries["ava-board"];
        assert_eq!(board["type"], "http");
        assert_eq!(board["url"], "http://127.0.0.1:9130/mcp/board");
        assert_eq!(board["headers"]["Authorization"], "Bearer ${AVA_PROJECT_ID:-}");
        assert_eq!(board["headers"]["X-Ava-Token"], "${AVA_LOCAL_TOKEN:-}");
        assert_eq!(board["headers"]["X-Ava-Terminal"], "${AVA_TERMINAL_ID:-}");
        assert_eq!(board["headers"]["X-Ava-Ask-Wait"], "3600");
        assert!(board.get("timeout").is_none());
        assert_eq!(entries["ava-ask"]["timeout"], 3_660_000);
    }

    #[test]
    fn codex_gets_the_servers_and_the_old_entry_turned_off() {
        let args = codex_args(&[Server::Board], true, true).join(" ");
        assert!(args.starts_with("-c mcp_servers.ava-boards.enabled=false"));
        assert!(args.contains("mcp_servers.ava-board.url=\"http://127.0.0.1:9130/mcp/board\""));
        assert!(args.contains("mcp_servers.ava-board.bearer_token_env_var=\"AVA_PROJECT_ID\""));
        assert!(args.contains("\"X-Ava-Token\" = \"AVA_LOCAL_TOKEN\""));
        assert!(args.contains("mcp_servers.ava-board.tool_timeout_sec=3660"));
        assert!(
            !codex_args(&[Server::Board], false, true)
                .join(" ")
                .contains("ava-boards")
        );
        assert!(codex_args(&[], true, true).is_empty());
        // The lead has no project: no bearer variable, which Codex would refuse empty.
        let lead = codex_args(&[Server::Board], false, false).join(" ");
        assert!(!lead.contains("bearer_token_env_var"), "{lead}");
        assert!(lead.contains("mcp_servers.ava-board.url="));
        assert!(lead.contains("\"X-AVA-Member\" = \"AVA_MEMBER_ID\""));
        assert_eq!(servers_value(&[Server::Board, Server::Ask]), "board,ask");
    }

    #[test]
    fn knows_its_own_tools_by_their_server() {
        assert!(is_own_tool("mcp__ava-boards__claim_task"));
        assert!(is_own_tool("mcp__ava-board__claim_task"));
        assert!(is_own_tool("mcp__ava-memory__memory_search"));
        assert!(!is_own_tool("mcp__ava-ide__openFile"));
        assert!(!is_own_tool("mcp__linear__list_issues"));
        assert!(!is_own_tool("Bash"));
        // Every server is allowed in a headless run.
        for server in SERVERS {
            assert!(
                crate::runs::BOARDS_TOOLS
                    .split(',')
                    .any(|t| t == format!("mcp__{}", server.name()))
            );
        }
    }
}
