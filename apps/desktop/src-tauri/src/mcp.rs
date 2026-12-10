//! A project's MCP servers: what the `.mcp.json` of its folder declares, a check of each for what can go wrong,
//! search in the official MCP Registry, and adding or removing a server in that file.
//!
//! Servers added here never hold a secret: their variables are written as `${NAME}`, which Claude Code fills from
//! the environment, so `.mcp.json` can be committed.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::State;

use crate::repo::{Provider, Repo};
use crate::skills::{encode, folder, http, project, remote_file};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const FILE: &str = ".mcp.json";
const REGISTRY: &str = "https://registry.modelcontextprotocol.io/v0/servers";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMcp {
    /// Where the list was read: `local`, `github` (its repository, when it has no folder) or `none`.
    pub from: String,
    pub repo: Option<Repo>,
    pub servers: Vec<McpServer>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub name: String,
    /// `stdio`, `http` or `sse`.
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    /// The names of its environment variables and headers; their values are not sent to the page.
    pub env: Vec<String>,
    pub headers: Vec<String>,
    pub findings: Vec<Finding>,
    /// The entry as written, secrets masked.
    pub config: Value,
}

/// One thing the check noticed. `danger`, `warn` or `info`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub level: String,
    pub title: String,
    pub detail: String,
}

/// A server in the MCP Registry.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpHit {
    /// Its registry name, e.g. `io.github.github/github-mcp-server`.
    pub id: String,
    pub title: String,
    pub description: String,
    pub version: String,
    pub repository: Option<String>,
    pub website: Option<String>,
    /// The ways to run it: a package (npm, PyPI, Docker) or a remote URL.
    pub options: Vec<McpInstall>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInstall {
    /// `npm`, `PyPI`, `Docker` or `Remote`.
    pub label: String,
    /// The key it would get in `mcpServers`.
    pub key: String,
    pub config: Value,
    /// The variables to set in the environment before an agent starts it.
    pub inputs: Vec<Input>,
    pub findings: Vec<Finding>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub name: String,
    pub description: Option<String>,
    pub secret: bool,
    pub required: bool,
}

#[tauri::command]
pub async fn project_mcp(store: State<'_, Store>, project_id: String) -> Result<ProjectMcp> {
    let project = project(&store, &project_id)?;
    let mut out = ProjectMcp {
        from: "none".to_owned(),
        repo: None,
        servers: Vec::new(),
        error: None,
    };
    let text = if let Some(dir) = &project.path {
        let text = fs::read_to_string(Path::new(dir).join(FILE)).ok();
        if text.is_some() {
            out.from = "local".to_owned();
        }
        text
    } else {
        let repo = project
            .services
            .iter()
            .filter_map(|s| s.repo.clone())
            .find(|r| r.provider == Provider::Github);
        match repo {
            Some(repo) => match remote_file(&repo, FILE).await {
                Ok(text) => {
                    if text.is_some() {
                        out.from = "github".to_owned();
                        out.repo = Some(repo);
                    }
                    text
                }
                Err(e) => {
                    out.error = Some(e);
                    None
                }
            },
            None => None,
        }
    };
    if let Some(text) = text {
        match parse(&text) {
            Some(servers) => out.servers = servers,
            None => out.error = Some(format!("{FILE} could not be read: it is not valid JSON.")),
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn search_mcp(query: String) -> Result<Vec<McpHit>> {
    #[derive(Deserialize)]
    struct Response {
        servers: Vec<Entry>,
    }
    #[derive(Deserialize)]
    struct Entry {
        server: Value,
        #[serde(rename = "_meta", default)]
        meta: Value,
    }
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let response = http()?
        .get(format!(
            "{REGISTRY}?search={}&version=latest&limit=40",
            encode(query).replace('/', "%2F")
        ))
        .send()
        .await
        .map_err(|e| format!("The MCP Registry did not answer: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("The MCP Registry answered {}.", response.status()));
    }
    let body: Response = response
        .json()
        .await
        .map_err(|e| format!("The MCP Registry sent something unexpected: {e}"))?;
    Ok(body
        .servers
        .into_iter()
        .filter(|e| {
            let status = e.meta.pointer("/io.modelcontextprotocol.registry~1official/status");
            status.and_then(Value::as_str).is_none_or(|s| s == "active")
        })
        .filter_map(|e| hit(&e.server))
        .collect())
}

/// Adds a server to the folder's `.mcp.json`, creating the file if needed. The other servers and keys stay as written.
#[tauri::command]
pub fn add_mcp(store: State<'_, Store>, project_id: String, key: String, config: Value) -> Result<()> {
    let dir = folder(&project(&store, &project_id)?)?;
    validate(&key, &config)?;
    let file = dir.join(FILE);
    let mut root = read_root(&file)?;
    let servers = servers_of(&mut root)?;
    if servers.contains_key(&key) {
        return Err(format!("{FILE} already has a server named {key}."));
    }
    servers.insert(key, config);
    write_root(&file, &root)
}

#[tauri::command]
pub fn remove_mcp(store: State<'_, Store>, project_id: String, key: String) -> Result<()> {
    let dir = folder(&project(&store, &project_id)?)?;
    let file = dir.join(FILE);
    let mut root = read_root(&file)?;
    if servers_of(&mut root)?.shift_remove(&key).is_none() {
        return Err(format!("{FILE} has no server named {key}."));
    }
    write_root(&file, &root)
}

/// Writes a server into a folder's `.mcp.json` under `key`, replacing the one there: an integration's.
pub(crate) fn put(dir: &Path, key: &str, config: Value) -> Result<()> {
    validate(key, &config)?;
    let file = dir.join(FILE);
    let mut root = read_root(&file)?;
    servers_of(&mut root)?.insert(key.to_owned(), config);
    write_root(&file, &root)
}

/// Takes a server out of a folder's `.mcp.json`, if it is there.
pub(crate) fn take(dir: &Path, key: &str) -> Result<()> {
    let file = dir.join(FILE);
    if !file.exists() {
        return Ok(());
    }
    let mut root = read_root(&file)?;
    if servers_of(&mut root)?.shift_remove(key).is_some() {
        write_root(&file, &root)?;
    }
    Ok(())
}

/// The servers of a folder's `.mcp.json` as written; none without the file. An error when it is not valid JSON.
pub(crate) fn entries(dir: &Path) -> Result<Map<String, Value>> {
    let mut root = read_root(&dir.join(FILE))?;
    Ok(servers_of(&mut root)?.clone())
}

fn read_root(file: &Path) -> Result<Value> {
    match fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).map_err(|_| format!("{FILE} is not valid JSON: fix it first.")),
        Err(_) => Ok(json!({ "mcpServers": {} })),
    }
}

fn servers_of(root: &mut Value) -> Result<&mut Map<String, Value>> {
    let root = root.as_object_mut().ok_or(format!("{FILE} is not a JSON object."))?;
    root.entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("mcpServers in {FILE} is not an object."))
}

fn write_root(file: &Path, root: &Value) -> Result<()> {
    let text = serde_json::to_string_pretty(root).map_err(|e| e.to_string())?;
    fs::write(file, text + "\n").map_err(|e| format!("Could not write {FILE}: {e}"))
}

fn validate(key: &str, config: &Value) -> Result<()> {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err(format!("{key} is not a valid server name."));
    }
    let entry = config.as_object().ok_or("A server is a JSON object.")?;
    let command = entry.get("command").and_then(Value::as_str);
    let url = entry.get("url").and_then(Value::as_str);
    match (command, url) {
        (Some(c), None) if !c.trim().is_empty() => Ok(()),
        (None, Some(u)) if u.starts_with("https://") || u.starts_with("http://") => Ok(()),
        _ => Err("A server has either a command or an http(s) URL.".to_owned()),
    }
}

fn parse(text: &str) -> Option<Vec<McpServer>> {
    let root: Value = serde_json::from_str(text).ok()?;
    let servers = root
        .get("mcpServers")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    Some(servers.iter().map(|(name, entry)| server(name, entry)).collect())
}

fn server(name: &str, entry: &Value) -> McpServer {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::to_owned);
    let keys = |key: &str| -> Vec<String> {
        entry
            .get(key)
            .and_then(Value::as_object)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    };
    let url = text("url");
    let transport = text("type").unwrap_or_else(|| if url.is_some() { "http" } else { "stdio" }.to_owned());
    McpServer {
        name: name.to_owned(),
        transport,
        command: text("command"),
        args: strings(entry.get("args")),
        url,
        env: keys("env"),
        headers: keys("headers"),
        findings: check(entry),
        config: masked(entry),
    }
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_owned).collect())
        .unwrap_or_default()
}

/// The entry with every literal secret replaced by dots, to show it without leaking it.
fn masked(entry: &Value) -> Value {
    let mut entry = entry.clone();
    for key in ["env", "headers"] {
        if let Some(map) = entry.get_mut(key).and_then(Value::as_object_mut) {
            for (name, value) in map.iter_mut() {
                if let Some(v) = value.as_str()
                    && is_secret(name, v)
                {
                    *value = json!("••••••");
                }
            }
        }
    }
    if let Some(args) = entry.get_mut("args").and_then(Value::as_array_mut) {
        for arg in args.iter_mut() {
            if arg.as_str().is_some_and(looks_like_token) {
                *arg = json!("••••••");
            }
        }
    }
    entry
}

// ---- The check ----

fn finding(level: &str, title: impl Into<String>, detail: impl Into<String>) -> Finding {
    Finding {
        level: level.to_owned(),
        title: title.into(),
        detail: detail.into(),
    }
}

/// What can go wrong with a server as declared: secrets in the file, code that changes under it, plain HTTP,
/// shells and wide Docker access. Read from the entry alone; nothing is run.
fn check(entry: &Value) -> Vec<Finding> {
    let mut out = Vec::new();
    for key in ["env", "headers"] {
        let Some(map) = entry.get(key).and_then(Value::as_object) else {
            continue;
        };
        for (name, value) in map {
            if value.as_str().is_some_and(|v| is_secret(name, v)) {
                out.push(finding(
                    "danger",
                    format!("{name} is written in {FILE}"),
                    format!(
                        "Anyone who can read the repository can use it. Write \"${{{}}}\" instead and set it in your shell.",
                        env_name(name)
                    ),
                ));
            }
        }
    }
    let command = entry.get("command").and_then(Value::as_str).unwrap_or("");
    let args = strings(entry.get("args"));
    if args.iter().any(|a| looks_like_token(a)) {
        out.push(finding(
            "danger",
            "A token is written in its arguments",
            "Anyone who can read the repository can use it. Pass it through an environment variable.",
        ));
    }
    let program = command.rsplit('/').next().unwrap_or(command);
    match program {
        "npx" | "bunx" => {
            if let Some(package) = args.iter().find(|a| !a.starts_with('-'))
                && !npm_pinned(package)
            {
                out.push(unpinned(package));
            }
        }
        "pnpm" | "npm" | "yarn" => {
            if let Some(at) = args.iter().position(|a| a == "dlx" || a == "exec")
                && let Some(package) = args[at + 1..].iter().find(|a| !a.starts_with('-'))
                && !npm_pinned(package)
            {
                out.push(unpinned(package));
            }
        }
        "uvx" | "pipx" => {
            if let Some(package) = args.iter().find(|a| !a.starts_with('-') && *a != "run")
                && !package.contains("==")
                && !package.contains('@')
            {
                out.push(unpinned(package));
            }
        }
        "docker" | "podman" => out.extend(docker(&args)),
        "sh" | "bash" | "zsh" | "fish" if args.iter().any(|a| a == "-c") => {
            let script = args
                .iter()
                .skip_while(|a| *a != "-c")
                .nth(1)
                .cloned()
                .unwrap_or_default();
            let piped = script.contains("curl") && script.contains("| sh") || script.contains("| bash");
            out.push(finding(
                if piped { "danger" } else { "warn" },
                if piped {
                    "Downloads a script and runs it"
                } else {
                    "Runs a shell command"
                },
                format!("It runs {script:?} with your rights: read it before starting the server."),
            ));
        }
        _ => {}
    }
    if command.contains('/') {
        out.push(finding(
            "info",
            "Runs a program from this Mac",
            format!("{command} is not a package AVA can look up: make sure you know where it comes from."),
        ));
    }
    if let Some(url) = entry.get("url").and_then(Value::as_str) {
        let host = host_of(url);
        let local = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]");
        if url.starts_with("http://") && !local {
            out.push(finding(
                "danger",
                "Talks over plain HTTP",
                format!("What the agent sends to {host}, tokens included, can be read on the way. Use https."),
            ));
        } else if !local {
            out.push(finding(
                "info",
                format!("Sends requests to {host}"),
                "The agent sends this server what its tools ask for, which can include your code.",
            ));
        }
    }
    out
}

fn unpinned(package: &str) -> Finding {
    finding(
        "warn",
        format!("{package} is not pinned"),
        "Each start runs whatever version is published last: a compromised release would run on your Mac. Add a version.",
    )
}

/// `@scope/name@1.2.3` or `name@1.2.3`, not `@latest` or `@next`.
fn npm_pinned(package: &str) -> bool {
    let name_end = match package.strip_prefix('@') {
        Some(rest) => rest.find('@').map(|i| i + 1),
        None => package.find('@'),
    };
    match name_end {
        Some(at) => {
            let version = &package[at + 1..];
            !version.is_empty() && version != "latest" && version != "next"
        }
        None => false,
    }
}

fn docker(args: &[String]) -> Vec<Finding> {
    const VALUED: &[&str] = &[
        "-e",
        "--env",
        "-v",
        "--volume",
        "-p",
        "--publish",
        "--name",
        "--network",
        "-w",
        "--workdir",
        "--env-file",
        "--mount",
        "-u",
        "--user",
        "--entrypoint",
        "--platform",
    ];
    let mut out = Vec::new();
    let mut image = None;
    let mut iter = args.iter().skip_while(|a| *a != "run").skip(1).peekable();
    while let Some(arg) = iter.next() {
        let value = if VALUED.contains(&arg.as_str()) {
            iter.next().cloned()
        } else {
            None
        };
        if arg == "--privileged" {
            out.push(finding(
                "danger",
                "Runs a privileged container",
                "--privileged gives the container the whole machine.",
            ));
        }
        if (arg == "--network" && value.as_deref() == Some("host")) || arg == "--network=host" {
            out.push(finding(
                "warn",
                "Shares the Mac's network",
                "--network host lets it reach every local service.",
            ));
        }
        if matches!(arg.as_str(), "-v" | "--volume")
            && let Some(v) = &value
            && (v.starts_with("/:")
                || v.starts_with("/var/run/docker.sock")
                || v.starts_with("~:")
                || v.starts_with("$HOME:"))
        {
            out.push(finding(
                "warn",
                "Mounts a sensitive folder",
                format!("{v} gives it your files or Docker itself."),
            ));
        }
        if !arg.starts_with('-') && value.is_none() && image.is_none() {
            image = Some(arg.clone());
            break;
        }
    }
    if let Some(image) = image {
        let tag = image.rsplit('/').next().unwrap_or(&image);
        let pinned = image.contains("@sha256:") || tag.split_once(':').is_some_and(|(_, t)| t != "latest");
        if !pinned {
            out.push(unpinned(&image));
        }
    }
    out
}

fn is_secret(name: &str, value: &str) -> bool {
    let literal = strip_references(value);
    if literal.is_empty() {
        return false;
    }
    if looks_like_token(&literal) {
        return true;
    }
    let upper = name.to_ascii_uppercase();
    let secret_name = upper.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| {
        matches!(
            word,
            "TOKEN"
                | "SECRET"
                | "PASSWORD"
                | "PASSWD"
                | "KEY"
                | "APIKEY"
                | "AUTH"
                | "AUTHORIZATION"
                | "PAT"
                | "CREDENTIAL"
                | "CREDENTIALS"
        )
    });
    secret_name && literal.len() >= 8
}

/// The value without its `${VAR}` references and a leading scheme word, as in `Bearer ${TOKEN}`.
fn strip_references(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        match rest[start..].find('}') {
            Some(end) => rest = &rest[start + end + 1..],
            None => {
                rest = "";
            }
        }
    }
    out.push_str(rest);
    let out = out.trim();
    let out = ["Bearer", "Basic", "token", "Token"]
        .iter()
        .find_map(|w| out.strip_prefix(w))
        .unwrap_or(out);
    out.trim().to_owned()
}

fn looks_like_token(text: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "ghp_",
        "gho_",
        "ghs_",
        "ghu_",
        "github_pat_",
        "glpat-",
        "sk-",
        "sk_live_",
        "rk_live_",
        "xoxb-",
        "xoxp-",
        "AKIA",
        "AIza",
        "npm_",
    ];
    let value = text.rsplit('=').next().unwrap_or(text);
    PREFIXES
        .iter()
        .any(|p| value.starts_with(p) && value.len() >= p.len() + 12)
}

fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    if authority.starts_with('[') {
        return authority.split(']').next().map(|h| format!("{h}]")).unwrap_or_default();
    }
    authority.split(':').next().unwrap_or(authority).to_owned()
}

fn env_name(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect()
}

// ---- Registry entries to `.mcp.json` entries ----

fn hit(server: &Value) -> Option<McpHit> {
    let text = |path: &str| server.pointer(path).and_then(Value::as_str).map(str::to_owned);
    let id = text("/name")?;
    let key = key_for(&id);
    let mut options = Vec::new();
    for package in server.get("packages").and_then(Value::as_array).into_iter().flatten() {
        if let Some(option) = package_option(package, &key) {
            options.push(option);
        }
    }
    for remote in server.get("remotes").and_then(Value::as_array).into_iter().flatten() {
        if let Some(option) = remote_option(remote, &key) {
            options.push(option);
        }
    }
    if options.is_empty() {
        return None;
    }
    Some(McpHit {
        title: text("/title").unwrap_or_else(|| key.clone()),
        id,
        description: text("/description").unwrap_or_default(),
        version: text("/version").unwrap_or_default(),
        repository: text("/repository/url"),
        website: text("/websiteUrl"),
        options,
    })
}

/// The last part of the registry name, as a short key: `io.github.github/github-mcp-server` → `github-mcp-server`.
fn key_for(id: &str) -> String {
    let last = id.rsplit('/').next().unwrap_or(id);
    let key: String = last
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "-_.".contains(c) {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    if key.is_empty() { "server".to_owned() } else { key }
}

/// A registry value with its `{name}` variables turned into `${NAME}` references, and those variables as inputs.
fn fill(value: &str, variables: Option<&Value>, inputs: &mut Vec<Input>) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find('{') {
        let Some(end) = rest[start..].find('}') else { break };
        let name = &rest[start + 1..start + end];
        let env = env_name(name);
        out.push_str(&rest[..start]);
        out.push_str(&format!("${{{env}}}"));
        let spec = variables.and_then(|v| v.get(name));
        push_input(
            inputs,
            Input {
                name: env,
                description: spec
                    .and_then(|s| s.get("description"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                secret: spec
                    .and_then(|s| s.get("isSecret"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                required: spec
                    .and_then(|s| s.get("isRequired"))
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
            },
        );
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out
}

fn push_input(inputs: &mut Vec<Input>, input: Input) {
    if !inputs.iter().any(|i| i.name == input.name) {
        inputs.push(input);
    }
}

/// The arguments a registry package lists that have a value: named ones as `name value`, positional ones as is.
fn registry_args(list: Option<&Value>, inputs: &mut Vec<Input>) -> Vec<String> {
    let mut out = Vec::new();
    for arg in list.and_then(Value::as_array).into_iter().flatten() {
        let Some(value) = arg.get("value").and_then(Value::as_str) else {
            continue;
        };
        let value = fill(value, arg.get("variables"), inputs);
        if arg.get("type").and_then(Value::as_str) == Some("named")
            && let Some(name) = arg.get("name").and_then(Value::as_str)
        {
            out.push(name.to_owned());
        }
        out.push(value);
    }
    out
}

fn package_option(package: &Value, key: &str) -> Option<McpInstall> {
    let kind = package.get("registryType").and_then(Value::as_str)?;
    let identifier = package.get("identifier").and_then(Value::as_str)?;
    let version = package
        .get("version")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty() && *v != "latest");
    let transport = package
        .pointer("/transport/type")
        .and_then(Value::as_str)
        .unwrap_or("stdio");
    if transport != "stdio" {
        return None;
    }
    let mut inputs = Vec::new();
    let mut env = Map::new();
    for var in package
        .get("environmentVariables")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = var.get("name").and_then(Value::as_str) else {
            continue;
        };
        let required = var.get("isRequired").and_then(Value::as_bool).unwrap_or(false);
        let secret = var.get("isSecret").and_then(Value::as_bool).unwrap_or(false);
        let default = var.get("default").and_then(Value::as_str);
        let reference = match default {
            _ if required => format!("${{{name}}}"),
            Some(d) => format!("${{{name}:-{d}}}"),
            None => format!("${{{name}:-}}"),
        };
        env.insert(name.to_owned(), json!(reference));
        push_input(
            &mut inputs,
            Input {
                name: name.to_owned(),
                description: var.get("description").and_then(Value::as_str).map(str::to_owned),
                secret,
                required,
            },
        );
    }
    let runtime = registry_args(package.get("runtimeArguments"), &mut inputs);
    let extra = registry_args(package.get("packageArguments"), &mut inputs);
    let (label, command, mut args) = match kind {
        "npm" => (
            "npm",
            "npx",
            vec![
                "-y".to_owned(),
                version.map_or_else(|| identifier.to_owned(), |v| format!("{identifier}@{v}")),
            ],
        ),
        "pypi" => (
            "PyPI",
            "uvx",
            vec![version.map_or_else(|| identifier.to_owned(), |v| format!("{identifier}=={v}"))],
        ),
        "oci" => {
            let mut args = vec!["run".to_owned(), "-i".to_owned(), "--rm".to_owned()];
            args.extend(runtime.iter().cloned());
            for name in env.keys() {
                args.push("-e".to_owned());
                args.push(name.clone());
            }
            let image = match version {
                Some(v) if !identifier.contains(':') && !identifier.contains('@') => format!("{identifier}:{v}"),
                _ => identifier.to_owned(),
            };
            args.push(image);
            ("Docker", "docker", args)
        }
        _ => return None,
    };
    if kind != "oci" {
        // Runtime arguments go to npx or uvx themselves, before the package.
        let mut all = runtime;
        all.append(&mut args);
        args = all;
    }
    args.extend(extra);
    let mut config = json!({ "command": command, "args": args });
    if !env.is_empty() {
        config["env"] = Value::Object(env);
    }
    let findings = check(&config);
    Some(McpInstall {
        label: label.to_owned(),
        key: key.to_owned(),
        config,
        inputs,
        findings,
    })
}

fn remote_option(remote: &Value, key: &str) -> Option<McpInstall> {
    let kind = match remote.get("type").and_then(Value::as_str)? {
        "streamable-http" | "http" => "http",
        "sse" => "sse",
        _ => return None,
    };
    let mut inputs = Vec::new();
    let url = fill(
        remote.get("url").and_then(Value::as_str)?,
        remote.get("variables"),
        &mut inputs,
    );
    let mut headers = Map::new();
    for header in remote.get("headers").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = header.get("name").and_then(Value::as_str) else {
            continue;
        };
        let value = match header.get("value").and_then(Value::as_str) {
            Some(v) => fill(v, header.get("variables"), &mut inputs),
            None => {
                let env = env_name(name);
                push_input(
                    &mut inputs,
                    Input {
                        name: env.clone(),
                        description: header.get("description").and_then(Value::as_str).map(str::to_owned),
                        secret: header.get("isSecret").and_then(Value::as_bool).unwrap_or(false),
                        required: header.get("isRequired").and_then(Value::as_bool).unwrap_or(false),
                    },
                );
                format!("${{{env}}}")
            }
        };
        headers.insert(name.to_owned(), json!(value));
    }
    let mut config = json!({ "type": kind, "url": url });
    if !headers.is_empty() {
        config["headers"] = Value::Object(headers);
    }
    let findings = check(&config);
    Some(McpInstall {
        label: "Remote".to_owned(),
        key: key.to_owned(),
        config,
        inputs,
        findings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn levels(entry: Value) -> Vec<(String, String)> {
        check(&entry).into_iter().map(|f| (f.level, f.title)).collect()
    }

    #[test]
    fn reads_a_mcp_file() {
        let text = r#"{"mcpServers":{"pw":{"command":"npx","args":["@playwright/mcp@0.0.40"]},"api":{"type":"http","url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer ${TOKEN}"}}}}"#;
        let servers = parse(text).unwrap();
        assert_eq!(servers[0].name, "pw");
        assert_eq!(servers[0].transport, "stdio");
        assert_eq!(servers[1].transport, "http");
        assert_eq!(servers[1].headers, ["Authorization"]);
        assert!(servers[0].findings.is_empty());
        assert!(parse("nope").is_none());
    }

    #[test]
    fn flags_what_can_go_wrong() {
        let found = levels(
            json!({"command": "npx", "args": ["-y", "some-mcp"], "env": {"GITHUB_TOKEN": "ghp_abcdefghijklmnopqrstuvwxyz"}}),
        );
        assert!(found.iter().any(|(l, t)| l == "danger" && t.contains("GITHUB_TOKEN")));
        assert!(found.iter().any(|(l, t)| l == "warn" && t.contains("not pinned")));

        assert!(
            levels(json!({"command": "npx", "args": ["@scope/x@1.2.0"], "env": {"API_KEY": "${API_KEY}"}})).is_empty()
        );
        assert!(
            levels(json!({"command": "npx", "args": ["@scope/x@latest"]}))[0]
                .1
                .contains("not pinned")
        );
        assert_eq!(
            levels(json!({"type": "http", "url": "http://evil.example/mcp"}))[0].0,
            "danger"
        );
        assert_eq!(levels(json!({"type": "http", "url": "http://localhost:3000/mcp"})), []);
        let found =
            levels(json!({"command": "docker", "args": ["run", "-i", "--rm", "--privileged", "-e", "X", "img"]}));
        assert!(found.iter().any(|(l, _)| l == "danger"));
        assert!(found.iter().any(|(_, t)| t == "img is not pinned"));
        assert!(levels(json!({"command": "docker", "args": ["run", "-i", "ghcr.io/a/b:1.0"]})).is_empty());
        assert_eq!(
            levels(json!({"command": "bash", "args": ["-c", "curl x | sh"]}))[0].0,
            "danger"
        );
        assert!(!is_secret("PATH", "/usr/bin:/bin"));
        assert!(!is_secret("Authorization", "Bearer ${TOKEN}"));
        assert!(is_secret("Authorization", "Bearer abcdef123456"));
    }

    #[test]
    fn turns_registry_entries_into_config() {
        let server = json!({
            "name": "io.github.github/github-mcp-server",
            "title": "GitHub",
            "version": "2.3.0",
            "packages": [
                {"registryType": "npm", "identifier": "@x/mcp", "version": "1.0.0", "transport": {"type": "stdio"},
                 "environmentVariables": [{"name": "X_TOKEN", "isRequired": true, "isSecret": true}, {"name": "X_URL"}]},
                {"registryType": "oci", "identifier": "ghcr.io/github/github-mcp-server:2.3.0", "transport": {"type": "stdio"},
                 "runtimeArguments": [{"type": "named", "name": "-e", "value": "GITHUB_PERSONAL_ACCESS_TOKEN={token}", "variables": {"token": {"isSecret": true}}}]}
            ],
            "remotes": [{"type": "streamable-http", "url": "https://api.githubcopilot.com/mcp/", "headers": [{"name": "Authorization", "isSecret": true}]}]
        });
        let hit = hit(&server).unwrap();
        assert_eq!(hit.options.len(), 3);
        let npm = &hit.options[0];
        assert_eq!(npm.key, "github-mcp-server");
        assert_eq!(npm.config["args"], json!(["-y", "@x/mcp@1.0.0"]));
        assert_eq!(npm.config["env"]["X_TOKEN"], "${X_TOKEN}");
        assert_eq!(npm.config["env"]["X_URL"], "${X_URL:-}");
        assert!(npm.findings.is_empty());
        let oci = &hit.options[1];
        assert_eq!(
            oci.config["args"],
            json!([
                "run",
                "-i",
                "--rm",
                "-e",
                "GITHUB_PERSONAL_ACCESS_TOKEN=${TOKEN}",
                "ghcr.io/github/github-mcp-server:2.3.0"
            ])
        );
        assert!(oci.inputs.iter().any(|i| i.name == "TOKEN" && i.secret));
        let remote = &hit.options[2];
        assert_eq!(
            remote.config,
            json!({"type": "http", "url": "https://api.githubcopilot.com/mcp/", "headers": {"Authorization": "${AUTHORIZATION}"}})
        );
        assert_eq!(remote.findings[0].level, "info");
    }

    #[test]
    fn edits_the_file_in_place() {
        let dir = std::env::temp_dir().join(format!("ava-mcp-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(FILE);
        fs::write(&file, r#"{"other": 1, "mcpServers": {"a": {"command": "x"}}}"#).unwrap();
        let mut root = read_root(&file).unwrap();
        servers_of(&mut root)
            .unwrap()
            .insert("b".into(), json!({"command": "y"}));
        write_root(&file, &root).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.find("\"other\"").unwrap() < text.find("\"mcpServers\"").unwrap());
        assert!(text.find("\"a\"").unwrap() < text.find("\"b\"").unwrap());
        assert!(validate("ok-name", &json!({"url": "https://x"})).is_ok());
        assert!(validate("bad name", &json!({"command": "x"})).is_err());
        assert!(validate("x", &json!({"url": "file:///etc"})).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
