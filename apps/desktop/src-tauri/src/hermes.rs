//! The Home's Hermes tabs (Chat, Dashboard, Automations, Logs, Configuration): the Hermes Agent installs on this Mac (Docker containers of `nousresearch/hermes-agent`, or a
//! `~/.hermes` folder) and what one holds: its persona (SOUL.md), memory, configuration and the skills it proposed.
//! Read only: Hermes owns these files.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::logging::LogErr;
use crate::user_settings::SettingsPath;

type Result<T> = std::result::Result<T, String>;

const IMAGE: &str = "nousresearch/hermes-agent";
/// The version AVA installs, and suggests updating to: a pinned tag, never `latest`.
pub const DEFAULT_VERSION: &str = "v1.0.0";
/// The container AVA creates when asked to install Hermes, and its data volume.
const NAME: &str = "ava-hermes";
const VOLUME: &str = "ava-hermes-data";
/// Hermes's home inside its container.
const DATA: &str = "/opt/data";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Install {
    /// `docker:<container>` or `folder:<path>`.
    pub id: String,
    pub name: String,
    pub running: bool,
    /// `v1.0.0`, read from `hermes --version` while it runs.
    pub version: Option<String>,
    /// The gateway's Webapp (Hermes Desktop in a browser) on this Mac, when its port is published.
    pub webapp: Option<String>,
    /// Still runs the deprecated web dashboard: the set-up moves it to the Webapp.
    pub old_dashboard: bool,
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
        let folder = crate::agents::home().join(".hermes");
        // Docker stopped: say so, rather than show no Hermes and offer to install one.
        let rows = match crate::docker::docker(&["ps", "-a", "--format", "{{json .}}"]) {
            Ok(rows) => rows,
            Err(error) if !folder.is_dir() && !error.starts_with("Docker is not installed") => return Err(error),
            Err(_) => String::new(),
        };
        for row in rows.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
            if !text("Image").starts_with(IMAGE) {
                continue;
            }
            let name = text("Names");
            let running = text("State") == "running";
            installs.push(Install {
                id: format!("docker:{name}"),
                version: if running { version(&name) } else { tag(&text("Image")) },
                running,
                webapp: published(&text("Ports"), WEBAPP_PORT).map(|p| format!("http://127.0.0.1:{p}")),
                old_dashboard: published(&text("Ports"), OLD_DASHBOARD_PORT).is_some(),
                name,
            });
        }
        if folder.is_dir() {
            installs.push(Install {
                id: format!("folder:{}", folder.display()),
                name: "~/.hermes".into(),
                running: true,
                version: None,
                webapp: None,
                old_dashboard: false,
            });
        }
        Ok(installs)
    })
    .await
}

/// `Hermes Agent v0.23.6 (…)` → `v0.23.6`.
fn version(container: &str) -> Option<String> {
    let out = crate::docker::docker(&["exec", container, "hermes", "--version"]).ok()?;
    out.split_whitespace().find(|w| is_version(w)).map(str::to_owned)
}

fn tag(image: &str) -> Option<String> {
    image
        .rsplit_once(':')
        .map(|(_, t)| t.to_owned())
        .filter(|t| is_version(t))
}

fn is_version(word: &str) -> bool {
    word.strip_prefix('v').is_some_and(|rest| {
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() == 3
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    })
}

/// The released versions on Docker Hub, newest first; the pinned one when the Hub cannot be reached.
#[tauri::command]
pub async fn hermes_versions() -> Result<Vec<String>> {
    let url = format!("https://hub.docker.com/v2/repositories/{IMAGE}/tags?page_size=100&name=v");
    let fetched = async {
        let client = reqwest::Client::builder().user_agent("AVA-Code").build().ok()?;
        let body: Value = client.get(&url).send().await.ok()?.json().await.ok()?;
        let mut tags: Vec<String> = body
            .get("results")?
            .as_array()?
            .iter()
            .filter_map(|t| t.get("name")?.as_str().map(str::to_owned))
            .filter(|t| is_version(t))
            .collect();
        tags.sort_by_key(|t| std::cmp::Reverse(numbers(t)));
        Some(tags)
    }
    .await;
    Ok(fetched
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| vec![DEFAULT_VERSION.to_owned()]))
}

fn numbers(version: &str) -> Vec<u32> {
    version
        .trim_start_matches('v')
        .split('.')
        .filter_map(|p| p.parse().ok())
        .collect()
}

/// Installs Hermes as AVA's own container: the pinned image, its data in a Docker volume, its Webapp on
/// 127.0.0.1:9129 behind a sign-in of its own, the agents' memory vault when one is set, then AVA's set-up.
#[tauri::command]
pub async fn hermes_install(settings: State<'_, SettingsPath>, version: String) -> Result<()> {
    if !is_version(&version) {
        return Err("Pick a released version.".into());
    }
    let vault = crate::memory::vault(&settings.0);
    crate::github::blocking(move || {
        let image = format!("{IMAGE}:{version}");
        crate::docker::docker(&["pull", &image])?;
        let data = format!("{VOLUME}:{DATA}");
        let port = format!("127.0.0.1:{HOST_PORT}:{WEBAPP_PORT}");
        let (user, password) = (
            format!("{SIGN_IN_USER}=ava"),
            format!("{SIGN_IN_PASSWORD}={}", uuid::Uuid::new_v4().simple()),
        );
        let mut args = vec![
            "run",
            "-d",
            "--name",
            NAME,
            "--restart",
            "unless-stopped",
            "-p",
            &port,
            "-v",
            &data,
            "-e",
            &user,
            "-e",
            &password,
            "--label",
            "ava.hermes=1",
        ];
        let mount = vault.as_ref().map(|v| format!("{}:{VAULT}", v.display()));
        let env = format!("OBSIDIAN_VAULT_PATH={VAULT}");
        if let Some(mount) = &mount {
            args.extend(["-v", mount, "-e", &env]);
        }
        args.extend([image.as_str(), "gateway", "run"]);
        crate::docker::docker(&args)?;
        if let Some(vault) = &vault {
            crate::memory::lay_out(vault)?;
            set_up_vault(NAME)?;
        }
        set_up(NAME)
    })
    .await
}

/// The Mac folder mounted as Hermes's memory vault, `/vault` in its container.
#[tauri::command]
pub async fn hermes_vault(install: String) -> Result<Option<String>> {
    crate::github::blocking(move || {
        let Some(container) = install.strip_prefix("docker:") else {
            return Ok(None);
        };
        vault_of(container)
    })
    .await
}

fn vault_of(container: &str) -> Result<Option<String>> {
    let inspect: Value =
        serde_json::from_str(&crate::docker::docker(&["inspect", container])?).map_err(|e| e.to_string())?;
    Ok(inspect
        .pointer("/0/Mounts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|m| m.get("Destination").and_then(Value::as_str) == Some(VAULT))
        .and_then(|m| m.get("Source").and_then(Value::as_str))
        .map(str::to_owned))
}

/// Gives Hermes the agents' memory vault (or takes it back): mounts the folder at `/vault`, recreating the container
/// with its data and settings, links Hermes's core memory to `agents/hermes/`, loads the vault's skills and schedules
/// the nightly consolidation. Taking it back copies the core memory into the container first.
#[tauri::command]
pub async fn hermes_link_vault(install: String, vault: Option<String>) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install can use the vault.")?
        .to_owned();
    crate::github::blocking(move || link_vault(&container, vault.map(PathBuf::from).as_deref())).await
}

fn link_vault(container: &str, vault: Option<&std::path::Path>) -> Result<()> {
    let docker = crate::docker::docker;
    if let Some(vault) = vault {
        if !vault.is_dir() {
            return Err("The vault's folder is gone.".into());
        }
        crate::memory::lay_out(vault)?;
    } else {
        as_hermes(container, UNLINK_SCRIPT)?;
    }
    let inspect: Value = serde_json::from_str(&docker(&["inspect", container])?).map_err(|e| e.to_string())?;
    let mut config = inspect.get(0).ok_or("The container is gone.")?.clone();
    let image = config
        .pointer("/Config/Image")
        .and_then(Value::as_str)
        .ok_or("The container has no image.")?
        .to_owned();
    without_image_defaults(&mut config);
    with_vault(&mut config, vault);
    recreate(container, &run_args(&config, &image))?;
    if vault.is_some() {
        set_up_vault(container)?;
        docker(&["restart", container])?;
    }
    Ok(())
}

/// Where Hermes sees the vault.
const VAULT: &str = "/vault";

/// Puts the vault's mount and `OBSIDIAN_VAULT_PATH` in an inspected container's settings, or takes them out.
fn with_vault(config: &mut Value, vault: Option<&std::path::Path>) {
    if let Some(mounts) = config.pointer_mut("/Mounts").and_then(Value::as_array_mut) {
        mounts.retain(|m| m.get("Destination").and_then(Value::as_str) != Some(VAULT));
        if let Some(vault) = vault {
            mounts.push(serde_json::json!({
                "Type": "bind",
                "Source": vault.display().to_string(),
                "Destination": VAULT,
                "RW": true,
            }));
        }
    }
    if let Some(env) = config.pointer_mut("/Config/Env").and_then(Value::as_array_mut) {
        env.retain(|e| !e.as_str().is_some_and(|e| e.starts_with("OBSIDIAN_VAULT_PATH=")));
        if vault.is_some() {
            env.push(format!("OBSIDIAN_VAULT_PATH={VAULT}").into());
        }
    }
}

/// Run as Hermes in its container once the vault is mounted: its core memory becomes `agents/hermes/` (what it held is
/// moved there), it loads the vault's skills, and a cron job consolidates the memory every night at 03:00.
const LINK_SCRIPT: &str = r#"set -e
t=/vault/agents/hermes; m=/opt/data/memories; mkdir -p "$t"
if [ -L "$m" ]; then [ "$(readlink "$m")" = "$t" ] || { rm "$m"; ln -s "$t" "$m"; }
elif [ -d "$m" ]; then find "$m" -mindepth 1 -maxdepth 1 -exec mv -n {} "$t"/ \; ; rmdir "$m" && ln -s "$t" "$m"
else ln -s "$t" "$m"; fi
hermes config set skills.external_dirs '["/vault/skills"]' >/dev/null
hermes cron list 2>/dev/null | grep -q "Memory consolidation" || hermes cron create "0 3 * * *" \
  --name "Memory consolidation" --workdir /vault --skill vault-memory --skill obsidian --deliver local \
  "Run the nightly memory consolidation described in section 6 of the vault-memory skill: read the indexes, process /vault/inbox and the last two days of journals, promote or supersede facts, keep the indexes under 200 lines, log the run in /vault/_meta/DREAMS.md and in today's team journal. Every file you write must be in English." >/dev/null
"#;

/// Run as Hermes before the vault is taken away: its core memory comes back into the container, the vault's skills
/// and the consolidation job go.
const UNLINK_SCRIPT: &str = r#"m=/opt/data/memories
if [ -L "$m" ]; then t=$(readlink "$m"); rm "$m"; mkdir -p "$m"; cp -a "$t"/MEMORY.md "$t"/USER.md "$m"/ 2>/dev/null || true; fi
hermes config set skills.external_dirs '[]' >/dev/null || true
sed -i '/^HERMES_WRITE_SAFE_ROOT=/s#:/vault##' /opt/data/.env 2>/dev/null || true
for id in $(hermes cron list 2>/dev/null | grep -B1 "Name: *Memory consolidation" | grep -oE '^ *[0-9a-f]{8,}'); do hermes cron remove "$id" >/dev/null || true; done
"#;

/// Run as Hermes: lets its file tools write in the vault. Its image keeps them in `/opt/data` (a list of folders in
/// `HERMES_WRITE_SAFE_ROOT`); `/vault` is added to that list in `.env`, which wins over the container's environment and
/// is read again at every turn and every cron job, so nothing restarts. An empty list restricts nothing: left alone.
const WRITABLE_SCRIPT: &str = r#"set -e
e="${HERMES_HOME:-/opt/data}/.env"; k=HERMES_WRITE_SAFE_ROOT; touch "$e"
if grep -q "^$k=" "$e"; then r=$(sed -n "s/^$k=//p" "$e" | tail -1 | tr -d "\"'"); else r="$HERMES_WRITE_SAFE_ROOT"; fi
case ":$r:" in ::|*:/vault:*) ;; *)
  sed -i "/^$k=/d" "$e"; [ -z "$(tail -c1 "$e")" ] || echo >> "$e"; echo "$k=$r:/vault" >> "$e" ;;
esac
"#;

/// Waits for Hermes's home to be ready (a new container fills its volume as it starts), then links the vault.
fn set_up_vault(container: &str) -> Result<()> {
    wait_ready(container);
    as_hermes(container, WRITABLE_SCRIPT)?;
    as_hermes(container, LINK_SCRIPT).map(drop)
}

/// The vault of an install linked before AVA made it writable and changed the consolidation's rules: both brought up
/// to date. Nothing to do without a vault, as linking one does it.
pub(crate) fn refresh_vault(container: &str) -> Result<()> {
    let Some(vault) = vault_of(container)? else {
        return Ok(());
    };
    as_hermes(container, WRITABLE_SCRIPT)?;
    crate::memory::lay_out(std::path::Path::new(&vault))
}

/// Waits up to a minute for Hermes's home to be ready: a new container fills its volume as it starts.
fn wait_ready(container: &str) {
    for _ in 0..60 {
        if crate::docker::docker(&["exec", container, "test", "-f", &format!("{DATA}/config.yaml")]).is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
}

/// A shell script run in the container as Hermes's own user, in its home.
fn as_hermes(container: &str, script: &str) -> Result<String> {
    crate::docker::docker(&[
        "exec",
        "-u",
        "hermes",
        "-e",
        "HOME=/opt/data",
        "-w",
        DATA,
        container,
        "sh",
        "-c",
        script,
    ])
}

// ---- AVA's set-up ---------------------------------------------------------------------------------------------------

/// Where the Webapp listens in the container, and the port AVA publishes it on, on this Mac only.
const WEBAPP_PORT: &str = "9120";
const HOST_PORT: &str = "9129";
/// The deprecated dashboard's port, in containers made before the Webapp.
const OLD_DASHBOARD_PORT: &str = "9119";
/// The Webapp's sign-in, read by Hermes's basic sign-in from its environment: AVA keeps no copy.
const SIGN_IN_USER: &str = "HERMES_DASHBOARD_BASIC_AUTH_USERNAME";
const SIGN_IN_PASSWORD: &str = "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD";

/// AVA's orchestrator persona, written over Hermes's stock one (never over the user's), and the first meeting, where
/// Hermes gets to know the user, read in its next conversation then deleted.
const SOUL: &str = include_str!("../hermes/SOUL.md");
const BOOTSTRAP: &str = include_str!("../hermes/BOOTSTRAP.md");

/// Bundled skills with nothing to do with orchestrating projects: off, so they do not crowd Hermes's context.
const UNRELATED_SKILLS: &[&str] = &[
    "songwriting-and-ai-music",
    "ascii-video",
    "p5js",
    "baoyu-infographic",
    "manim-video",
    "arxiv",
    "competitor-news-monitor",
    "product-price-monitor",
    "xurl",
    "himalaya",
    "microsoft-office",
    "teams-meeting-pipeline",
    "email-inbox-triage",
    "computer-use",
];

/// Run as Hermes: the Webapp on, Hermes's own first-contact profile offer off (the first meeting replaces it), the
/// clutter off (unrelated skills, default plugins, its kanban, which AVA's boards replace, and computer use, with no
/// desktop in a container), and the GitHub CLI in its volume, so it survives a new image.
fn set_up_script() -> String {
    let skills = serde_json::to_string(UNRELATED_SKILLS).unwrap_or_default();
    format!(
        r#"set -e
hermes config set webapp.enabled true >/dev/null
hermes config set webapp.host 0.0.0.0 >/dev/null
hermes config set webapp.port {WEBAPP_PORT} >/dev/null
hermes config set onboarding.profile_build off >/dev/null
hermes config set skills.disabled '{skills}' >/dev/null
hermes config set agent.disabled_toolsets '["kanban","computer_use"]' >/dev/null
for p in google hermes-mobile-app-connector qqbot weixin; do hermes plugins disable "$p" >/dev/null 2>&1 || true; done
command -v gh >/dev/null || (
  a=$(uname -m); case "$a" in aarch64|arm64) a=arm64;; *) a=amd64;; esac
  v=$(curl -fsSL https://api.github.com/repos/cli/cli/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -1)
  d=$(mktemp -d); mkdir -p {DATA}/.local/bin
  curl -fsSL "https://github.com/cli/cli/releases/download/v$v/gh_${{v}}_linux_$a.tar.gz" | tar -xz -C "$d"
  mv "$d"/gh_*/bin/gh {DATA}/.local/bin/gh; rm -rf "$d"
) || echo "The GitHub CLI could not be installed." >&2
"#
    )
}

/// Sets a Docker Hermes up as AVA's orchestrator, again whenever asked: moves it from the deprecated dashboard to the
/// Webapp, applies the set-up script, gives it the GitHub token of this Mac's `gh` (refreshed each time), its persona
/// when it still has Hermes's stock one, and the first meeting once, then restarts it.
#[tauri::command]
pub async fn hermes_set_up(install: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install can be set up.")?
        .to_owned();
    crate::github::blocking(move || {
        let inspect: Value =
            serde_json::from_str(&crate::docker::docker(&["inspect", &container])?).map_err(|e| e.to_string())?;
        let mut config = inspect.get(0).ok_or("The container is gone.")?.clone();
        if to_webapp(&mut config) {
            let image = config
                .pointer("/Config/Image")
                .and_then(Value::as_str)
                .ok_or("The container has no image.")?
                .to_owned();
            without_image_defaults(&mut config);
            recreate(&container, &run_args(&config, &image))?;
        }
        set_up(&container)
    })
    .await
}

fn set_up(container: &str) -> Result<()> {
    wait_ready(container);
    as_hermes(container, &set_up_script())?;
    if let Ok(token) = crate::github::gh_token() {
        sign_in_gh(container, &token)?;
    }
    let install = format!("docker:{container}");
    if read(&install, "SOUL.md").is_none_or(|soul| is_stock_soul(&soul)) {
        write_as_hermes(container, "SOUL.md", SOUL)?;
    }
    if read(&install, ".ava-bootstrap").is_none() {
        write_as_hermes(container, "BOOTSTRAP.md", BOOTSTRAP)?;
        write_as_hermes(container, ".ava-bootstrap", "BOOTSTRAP.md written by AVA Code once.\n")?;
    }
    crate::docker::docker(&["restart", container]).map(drop)
}

/// Signs the GitHub CLI in with this Mac's account, in Hermes's home and in the home its terminal uses
/// (`HERMES_HOME/home` in a container): Hermes keeps secrets such as `GH_TOKEN` out of its tools' environment, so only
/// a signed-in `gh` reaches private repositories. The token goes through stdin, and is refreshed at each set-up.
fn sign_in_gh(container: &str, token: &str) -> Result<()> {
    let path = format!("PATH={DATA}/home/bin:{DATA}/.local/bin:/usr/local/bin:/usr/bin:/bin");
    for home in [format!("{DATA}/home"), DATA.to_owned()] {
        let home = format!("HOME={home}");
        pipe(
            &[
                "exec",
                "-i",
                "-u",
                "hermes",
                "-e",
                &home,
                "-e",
                &path,
                container,
                "sh",
                "-c",
                "mkdir -p \"$HOME\" && gh auth login --hostname github.com --with-token && gh auth setup-git",
            ],
            &format!("{token}\n"),
        )?;
    }
    // An older set-up wrote the token to `.env`, where it did nothing.
    as_hermes(
        container,
        &format!("sed -i '/^GH_TOKEN=/d' {DATA}/.env 2>/dev/null || true"),
    )
    .map(drop)
}

/// Hermes's stock persona (an empty file, its seeded text or an old scaffold), which nobody chose: AVA's replaces it.
fn is_stock_soul(soul: &str) -> bool {
    let soul = soul.trim();
    soul.is_empty()
        || (soul.starts_with("You are Hermes Agent,") && soul.len() < 1500)
        || soul.starts_with("# Hermes Agent Persona")
}

/// A file of Hermes's home written as its own user, so Hermes can change or delete it.
fn write_as_hermes(container: &str, path: &str, text: &str) -> Result<()> {
    pipe(
        &[
            "exec",
            "-i",
            "-u",
            "hermes",
            container,
            "sh",
            "-c",
            &format!("cat > {DATA}/{path}"),
        ],
        text,
    )
}

/// Moves an inspected container's settings from the deprecated dashboard to the Webapp: no `HERMES_DASHBOARD`, the
/// published port now the Webapp's, and a sign-in when it has none (the Webapp is reached from outside its container,
/// so Hermes asks for one). False when there is nothing to move.
fn to_webapp(config: &mut Value) -> bool {
    let mut changed = false;
    if let Some(env) = config.pointer_mut("/Config/Env").and_then(Value::as_array_mut) {
        let before = env.len();
        env.retain(|e| e.as_str() != Some("HERMES_DASHBOARD=1"));
        changed |= env.len() != before;
        let has = |key: &str| {
            env.iter()
                .any(|e| e.as_str().is_some_and(|e| e.starts_with(&format!("{key}="))))
        };
        if changed && !has(SIGN_IN_USER) {
            env.push(format!("{SIGN_IN_USER}=ava").into());
            env.push(format!("{SIGN_IN_PASSWORD}={}", uuid::Uuid::new_v4().simple()).into());
        }
    }
    if let Some(ports) = config
        .pointer_mut("/HostConfig/PortBindings")
        .and_then(Value::as_object_mut)
    {
        let old = format!("{OLD_DASHBOARD_PORT}/tcp");
        if let Some(bindings) = ports.remove(&old) {
            ports.insert(format!("{WEBAPP_PORT}/tcp"), bindings);
            changed = true;
        }
    }
    changed
}

/// How to sign in to the Webapp, read from the container's environment.
#[derive(Debug, Serialize)]
pub struct SignIn {
    pub username: String,
    pub password: String,
}

#[tauri::command]
pub async fn hermes_sign_in(install: String) -> Result<Option<SignIn>> {
    crate::github::blocking(move || sign_in(&install)).await
}

/// The Webapp's sign-in, from the container's environment.
fn sign_in(install: &str) -> Result<Option<SignIn>> {
    {
        let Some(container) = install.strip_prefix("docker:") else {
            return Ok(None);
        };
        let inspect: Value =
            serde_json::from_str(&crate::docker::docker(&["inspect", container])?).map_err(|e| e.to_string())?;
        let env: Vec<&str> = inspect
            .pointer("/0/Config/Env")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let value = |key: &str| {
            env.iter()
                .find_map(|e| e.strip_prefix(&format!("{key}=")))
                .map(str::to_owned)
        };
        Ok(value(SIGN_IN_USER)
            .zip(value(SIGN_IN_PASSWORD))
            .map(|(username, password)| SignIn { username, password }))
    }
}

/// Whether the Webapp answers: `ready`, `starting` (its gateway is not ready yet, or nothing listens yet) or `down`
/// (the container is stopped). The Home's Hermes tabs wait for `ready`.
#[tauri::command]
pub async fn hermes_state(app: tauri::AppHandle, install: String, url: Option<String>) -> Result<String> {
    let running = {
        let install = install.clone();
        crate::github::blocking(move || {
            let Some(container) = install.strip_prefix("docker:") else {
                return Ok(true);
            };
            let running = crate::docker::docker(&["inspect", "-f", "{{.State.Running}}", container])?.trim() == "true";
            // What waited for it to run: the integrations' migration and changes made while it was stopped.
            if running {
                use tauri::Manager;
                crate::integrations::hermes::catch_up(&app.state::<crate::store::Store>(), &install);
            }
            Ok(running)
        })
        .await?
    };
    if !running {
        return Ok("down".into());
    }
    let Some(url) = url.filter(|u| u.starts_with("http://127.0.0.1:") || u.starts_with("http://localhost:")) else {
        return Ok("ready".into());
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    Ok(
        match client.get(format!("{}/login", url.trim_end_matches('/'))).send().await {
            Ok(r) if r.status().as_u16() < 500 => "ready",
            _ => "starting",
        }
        .into(),
    )
}

/// Signs the Dashboard tab's webview in to the Webapp, on its sign-in page: the form is filled and sent in the page,
/// so the password goes from the container's environment to the webview, never through AVA's page.
#[tauri::command]
pub async fn hermes_dashboard_sign_in(app: tauri::AppHandle, install: String, label: String) -> Result<()> {
    use tauri::Manager;
    if !label.starts_with("browser-") {
        return Err("Not a browser tab.".into());
    }
    let Some(SignIn { username, password }) = crate::github::blocking(move || sign_in(&install)).await? else {
        return Err("No sign-in in the container: set Hermes up for AVA (Configuration).".into());
    };
    let view = app.get_webview(&label).ok_or("The dashboard has closed.")?;
    let script = format!(
        "(function(){{var f=document.querySelector('form.provider-form');if(!f)return;\
         var u=f.querySelector('input[name=username]'),p=f.querySelector('input[name=password]');if(!u||!p)return;\
         u.value={};p.value={};f.requestSubmit();}})()",
        Value::from(username),
        Value::from(password)
    );
    view.eval(&script).map_err(|e| e.to_string())
}

/// Moves a Hermes container to another version: pulls the image, then recreates the container with the same name,
/// data, ports and settings. The old one is kept until the new one starts, and put back if it does not.
#[tauri::command]
pub async fn hermes_set_version(install: String, version: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install can change version.")?
        .to_owned();
    if !is_version(&version) {
        return Err("Pick a released version.".into());
    }
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        let image = format!("{IMAGE}:{version}");
        docker(&["pull", &image])?;
        let inspect: Value = serde_json::from_str(&docker(&["inspect", &container])?).map_err(|e| e.to_string())?;
        let mut config = inspect.get(0).ok_or("The container is gone.")?.clone();
        without_image_defaults(&mut config);
        recreate(&container, &run_args(&config, &image))
    })
    .await
}

/// Replaces a container by one run with `args`, under the same name. The old one is kept until the new one starts,
/// and put back if it does not.
fn recreate(container: &str, args: &[String]) -> Result<()> {
    let docker = crate::docker::docker;
    let previous = format!("{container}-previous");
    docker(&["rename", container, &previous])?;
    docker(&["stop", &previous])?;
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    if let Err(error) = docker(&refs) {
        let _ = docker(&["rm", "-f", container]);
        docker(&["rename", &previous, container]).log_err(format!("could not put {container} back"));
        docker(&["start", container]).log_err(format!("could not restart {container}"));
        return Err(format!("The new container did not start, the old one is back: {error}"));
    }
    docker(&["rm", &previous]).log_err(format!("could not remove {previous}"));
    Ok(())
}

/// Drops the environment and labels the old image set itself: the new image brings its own.
fn without_image_defaults(config: &mut Value) {
    let old = config
        .pointer("/Config/Image")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let Ok(text) = crate::docker::docker(&["image", "inspect", &old]) else {
        return;
    };
    let Ok(image) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    let defaults = image
        .pointer("/0/Config/Env")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if let Some(env) = config.pointer_mut("/Config/Env").and_then(Value::as_array_mut) {
        env.retain(|e| !defaults.contains(e));
    }
    let labels = image
        .pointer("/0/Config/Labels")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if let Some(own) = config.pointer_mut("/Config/Labels").and_then(Value::as_object_mut) {
        own.retain(|k, v| labels.get(k) != Some(v));
    }
}

/// `docker run` arguments that recreate the inspected container on another image.
fn run_args(config: &Value, image: &str) -> Vec<String> {
    let at = |path: &[&str]| path.iter().try_fold(config, |v, key| v.get(*key));
    let text = |path: &[&str]| at(path).and_then(Value::as_str).unwrap_or_default().to_owned();
    let name = text(&["Name"]).trim_start_matches('/').to_owned();
    let mut args: Vec<String> = vec!["run".into(), "-d".into(), "--name".into(), name];
    let restart = text(&["HostConfig", "RestartPolicy", "Name"]);
    if !restart.is_empty() && restart != "no" {
        args.extend(["--restart".into(), restart]);
    }
    let network = text(&["HostConfig", "NetworkMode"]);
    if !network.is_empty() && network != "default" && network != "bridge" {
        args.extend(["--network".into(), network]);
    }
    if let Some(ports) = at(&["HostConfig", "PortBindings"]).and_then(Value::as_object) {
        for (inside, bindings) in ports {
            for b in bindings.as_array().into_iter().flatten() {
                let ip = b.get("HostIp").and_then(Value::as_str).unwrap_or_default();
                let port = b.get("HostPort").and_then(Value::as_str).unwrap_or_default();
                let host = if ip.is_empty() {
                    port.to_owned()
                } else {
                    format!("{ip}:{port}")
                };
                args.extend(["-p".into(), format!("{host}:{inside}")]);
            }
        }
    }
    for m in at(&["Mounts"]).and_then(Value::as_array).into_iter().flatten() {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
        let source = if field("Type") == "volume" {
            field("Name")
        } else {
            field("Source")
        };
        let mut spec = format!("{source}:{}", field("Destination"));
        if m.get("RW").and_then(Value::as_bool) == Some(false) {
            spec.push_str(":ro");
        }
        args.extend(["-v".into(), spec]);
    }
    for env in at(&["Config", "Env"]).and_then(Value::as_array).into_iter().flatten() {
        if let Some(e) = env.as_str() {
            args.extend(["-e".into(), e.to_owned()]);
        }
    }
    if let Some(labels) = at(&["Config", "Labels"]).and_then(Value::as_object) {
        for (key, value) in labels {
            args.extend([
                "--label".into(),
                format!("{key}={}", value.as_str().unwrap_or_default()),
            ]);
        }
    }
    if let Some(memory) = at(&["HostConfig", "Memory"]).and_then(Value::as_u64).filter(|m| *m > 0) {
        args.extend(["--memory".into(), format!("{memory}b")]);
    }
    if let Some(cpus) = at(&["HostConfig", "NanoCpus"])
        .and_then(Value::as_u64)
        .filter(|c| *c > 0)
    {
        args.extend(["--cpus".into(), format!("{}", cpus as f64 / 1e9)]);
    }
    args.push(image.to_owned());
    for c in at(&["Config", "Cmd"]).and_then(Value::as_array).into_iter().flatten() {
        if let Some(c) = c.as_str() {
            args.push(c.to_owned());
        }
    }
    args
}

/// Hermes's own usage (its sessions and the API calls they made, billed to its provider, apart from the coding agents'
/// subscriptions), from `state.db` of every running Docker install, over the last `days` days.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesUsage {
    pub sessions: u64,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    /// In USD: the provider's actual cost when Hermes knows it, else its estimate.
    pub cost: f64,
    /// `YYYY-MM-DD` → cost, local time.
    pub days: Vec<(String, f64)>,
    /// Model → (sessions, cost), most expensive first.
    pub by_model: Vec<(String, u64, f64)>,
    /// Where the sessions came from (cli, discord, api…) → sessions.
    pub by_source: Vec<(String, u64)>,
}

const USAGE_SCRIPT: &str = r#"
import json, sqlite3, sys, time
since = time.time() - int(sys.argv[1]) * 86400
db = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
rows = db.execute(
    "select started_at, coalesce(model, ''), coalesce(source, ''), coalesce(input_tokens, 0), "
    "coalesce(output_tokens, 0), coalesce(cache_read_tokens, 0), "
    "coalesce(actual_cost_usd, estimated_cost_usd, 0) from sessions where started_at >= ?",
    (since,),
).fetchall()
print(json.dumps(rows))
"#;

#[tauri::command]
pub async fn hermes_usage(days: u32) -> Result<HermesUsage> {
    crate::github::blocking(move || {
        let mut usage = HermesUsage::default();
        let mut by_day = std::collections::BTreeMap::<String, f64>::new();
        let mut by_model = std::collections::HashMap::<String, (u64, f64)>::new();
        let mut by_source = std::collections::HashMap::<String, u64>::new();
        let list = crate::docker::docker(&["ps", "--format", "{{.Names}}\t{{.Image}}"]).unwrap_or_default();
        for line in list.lines() {
            let Some((name, image)) = line.split_once('\t') else {
                continue;
            };
            if !image.starts_with(IMAGE) {
                continue;
            }
            let days = days.clamp(1, 3650).to_string();
            let Ok(out) = crate::docker::docker(&["exec", name, "python3", "-c", USAGE_SCRIPT, &days]) else {
                continue;
            };
            let Ok(rows) = serde_json::from_str::<Vec<(f64, String, String, u64, u64, u64, f64)>>(out.trim()) else {
                continue;
            };
            for (started, model, source, input, output, cache_read, cost) in rows {
                usage.sessions += 1;
                usage.input += input;
                usage.output += output;
                usage.cache_read += cache_read;
                usage.cost += cost;
                #[allow(clippy::cast_possible_truncation)]
                let date = chrono::DateTime::from_timestamp(started as i64, 0)
                    .map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
                    .unwrap_or_default();
                *by_day.entry(date).or_default() += cost;
                let m = by_model
                    .entry(if model.is_empty() { "unknown".into() } else { model })
                    .or_default();
                m.0 += 1;
                m.1 += cost;
                *by_source
                    .entry(if source.is_empty() { "unknown".into() } else { source })
                    .or_default() += 1;
            }
        }
        usage.days = by_day.into_iter().collect();
        usage.by_model = by_model.into_iter().map(|(k, (n, c))| (k, n, c)).collect();
        usage.by_model.sort_by(|a, b| b.2.total_cmp(&a.2).then(b.1.cmp(&a.1)));
        usage.by_source = by_source.into_iter().collect();
        usage.by_source.sort_by_key(|s| std::cmp::Reverse(s.1));
        Ok(usage)
    })
    .await
}

/// A model server running on this Mac that Hermes can use: Ollama, LM Studio, or a LiteLLM proxy.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    pub name: String,
    /// Hermes's provider for it.
    pub provider: String,
    /// The OpenAI-compatible endpoint, as a container reaches it.
    pub base_url: String,
    pub models: Vec<String>,
}

#[tauri::command]
pub async fn local_model_servers() -> Result<Vec<LocalServer>> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1200))
        .build()
        .map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    for (name, provider, port, path, key) in [
        ("Ollama", "custom", 11434, "/api/tags", "models"),
        ("LM Studio", "lmstudio", 1234, "/v1/models", "data"),
        ("LiteLLM", "custom", 4000, "/v1/models", "data"),
    ] {
        let Ok(response) = client.get(format!("http://127.0.0.1:{port}{path}")).send().await else {
            continue;
        };
        let Ok(body) = response.json::<Value>().await else {
            continue;
        };
        let models = body
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| {
                m.get("name")
                    .or_else(|| m.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect();
        found.push(LocalServer {
            name: name.into(),
            provider: provider.into(),
            base_url: format!("http://host.docker.internal:{port}/v1"),
            models,
        });
    }
    Ok(found)
}

/// The model Hermes uses: provider, model and endpoint, from `hermes config get model`.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesModel {
    pub provider: String,
    pub model: String,
    pub base_url: String,
}

#[tauri::command]
pub async fn hermes_model(install: String) -> Result<HermesModel> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    crate::github::blocking(move || {
        let text = crate::docker::docker(&["exec", &container, "hermes", "config", "get", "model"])?;
        let mut model = HermesModel::default();
        for line in text.lines() {
            let Some((key, value)) = line.split_once(':') else {
                continue;
            };
            let value = value.trim().trim_matches(['"', '\'']).to_owned();
            match key.trim() {
                "default" => model.model = value,
                "provider" => model.provider = value,
                "base_url" => model.base_url = value,
                _ => {}
            }
        }
        Ok(model)
    })
    .await
}

/// Points Hermes at another model: sets its provider, endpoint and model, then restarts it so the gateway uses them.
#[tauri::command]
pub async fn hermes_use_model(install: String, provider: String, base_url: String, model: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    if model.trim().is_empty() || provider.trim().is_empty() {
        return Err("Pick a provider and a model.".into());
    }
    if !base_url.trim().is_empty() && !base_url.starts_with("http") {
        return Err("The endpoint is an http(s) address, or empty for the provider's own.".into());
    }
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        for (key, value) in [
            ("model.provider", &provider),
            ("model.base_url", &base_url),
            ("model.default", &model),
        ] {
            docker(&["exec", &container, "hermes", "config", "set", key, value.trim()])?;
        }
        docker(&["restart", &container])?;
        Ok(())
    })
    .await
}

/// A provider Hermes has credentials for, from `hermes auth list`.
#[derive(Debug, Serialize, PartialEq)]
pub struct HermesProvider {
    pub id: String,
    /// `label (oauth)`, `label (api_key)`: never the secret itself.
    pub credentials: Vec<String>,
}

#[tauri::command]
pub async fn hermes_providers(install: String) -> Result<Vec<HermesProvider>> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    crate::github::blocking(move || Ok(providers(&as_hermes(&container, "hermes auth list 2>&1")?))).await
}

fn providers(list: &str) -> Vec<HermesProvider> {
    let mut out: Vec<HermesProvider> = Vec::new();
    for line in list.lines() {
        if !line.starts_with(' ') && line.contains(" credentials):") {
            let id = line.split(" (").next().unwrap_or_default().trim().to_owned();
            out.push(HermesProvider {
                id,
                credentials: Vec::new(),
            });
        } else if let Some(rest) = line.trim_start().strip_prefix('#')
            && let Some(provider) = out.last_mut()
        {
            let words: Vec<&str> = rest.split_whitespace().collect();
            if let [_, label, kind, ..] = words.as_slice() {
                provider.credentials.push(format!("{label} ({kind})"));
            }
        }
    }
    out
}

/// Gives Hermes an API key for a provider. The key goes through stdin, never on a command line, and stays in Hermes's
/// own credential store: AVA keeps no copy.
#[tauri::command]
pub async fn hermes_add_key(install: String, provider: String, key: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    let provider = provider.trim().to_owned();
    if provider.is_empty()
        || !provider
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Pick a provider.".into());
    }
    if key.trim().is_empty() {
        return Err("Paste the key.".into());
    }
    crate::github::blocking(move || {
        pipe(
            &[
                "exec",
                "-i",
                "-u",
                "hermes",
                "-e",
                "HOME=/opt/data",
                &container,
                "hermes",
                "auth",
                "add",
                &provider,
                "--type",
                "api-key",
                "--label",
                "ava",
            ],
            &format!("{}\n", key.trim()),
        )
    })
    .await
}

/// A scheduled job of Hermes, from `cron/jobs.json`.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CronJob {
    pub id: String,
    pub name: String,
    pub prompt: String,
    /// `0 3 * * *`, `every 2h`…
    pub schedule: String,
    pub enabled: bool,
    pub state: String,
    pub deliver: String,
    pub skills: Vec<String>,
    pub next_run: Option<String>,
    pub last_run: Option<String>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
}

#[tauri::command]
pub async fn hermes_cron(install: String) -> Result<Vec<CronJob>> {
    crate::github::blocking(move || {
        Ok(read(&install, "cron/jobs.json")
            .map(|t| cron_jobs(&t))
            .unwrap_or_default())
    })
    .await
}

fn cron_jobs(text: &str) -> Vec<CronJob> {
    let Ok(data) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let jobs = data.get("jobs").unwrap_or(&data);
    let field = |j: &Value, k: &str| j.get(k).and_then(Value::as_str).map(str::to_owned);
    jobs.as_array()
        .into_iter()
        .flatten()
        .map(|j| CronJob {
            id: field(j, "id").unwrap_or_default(),
            name: field(j, "name").unwrap_or_default(),
            prompt: field(j, "prompt").unwrap_or_default(),
            schedule: field(j, "schedule_display")
                .or_else(|| {
                    j.pointer("/schedule/display")
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                })
                .unwrap_or_default(),
            enabled: j.get("enabled").and_then(Value::as_bool).unwrap_or(true),
            state: field(j, "state").unwrap_or_default(),
            deliver: field(j, "deliver").unwrap_or_default(),
            skills: j
                .get("skills")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
            next_run: field(j, "next_run_at"),
            last_run: field(j, "last_run_at"),
            last_status: field(j, "last_status"),
            last_error: field(j, "last_error"),
        })
        .collect()
}

/// Pauses, resumes, runs now or removes one of Hermes's scheduled jobs.
#[tauri::command]
pub async fn hermes_cron_action(install: String, id: String, action: String) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    if !["pause", "resume", "run", "remove"].contains(&action.as_str()) {
        return Err(format!("Unknown action {action}."));
    }
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("No such job.".into());
    }
    crate::github::blocking(move || hermes_cli(&container, &["cron", &action, &id]).map(drop)).await
}

/// Schedules a new job: what Hermes does, when, and where the result goes.
#[tauri::command]
pub async fn hermes_cron_create(
    install: String,
    name: String,
    schedule: String,
    prompt: String,
    deliver: String,
) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    if schedule.trim().is_empty() || prompt.trim().is_empty() {
        return Err("Say when, and what Hermes does.".into());
    }
    crate::github::blocking(move || {
        let mut args = vec!["cron", "create", schedule.trim(), prompt.trim()];
        if !name.trim().is_empty() {
            args.extend(["--name", name.trim()]);
        }
        let deliver = if deliver.trim().is_empty() {
            "local"
        } else {
            deliver.trim()
        };
        args.extend(["--deliver", deliver]);
        hermes_cli(&container, &args).map(drop)
    })
    .await
}

/// Runs Hermes's CLI in its container, as its own user: arguments are passed as they are, through no shell.
fn hermes_cli(container: &str, args: &[&str]) -> Result<String> {
    let mut all = vec![
        "exec",
        "-u",
        "hermes",
        "-e",
        "HOME=/opt/data",
        "-w",
        DATA,
        container,
        "hermes",
    ];
    all.extend_from_slice(args);
    crate::docker::docker(&all)
}

/// Whether Hermes has AVA's task boards among its MCP servers (`mcp_servers.ava-boards` in its config.yaml).
#[tauri::command]
pub async fn hermes_boards(install: String) -> Result<bool> {
    crate::github::blocking(move || Ok(read(&install, "config.yaml").is_some_and(|config| boards_connected(&config))))
        .await
}

/// Whether a config.yaml has AVA's boards, with AVA's local token.
fn boards_connected(config: &str) -> bool {
    has_boards(config) && config.contains(crate::board::token())
}

fn has_boards(config: &str) -> bool {
    config.lines().any(|l| l.trim_start().starts_with("ava-boards:")) && config.contains("host.docker.internal")
}

/// Sets the boards' address and headers in a container's Hermes: its member name, and AVA's local token.
fn set_boards(container: &str) -> Result<()> {
    let docker = crate::docker::docker;
    let url = format!("http://host.docker.internal:{}/mcp", crate::board::PORT);
    docker(&[
        "exec",
        container,
        "hermes",
        "config",
        "set",
        "mcp_servers.ava-boards.url",
        &url,
    ])?;
    // Hermes says who it is: AVA lets it lead the teams (WF-8) and signs its changes with its name.
    docker(&[
        "exec",
        container,
        "hermes",
        "config",
        "set",
        &format!("mcp_servers.ava-boards.headers.{}", crate::board::MEMBER_HEADER),
        crate::bots::HERMES,
    ])?;
    // AVA refuses any request without its token.
    docker(&[
        "exec",
        container,
        "hermes",
        "config",
        "set",
        &format!("mcp_servers.ava-boards.headers.{}", crate::board::TOKEN_HEADER),
        crate::board::token(),
    ])?;
    Ok(())
}

/// Gives the running Hermes installs that have AVA's boards from before the local token (or with another) the current
/// one, and restarts them so their gateway reconnects: run at launch. Nothing without Docker or without such a Hermes.
pub fn migrate_boards_token() {
    if crate::board::token().is_empty() {
        return;
    }
    let Ok(rows) = crate::docker::docker(&["ps", "--format", "{{json .}}"]) else {
        return;
    };
    for row in rows.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
        if !text("Image").starts_with(IMAGE) {
            continue;
        }
        let container = text("Names");
        let Some(config) = read(&format!("docker:{container}"), "config.yaml") else {
            continue;
        };
        if has_boards(&config) && !boards_connected(&config) && set_boards(&container).is_ok() {
            let _ = crate::docker::docker(&["restart", &container]);
        }
    }
}

/// Gives Hermes AVA's task boards (or takes them away), then restarts it so its gateway connects: Hermes then sees
/// every project's board, as the orchestrator of all of them, and leads their teams through the workforce tools.
#[tauri::command]
pub async fn hermes_connect_boards(install: String, on: bool) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    crate::github::blocking(move || {
        let docker = crate::docker::docker;
        if on {
            set_boards(&container)?;
        } else {
            docker(&[
                "exec",
                &container,
                "hermes",
                "config",
                "unset",
                "mcp_servers.ava-boards",
            ])?;
        }
        docker(&["restart", &container])?;
        Ok(())
    })
    .await
}

/// A messaging platform Hermes answers on, through its gateway.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    /// `telegram` or `discord`.
    pub id: String,
    /// Whether its bot token is set. The token itself never leaves Hermes's `.env`.
    pub configured: bool,
    /// Who may talk to Hermes there: user ids, comma separated.
    pub allowed: String,
    /// What the gateway says of it: connected, retrying, failed…
    pub state: Option<String>,
    pub error: Option<String>,
}

/// Each connector's settings in Hermes's `.env`: its bot token, then who may talk to it.
const CONNECTORS: &[(&str, &str, &str)] = &[
    ("telegram", "TELEGRAM_BOT_TOKEN", "TELEGRAM_ALLOWED_USERS"),
    ("discord", "DISCORD_BOT_TOKEN", "DISCORD_ALLOWED_USERS"),
];

/// The value of `KEY=value` in a `.env`, quotes taken off.
fn env_value(env: &str, key: &str) -> Option<String> {
    env.lines().rev().find_map(|line| {
        let line = line.trim().strip_prefix("export ").unwrap_or(line.trim());
        let value = line.strip_prefix(key)?.strip_prefix('=')?;
        Some(value.trim().trim_matches(['"', '\'']).to_owned())
    })
}

/// Telegram and Discord: whether Hermes has a bot there, who may talk to it, and whether its gateway is connected.
#[tauri::command]
pub async fn hermes_connectors(install: String) -> Result<Vec<Connector>> {
    crate::github::blocking(move || {
        let env = read(&install, ".env").unwrap_or_default();
        let state: Value = read(&install, "gateway_state.json")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(Value::Null);
        Ok(CONNECTORS
            .iter()
            .map(|(id, token, allowed)| {
                let platform = state.pointer(&format!("/platforms/{id}"));
                let text = |key: &str| {
                    platform
                        .and_then(|p| p.get(key))
                        .and_then(Value::as_str)
                        .map(str::to_owned)
                };
                Connector {
                    id: (*id).to_owned(),
                    configured: env_value(&env, token).is_some_and(|t| !t.is_empty()),
                    allowed: env_value(&env, allowed).unwrap_or_default(),
                    state: text("state"),
                    error: text("error_message"),
                }
            })
            .collect())
    })
    .await
}

/// Edits Hermes's `.env`: every key of the JSON object read on stdin is set, or taken out when its value is empty.
const ENV_SCRIPT: &str = r#"
import json, os, re, sys
changes = json.load(sys.stdin)
path = "/opt/data/.env"
lines = open(path).read().splitlines() if os.path.exists(path) else []
for key, value in changes.items():
    lines = [l for l in lines if not re.match(r"\s*(export\s+)?" + re.escape(key) + r"=", l)]
    if value:
        lines.append(f"{key}={value}")
open(path, "w").write("\n".join(lines) + "\n")
"#;

/// Sets a connector up (a new bot token when one is given, and who may talk to Hermes), or removes it, then restarts
/// Hermes so its gateway connects. The token goes straight into Hermes's `.env`, through stdin: AVA keeps none.
#[tauri::command]
pub async fn hermes_set_connector(
    install: String,
    id: String,
    token: Option<String>,
    allowed: String,
    remove: bool,
) -> Result<()> {
    let container = install
        .strip_prefix("docker:")
        .ok_or("Only a Docker install is supported here.")?
        .to_owned();
    let (_, token_key, allowed_key) = CONNECTORS
        .iter()
        .find(|(name, ..)| *name == id)
        .ok_or("Unknown connector.")?;
    let token = token.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    if token.as_deref().is_some_and(|t| t.contains(char::is_whitespace)) {
        return Err("A bot token has no spaces.".into());
    }
    let allowed: String = allowed
        .split([',', ' ', '\n'])
        .filter(|a| !a.is_empty())
        .collect::<Vec<_>>()
        .join(",");
    let mut changes = serde_json::Map::new();
    if remove {
        changes.insert((*token_key).into(), "".into());
        changes.insert((*allowed_key).into(), "".into());
    } else {
        if let Some(token) = token {
            changes.insert((*token_key).into(), token.into());
        }
        changes.insert((*allowed_key).into(), allowed.into());
    }
    crate::github::blocking(move || {
        pipe(
            &["exec", "-i", "-u", "hermes", &container, "python3", "-c", ENV_SCRIPT],
            &Value::Object(changes).to_string(),
        )?;
        crate::docker::docker(&["restart", &container])?;
        Ok(())
    })
    .await
}

/// Runs docker with `input` on its stdin.
fn pipe(args: &[&str], input: &str) -> Result<()> {
    use std::io::Write;
    let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
    let mut child = std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    child
        .stdin
        .take()
        .ok_or("No stdin.")?
        .write_all(input.as_bytes())
        .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
    }
}

/// The host port published for a port of the container.
fn published(ports: &str, inside: &str) -> Option<String> {
    let suffix = format!("->{inside}/tcp");
    ports.split(", ").find(|p| p.ends_with(&suffix)).and_then(|p| {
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
/// A Hermes conversation, from its `state.db`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HermesSession {
    pub id: String,
    pub title: String,
    /// cli, discord, telegram, api…
    pub source: String,
    pub model: String,
    /// Seconds since the Unix epoch.
    pub last_activity: f64,
    pub messages: u64,
    pub cost: f64,
}

const SESSIONS_SCRIPT: &str = r#"
import json, sqlite3
db = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
rows = db.execute(
    "select id, coalesce(nullif(title, ''), nullif(display_name, ''), ''), coalesce(source, ''), coalesce(model, ''), "
    "coalesce(last_activity_at, started_at, 0), coalesce(message_count, 0), "
    "coalesce(actual_cost_usd, estimated_cost_usd, 0) from sessions "
    "where coalesce(hidden, 0) = 0 and coalesce(archived, 0) = 0 and parent_session_id is null "
    "order by coalesce(last_activity_at, started_at) desc limit 40"
).fetchall()
print(json.dumps([dict(id=r[0], title=r[1], source=r[2], model=r[3], lastActivity=r[4], messages=r[5], cost=r[6]) for r in rows]))
"#;

/// The latest conversations of a Hermes in Docker.
#[tauri::command]
pub async fn hermes_sessions(install: String) -> Result<Vec<HermesSession>> {
    crate::github::blocking(move || {
        let Some(container) = install.strip_prefix("docker:") else {
            return Ok(Vec::new());
        };
        let out = crate::docker::docker(&["exec", container, "python3", "-c", SESSIONS_SCRIPT])?;
        serde_json::from_str(out.trim()).map_err(|e| e.to_string())
    })
    .await
}

// ---- The chat --------------------------------------------------------------------------------------------------------

const MESSAGES_SCRIPT: &str = r#"
import json, sqlite3, sys
db = sqlite3.connect("file:/opt/data/state.db?mode=ro", uri=True)
rows = db.execute(
    "select role, coalesce(content, ''), coalesce(tool_calls, ''), coalesce(tool_call_id, ''), timestamp, "
    "coalesce(reasoning, '') from messages where session_id = ? and coalesce(active, 1) = 1 order by id",
    (sys.argv[1],),
).fetchall()
print(json.dumps([dict(role=r[0], content=r[1], toolCalls=r[2], toolCallId=r[3], at=r[4], reasoning=r[5]) for r in rows]))
"#;

/// A message of a Hermes conversation, as its `state.db` keeps it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredMessage {
    role: String,
    content: String,
    /// The calls of an assistant message, as JSON: `[{id, function: {name, arguments}}]`.
    tool_calls: String,
    tool_call_id: String,
    /// Seconds since the Unix epoch.
    at: f64,
    reasoning: String,
}

/// A tool's arguments, which Hermes keeps as a JSON string.
fn arguments(call: &Value) -> Value {
    match call.pointer("/function/arguments") {
        Some(Value::String(text)) => serde_json::from_str(text).unwrap_or(Value::Null),
        Some(value) => value.clone(),
        None => Value::Null,
    }
}

/// A conversation's messages as the chat's events, each with the time it happened (`at`, in milliseconds).
fn history_events(messages: Vec<StoredMessage>) -> Vec<Value> {
    use crate::chat::{ChatEvent, ToolStatus};
    let mut out = Vec::new();
    for message in messages {
        let mut events = Vec::new();
        match message.role.as_str() {
            "user" => events.push(ChatEvent::User {
                text: message.content,
                attachments: Vec::new(),
            }),
            "assistant" => {
                if !message.reasoning.trim().is_empty() {
                    events.push(ChatEvent::Thinking {
                        text: message.reasoning,
                    });
                }
                if !message.content.trim().is_empty() {
                    events.push(ChatEvent::Message { text: message.content });
                }
                let calls: Vec<Value> = serde_json::from_str(&message.tool_calls).unwrap_or_default();
                for call in calls {
                    let input = arguments(&call);
                    events.push(ChatEvent::Tool {
                        id: call.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
                        name: call
                            .pointer("/function/name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_owned(),
                        summary: crate::chat::tool_summary(&input),
                        status: ToolStatus::Running,
                        output: None,
                        input: crate::chat::tool_input(&input),
                    });
                }
            }
            "tool" => {
                // A failed call says so in its JSON output: `{"error": "…"}`.
                let failed = serde_json::from_str::<Value>(&message.content)
                    .ok()
                    .and_then(|v| v.get("error").cloned())
                    .is_some_and(|e| !e.is_null());
                events.push(ChatEvent::Tool {
                    id: message.tool_call_id,
                    name: String::new(),
                    summary: String::new(),
                    status: if failed { ToolStatus::Failed } else { ToolStatus::Done },
                    output: (!message.content.is_empty()).then(|| crate::chat::cap(&message.content)),
                    input: None,
                });
            }
            _ => {}
        }
        for event in events {
            if let Ok(mut line) = serde_json::to_value(&event) {
                line["at"] = serde_json::json!((message.at * 1000.0).round());
                out.push(line);
            }
        }
    }
    out
}

/// What a Hermes conversation has said so far, as chat events.
#[tauri::command]
pub async fn hermes_chat_history(install: String, session: String) -> Result<Vec<Value>> {
    crate::github::blocking(move || {
        let container = docker_container(&install)?;
        let out = crate::docker::docker(&["exec", &container, "python3", "-c", MESSAGES_SCRIPT, &session])?;
        let messages: Vec<StoredMessage> = serde_json::from_str(out.trim()).map_err(|e| e.to_string())?;
        Ok(history_events(messages))
    })
    .await
}

/// A line of `hermes chat --format stream-json`, as chat events. `result` ends the turn with the whole reply.
fn parse_stream(line: &str) -> Vec<crate::chat::ChatEvent> {
    use crate::chat::{ChatEvent, ToolStatus};
    let Ok(frame) = serde_json::from_str::<Value>(line) else {
        return Vec::new();
    };
    let text = |key: &str| frame.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
    let id = || {
        let id = text("tool_call_id");
        if id.is_empty() { text("name") } else { id }
    };
    match frame.get("type").and_then(Value::as_str).unwrap_or_default() {
        "system" => {
            let session = text("session_id");
            if session.is_empty() {
                return Vec::new();
            }
            vec![ChatEvent::Ready {
                conversation: session,
                model: Some(text("model")).filter(|m| !m.is_empty()),
            }]
        }
        "text" => vec![ChatEvent::Delta { text: text("text") }],
        "tool_use" => {
            let input = frame.get("input").cloned().unwrap_or(Value::Null);
            vec![ChatEvent::Tool {
                id: id(),
                name: text("name"),
                summary: crate::chat::tool_summary(&input),
                status: ToolStatus::Running,
                output: None,
                input: crate::chat::tool_input(&input),
            }]
        }
        "tool_result" => {
            let output = text("output");
            vec![ChatEvent::Tool {
                id: id(),
                name: String::new(),
                summary: String::new(),
                status: if frame.get("is_error").and_then(Value::as_bool) == Some(true) {
                    ToolStatus::Failed
                } else {
                    ToolStatus::Done
                },
                output: (!output.is_empty()).then(|| crate::chat::cap(&output)),
                input: None,
            }]
        }
        "result" => {
            let mut out = Vec::new();
            let reply = text("text");
            if !reply.trim().is_empty() {
                out.push(ChatEvent::Message { text: reply });
            }
            let session = text("session_id");
            if !session.is_empty() {
                out.push(ChatEvent::Ready {
                    conversation: session,
                    model: None,
                });
            }
            let error = Some(text("error")).filter(|e| !e.is_empty());
            out.push(ChatEvent::TurnEnd { error, cost: None });
            out
        }
        _ => Vec::new(),
    }
}

/// Where a running turn writes its process id in the container, to stop it.
fn pid_file(run: &str) -> String {
    format!("/tmp/ava-chat-{run}.pid")
}

/// Says something to Hermes: one turn of `hermes chat` in its container, resuming `session` (a new conversation when
/// there is none), with the files copied in. Its events arrive on `events`; the run's id stops it.
#[tauri::command]
pub async fn hermes_chat_send(
    install: String,
    session: Option<String>,
    text: String,
    attachments: Option<Vec<String>>,
    events: tauri::ipc::Channel<crate::chat::ChatEvent>,
) -> Result<String> {
    use crate::chat::ChatEvent;
    use std::io::{BufRead, Write};
    let container = docker_container(&install)?;
    let attachments = attachments.unwrap_or_default();
    let run = uuid::Uuid::new_v4().simple().to_string();
    let _ = events.send(ChatEvent::User {
        text: text.clone(),
        attachments: attachments.clone(),
    });
    let (said, image) = {
        let container = container.clone();
        let run = run.clone();
        let text = text.clone();
        crate::github::blocking(move || copy_in(&container, &run, &text, &attachments)).await?
    };
    let mut args: Vec<String> = [
        "exec",
        "-i",
        "-u",
        "hermes",
        "-e",
        "HOME=/opt/data",
        "-w",
        DATA,
        &container,
        "sh",
        "-c",
    ]
    .map(String::from)
    .to_vec();
    args.push(format!(
        "echo $$ > {}; exec hermes chat --query-file - --format stream-json \"$@\"",
        pid_file(&run)
    ));
    args.push("sh".into());
    if let Some(session) = session.filter(|s| !s.is_empty()) {
        args.extend(["--resume".into(), session]);
    }
    if let Some(image) = image {
        args.extend(["--image".into(), image]);
    }
    let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
    let mut child = std::process::Command::new(program)
        .args(&args)
        .env("PATH", crate::agents::program_path())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not reach Hermes: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(said.as_bytes()).map_err(|e| e.to_string())?;
    }
    let stdout = child.stdout.take().ok_or("No output from Hermes.")?;
    let stderr = child.stderr.take().ok_or("No error output from Hermes.")?;
    let tail = std::thread::spawn(move || {
        let lines: Vec<String> = std::io::BufReader::new(stderr)
            .lines()
            .map_while(std::result::Result::ok)
            .filter(|l| !l.trim().is_empty() && !l.starts_with("session_id:"))
            .collect();
        lines[lines.len().saturating_sub(5)..].join("\n")
    });
    std::thread::spawn(move || {
        let mut ended = false;
        for line in std::io::BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            for event in parse_stream(&line) {
                ended |= matches!(event, ChatEvent::TurnEnd { .. });
                let _ = events.send(event);
            }
        }
        let status = child.wait().ok();
        let error = tail.join().unwrap_or_default();
        if !ended {
            let stopped = status.is_some_and(|s| s.code() == Some(130));
            let _ = events.send(ChatEvent::TurnEnd {
                error: (!stopped).then(|| {
                    if error.is_empty() {
                        "Hermes stopped before it answered.".to_owned()
                    } else {
                        error
                    }
                }),
                cost: None,
            });
        }
    });
    Ok(run)
}

/// Copies the attachments into the container: the message names the files, and the first image goes as Hermes's
/// image.
fn copy_in(container: &str, run: &str, text: &str, attachments: &[String]) -> Result<(String, Option<String>)> {
    if attachments.is_empty() {
        return Ok((text.to_owned(), None));
    }
    let dir = format!("/tmp/ava-attachments/{run}");
    crate::docker::docker(&["exec", container, "mkdir", "-p", &dir])?;
    let mut inside = Vec::new();
    for path in attachments {
        let name = std::path::Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "file".into());
        let target = format!("{dir}/{name}");
        crate::docker::docker(&["cp", path, &format!("{container}:{target}")])?;
        inside.push(target);
    }
    crate::docker::docker(&["exec", container, "chmod", "-R", "a+rX", &dir])?;
    let image = inside.iter().find(|p| crate::chat::image_type(p).is_some()).cloned();
    let files: Vec<String> = inside.into_iter().filter(|p| Some(p) != image.as_ref()).collect();
    Ok((crate::chat::with_files(text, &files), image))
}

/// Stops a turn of `hermes_chat_send`, as Ctrl+C would.
#[tauri::command]
pub async fn hermes_chat_stop(install: String, run: String) -> Result<()> {
    if !run.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("That is not a turn of Hermes.".into());
    }
    crate::github::blocking(move || {
        let container = docker_container(&install)?;
        let script = format!("kill -INT $(cat {}) 2>/dev/null; true", pid_file(&run));
        crate::docker::docker(&["exec", &container, "sh", "-c", &script]).map(|_| ())
    })
    .await
}

/// Replaces Hermes's persona, SOUL.md.
#[tauri::command]
pub async fn hermes_write_soul(install: String, text: String) -> Result<()> {
    crate::github::blocking(move || write(&install, "SOUL.md", &text)).await
}

fn write(install: &str, path: &str, text: &str) -> Result<()> {
    if let Some(container) = install.strip_prefix("docker:") {
        pipe(
            &["exec", "-i", container, "sh", "-c", &format!("cat > {DATA}/{path}")],
            text,
        )
    } else {
        let root = PathBuf::from(install.strip_prefix("folder:").ok_or("Unknown Hermes install.")?);
        std::fs::write(root.join(path), text).map_err(|e| e.to_string())
    }
}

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
        let Some(root) = install.strip_prefix("folder:") else {
            return Vec::new();
        };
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
            PendingSkill {
                id: text("id"),
                action: text("action"),
                summary: text("summary"),
            }
        })
        .collect()
}

pub(crate) fn docker_container(install: &str) -> Result<String> {
    install
        .strip_prefix("docker:")
        .map(str::to_owned)
        .ok_or_else(|| "Only a Docker install is supported here.".into())
}

/// An address on this Mac as the container reaches it.
fn to_container(url: &str) -> String {
    url.replace("://127.0.0.1:", "://host.docker.internal:")
        .replace("://localhost:", "://host.docker.internal:")
}

/// An integration's server (`.mcp.json` form) as Hermes's config writes it: an address on this Mac as the container
/// reaches it, each `${KEY}` read from Hermes's `.env`.
pub(crate) fn hermes_entry(server: &Value) -> Value {
    let mut entry = serde_json::Map::new();
    if let Some(url) = server.get("url").and_then(Value::as_str) {
        entry.insert("url".into(), Value::String(to_container(url)));
    }
    for field in ["headers", "command", "args", "env"] {
        if let Some(value) = server.get(field) {
            entry.insert(field.into(), value.clone());
        }
    }
    let text = Value::Object(entry).to_string().replace("${", "${env:");
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// Runs a Python script in a Docker install of Hermes, as its user, with `input` on stdin; its stdout.
pub(crate) fn run_python(container: &str, script: &str, input: &str) -> Result<String> {
    use std::io::Write;
    let program = crate::agents::find_program("docker").ok_or("Docker is not installed.")?;
    let mut child = std::process::Command::new(program)
        .args([
            "exec",
            "-i",
            "-u",
            "hermes",
            container,
            "/opt/hermes/.venv/bin/python",
            "-c",
            script,
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    child
        .stdin
        .take()
        .ok_or("No stdin.")?
        .write_all(input.as_bytes())
        .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "needs Docker and the ava-hermes-probe container"]
    fn links_a_vault() {
        let vault = std::env::temp_dir().join(format!("ava hermes vault {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&vault).unwrap();
        link_vault("ava-hermes-probe", Some(&vault)).unwrap();
        let inspect: Value =
            serde_json::from_str(&crate::docker::docker(&["inspect", "ava-hermes-probe"]).unwrap()).unwrap();
        let mounts = inspect.pointer("/0/Mounts").unwrap().to_string();
        assert!(mounts.contains("/vault") && mounts.contains(vault.file_name().unwrap().to_str().unwrap()));
        assert!(vault.join("agents/hermes").is_dir() && vault.join("shared/MEMORY.md").is_file());
        let link = crate::docker::docker(&["exec", "ava-hermes-probe", "readlink", "/opt/data/memories"]).unwrap();
        assert_eq!(link.trim(), "/vault/agents/hermes");
        link_vault("ava-hermes-probe", None).unwrap();
        let inspect = crate::docker::docker(&["inspect", "ava-hermes-probe"]).unwrap();
        assert!(!inspect.contains("\"/vault\""));
        std::fs::remove_dir_all(&vault).unwrap();
    }

    #[test]
    fn reads_env_values() {
        let env = "A=1\nexport TELEGRAM_BOT_TOKEN=\"123:abc\"\nTELEGRAM_ALLOWED_USERS=1,2\n";
        assert_eq!(env_value(env, "TELEGRAM_BOT_TOKEN").as_deref(), Some("123:abc"));
        assert_eq!(env_value(env, "TELEGRAM_ALLOWED_USERS").as_deref(), Some("1,2"));
        assert_eq!(env_value(env, "DISCORD_BOT_TOKEN"), None);
    }

    #[test]
    fn reads_hermes_files() {
        assert_eq!(published("127.0.0.1:9129->9120/tcp", "9120").as_deref(), Some("9129"));
        assert_eq!(published("127.0.0.1:9129->9119/tcp", "9120").as_deref(), None);
        assert_eq!(published("", "9120").as_deref(), None);
        assert_eq!(entries(Some("a fact\n§\nanother".into())), ["a fact", "another"]);
        assert_eq!(
            model("agent:\n  x: 1\nmodel:\n  default: gpt-5\n  provider: codex\n").as_deref(),
            Some("gpt-5")
        );
        assert_eq!(model("model: claude-opus\n").as_deref(), Some("claude-opus"));
        assert!(is_version("v0.23.6") && !is_version("latest") && !is_version("v1.0"));
        assert_eq!(tag("nousresearch/hermes-agent:v1.0.0").as_deref(), Some("v1.0.0"));
    }

    #[test]
    fn reads_a_conversation_as_chat_events() {
        let stored = |role: &str, content: &str, calls: &str, call: &str| StoredMessage {
            role: role.into(),
            content: content.into(),
            tool_calls: calls.into(),
            tool_call_id: call.into(),
            at: 1_765_000_000.5,
            reasoning: String::new(),
        };
        let events = history_events(vec![
            stored("user", "What moved yesterday?", "", ""),
            stored(
                "assistant",
                "",
                r#"[{"id": "c1", "function": {"name": "read_file", "arguments": "{\"path\": \"/vault/journal.md\"}"}}]"#,
                "",
            ),
            stored("tool", r#"{"error": "Write denied"}"#, "", "c1"),
            stored("assistant", "Two releases.", "", ""),
        ]);
        let kinds: Vec<&str> = events.iter().filter_map(|e| e["type"].as_str()).collect();
        assert_eq!(kinds, ["user", "tool", "tool", "message"]);
        assert_eq!(events[1]["summary"], "/vault/journal.md");
        assert_eq!(events[2]["status"], "failed");
        assert_eq!(events[0]["at"], 1_765_000_000_500.0);
    }

    #[test]
    fn reads_the_chat_stream() {
        use crate::chat::ChatEvent;
        assert!(matches!(
            &parse_stream(r#"{"type": "system", "subtype": "init", "model": "m", "session_id": ""}"#)[..],
            []
        ));
        assert!(matches!(
            &parse_stream(r#"{"type": "text", "text": "Hel"}"#)[..],
            [ChatEvent::Delta { text }] if text == "Hel"
        ));
        assert!(matches!(
            &parse_stream(r#"{"type": "tool_use", "name": "terminal", "tool_call_id": "t1", "input": {"command": "ls"}}"#)[..],
            [ChatEvent::Tool { id, summary, .. }] if id == "t1" && summary == "ls"
        ));
        let end = parse_stream(r#"{"type": "result", "session_id": "s9", "text": "Done.", "exit_code": 0}"#);
        assert!(matches!(
            &end[..],
            [ChatEvent::Message { .. }, ChatEvent::Ready { conversation, .. }, ChatEvent::TurnEnd { error: None, .. }]
                if conversation == "s9"
        ));
    }

    #[test]
    fn reads_cron_jobs() {
        let text = r#"{"jobs":[{"id":"e858be942cd6","name":"Memory consolidation","prompt":"Consolidate.",
            "skills":["vault-memory"],"schedule":{"kind":"cron","expr":"0 3 * * *","display":"0 3 * * *"},
            "enabled":true,"state":"scheduled","deliver":"local","next_run_at":"2026-12-10T03:00:00+00:00",
            "last_run_at":null}]}"#;
        let jobs = cron_jobs(text);
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].schedule, "0 3 * * *");
        assert_eq!(jobs[0].skills, ["vault-memory"]);
        assert_eq!(jobs[0].last_run, None);
        assert!(cron_jobs("not json").is_empty());
    }

    #[test]
    fn reads_providers() {
        let list = "anthropic (1 credentials):\n  #1  anthropic-oauth-1    oauth   id=5a0d09 priority=0 hermes_pkce ←\n\n\
                    openai-codex (1 credentials):\n  #1  device_code   oauth   id=9fabd2 priority=0 device_code ←\n        \
                    cooling down for anthropic/claude-opus-4.6 (364d 23h left)\n";
        assert_eq!(
            providers(list),
            [
                HermesProvider {
                    id: "anthropic".into(),
                    credentials: vec!["anthropic-oauth-1 (oauth)".into()]
                },
                HermesProvider {
                    id: "openai-codex".into(),
                    credentials: vec!["device_code (oauth)".into()]
                },
            ]
        );
    }

    #[test]
    fn moves_the_dashboard_to_the_webapp() {
        let mut config = serde_json::json!({
            "HostConfig": { "PortBindings": { "9119/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "9129" }] } },
            "Config": { "Env": ["HERMES_DASHBOARD=1", "A=1"] }
        });
        assert!(to_webapp(&mut config));
        let env = config.pointer("/Config/Env").unwrap().to_string();
        assert!(!env.contains("HERMES_DASHBOARD=1") && env.contains("A=1"));
        assert!(env.contains("HERMES_DASHBOARD_BASIC_AUTH_USERNAME=ava"));
        assert!(env.contains("HERMES_DASHBOARD_BASIC_AUTH_PASSWORD="));
        let ports = config.pointer("/HostConfig/PortBindings").unwrap();
        assert_eq!(ports["9120/tcp"][0]["HostPort"], "9129");
        assert!(ports.get("9119/tcp").is_none());
        assert!(!to_webapp(&mut config), "nothing left to move");
        assert!(is_stock_soul(
            "You are Hermes Agent, built by Nous Research. Be direct."
        ));
        assert!(is_stock_soul("  "));
        assert!(!is_stock_soul("# Ava\n\nI'm Ava, Théo's friend."));
        assert!(!is_stock_soul(SOUL));
    }

    /// Against a throwaway container with the old dashboard: `docker run -d --name ava-hermes-probe -e
    /// HERMES_DASHBOARD=1 -p 127.0.0.1:9139:9119 nousresearch/hermes-agent:v1.0.0 gateway run`, then
    /// `cargo test -- --ignored sets_up_a_container`.
    #[test]
    #[ignore = "needs Docker and the ava-hermes-probe container"]
    fn sets_up_a_container() {
        tauri::async_runtime::block_on(hermes_set_up("docker:ava-hermes-probe".into())).unwrap();
        let install = "docker:ava-hermes-probe";
        assert!(read(install, "SOUL.md").unwrap().starts_with("# Hermes"));
        assert!(read(install, "BOOTSTRAP.md").unwrap().starts_with("# First meeting"));
        let config = read(install, "config.yaml").unwrap();
        assert!(config.contains("songwriting-and-ai-music"));
        let sign_in = tauri::async_runtime::block_on(hermes_sign_in(install.into()))
            .unwrap()
            .unwrap();
        assert_eq!(sign_in.username, "ava");
        std::thread::sleep(std::time::Duration::from_secs(20));
        let status = crate::docker::docker(&[
            "exec",
            "-u",
            "hermes",
            "-e",
            "HOME=/opt/data",
            "ava-hermes-probe",
            "hermes",
            "webapp",
            "--status",
        ])
        .unwrap();
        assert!(status.contains("9120"), "{status}");
    }

    #[test]
    fn recreates_a_container_on_another_image() {
        let config = serde_json::json!({
            "Name": "/ava-hermes",
            "HostConfig": {
                "RestartPolicy": { "Name": "unless-stopped" },
                "NetworkMode": "ava-agent_default",
                "PortBindings": { "9119/tcp": [{ "HostIp": "127.0.0.1", "HostPort": "9129" }] },
                "Memory": 4_294_967_296_u64,
                "NanoCpus": 2_000_000_000_u64
            },
            "Mounts": [{ "Type": "volume", "Name": "ava-agent_ava-hermes-data", "Destination": "/opt/data", "RW": true }],
            "Config": { "Env": ["HERMES_DASHBOARD=1"], "Labels": { "a": "b" }, "Cmd": ["gateway", "run"] }
        });
        let args = run_args(&config, "nousresearch/hermes-agent:v1.0.0").join(" ");
        assert_eq!(
            args,
            "run -d --name ava-hermes --restart unless-stopped --network ava-agent_default \
             -p 127.0.0.1:9129:9119/tcp -v ava-agent_ava-hermes-data:/opt/data -e HERMES_DASHBOARD=1 --label a=b \
             --memory 4294967296b --cpus 2 nousresearch/hermes-agent:v1.0.0 gateway run"
        );
    }
}
