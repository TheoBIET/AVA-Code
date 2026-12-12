//! The agents' shared memory: one Obsidian vault the coding agents read and write on this Mac (and Hermes, where it is
//! still installed, at `/vault` in its container). Its layout follows `vault/` at the crate's root: a small curated
//! `shared/` memory, a folder per project (`projects/<slug>/`: an index, notes and a daily log), journals, an inbox of
//! proposals that the nightly consolidation sorts (automations.rs: the user's agent run headless as `curator`), and the
//! rules every agent follows (AGENTS.md, the `vault-memory` skill). AVA lays it out, makes a project's folder when the project is added, and reads and writes the notes.

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::logging::LogErr;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// The setting holding the vault's folder.
pub const VAULT_SETTING: &str = "memory.vault";

/// The vault's own files, written where missing: never over a file a person or an agent has since changed.
const LAYOUT: &[(&str, &str)] = &[
    ("AGENTS.md", include_str!("../vault/AGENTS.md")),
    ("CLAUDE.md", "@AGENTS.md\n"),
    ("Home.md", include_str!("../vault/Home.md")),
    ("_meta/ARCHITECTURE.md", include_str!("../vault/_meta/ARCHITECTURE.md")),
    ("_meta/DREAMS.md", include_str!("../vault/_meta/DREAMS.md")),
    (
        "_meta/templates/fact.md",
        include_str!("../vault/_meta/templates/fact.md"),
    ),
    (
        "_meta/templates/decision.md",
        include_str!("../vault/_meta/templates/decision.md"),
    ),
    (
        "_meta/templates/proposal.md",
        include_str!("../vault/_meta/templates/proposal.md"),
    ),
    (
        "_meta/templates/team-journal.md",
        include_str!("../vault/_meta/templates/team-journal.md"),
    ),
    ("_meta/templates/project-MEMORY.md", PROJECT_INDEX),
    (
        "_meta/bases/decisions.base",
        include_str!("../vault/_meta/bases/decisions.base"),
    ),
    (
        "_meta/bases/inbox.base",
        include_str!("../vault/_meta/bases/inbox.base"),
    ),
    (
        "_meta/bases/journal.base",
        include_str!("../vault/_meta/bases/journal.base"),
    ),
    (
        "_meta/bases/shared-memory.base",
        include_str!("../vault/_meta/bases/shared-memory.base"),
    ),
    ("shared/MEMORY.md", include_str!("../vault/shared/MEMORY.md")),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        include_str!("../vault/shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md"),
    ),
    (
        "shared/conventions/writing-in-the-vault.md",
        include_str!("../vault/shared/conventions/writing-in-the-vault.md"),
    ),
    (
        "shared/conventions/language-and-tone.md",
        include_str!("../vault/shared/conventions/language-and-tone.md"),
    ),
    (
        "shared/references/ava-environment.md",
        include_str!("../vault/shared/references/ava-environment.md"),
    ),
    (
        "skills/vault-memory/SKILL.md",
        include_str!("../vault/skills/vault-memory/SKILL.md"),
    ),
    (
        "skills/team-lead/SKILL.md",
        include_str!("../vault/skills/team-lead/SKILL.md"),
    ),
];

/// Passages AVA rewrote in its files since it first laid vaults out: the file, what it said, what it says now. Only the
/// passage is replaced, where it still reads as AVA wrote it: what people and agents changed around it stays.
const REWRITTEN: &[(&str, &str, &str)] = &[
    (
        "skills/vault-memory/SKILL.md",
        "3. Before promoting, re-read the cited source (`source:`): if it is gone or says something else, do not promote.\n",
        SOURCE_RULE,
    ),
    (
        "_meta/templates/proposal.md",
        "**Evidence**: where it was observed (journal, kanban task, file).\n",
        EVIDENCE,
    ), // The nightly consolidation runs as `curator`, with the user's own agent, rather than in Hermes (2026-12-12).
    (
        "AGENTS.md",
        "- Log what you do in `journal/YYYY-MM-DD.md`: one line `- HH:MM [your role] …`, append only. Your role is `hermes`,\n  `claude-code` or `codex`.\n",
        "- Log what you do in `journal/YYYY-MM-DD.md`: one line `- HH:MM [your role] …`, append only. Your role is\n  `claude-code`, `codex`, `curator` (the nightly consolidation AVA runs) or `hermes`.\n",
    ),
    (
        "AGENTS.md",
        "Only `hermes`\n  writes into `shared/` and into the project `MEMORY.md` files.\n",
        "Only the\n  nightly consolidation (`curator`, run by AVA with your agent; `hermes` on older installs) writes into `shared/` and\n  into the project `MEMORY.md` files.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "The full schema is in `_meta/ARCHITECTURE.md`. Your role id is `hermes` (the orchestrator), `claude-code` or `codex`.\n",
        "The full schema is in `_meta/ARCHITECTURE.md`. Your role id is `claude-code`, `codex`, `curator` (the nightly\nconsolidation AVA runs headless) or `hermes` (the orchestrator, on older installs).\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "- Writing into `shared/` or into a project `MEMORY.md` unless you are `hermes`. Propose through `inbox/`.\n",
        "- Writing into `shared/` or into a project `MEMORY.md` unless you are `curator` (or `hermes`). Propose through `inbox/`.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "## 6. `hermes` only: maintaining the indexes and consolidating\n\n`hermes` is the sole writer of `shared/` and of the project `MEMORY.md` files. Two moments:\n",
        "## 6. `curator` only: maintaining the indexes and consolidating\n\n`curator`, the nightly consolidation AVA runs with the user's own agent, is the sole writer of `shared/` and of the\nproject `MEMORY.md` files (`hermes` too, on installs that still have it). Two moments:\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "**Nightly consolidation** (cron \"Memory consolidation\", `--workdir /vault`):\n",
        "**Nightly consolidation** (AVA's automation \"Consolidate the memory\", run headless in the vault; Hermes's cron\n\"Memory consolidation\" on older installs):\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "   to a missing file must be fixed; two files on the same subject must be merged.\n",
        "   to a missing file must be fixed; two files on the same subject must be merged; every note of\n   `projects/<slug>/notes/` that still holds has its line in that project's index.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "   `- HH:MM [hermes] consolidation: …` to the team journal.\n",
        "   `- HH:MM [curator] consolidation: …` to the team journal.\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| `hermes` and the nightly consolidation |",
        "| the nightly consolidation (`curator`), and `hermes` |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| `hermes` for the index; everyone for `notes/` and `log/` |",
        "| `curator` for the index; everyone for `notes/` and `log/` |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "3. **`shared/` and the project `MEMORY.md` files have a single writer: `hermes`** (directly or through the nightly\n   consolidation).",
        "3. **`shared/` and the project `MEMORY.md` files have a single writer: the nightly consolidation** (`curator`, run\n   by AVA with the user's agent; `hermes` on older installs).",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "      ▼  nightly consolidation (Hermes cron \"Memory consolidation\", 03:00)\n",
        "      ▼  nightly consolidation (AVA's automation \"Consolidate the memory\", 03:00)\n",
    ),
    (
        "_meta/DREAMS.md",
        "(Hermes cron \"Memory consolidation\")",
        "(AVA's automation \"Consolidate the memory\")",
    ),
    (
        "shared/MEMORY.md",
        "Only `hermes` edits this file (directly or through the nightly\nconsolidation).",
        "Only the nightly consolidation (`curator`, or `hermes`)\nedits this file.",
    ),
    (
        "shared/references/ava-environment.md",
        "- When AVA links the vault, it sets `skills.external_dirs: [/vault/skills]` and a Hermes cron job \"Memory\n  consolidation\" at 03:00 (`--workdir /vault`, skills `vault-memory` and `obsidian`).\n",
        "- When AVA links the vault to Hermes, it sets `skills.external_dirs: [/vault/skills]`.\n- AVA consolidates the memory every night at 03:00 with the user's own agent (Claude Code or Codex), run headless in\n  the vault as `curator` (Home, Automations: \"Consolidate the memory\").\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "- `hermes` is the sole writer of `shared/` and of the project indexes; a nightly consolidation processes `inbox/`.\n",
        "- The nightly consolidation (`curator`; `hermes` before AVA ran it) is the sole writer of `shared/` and of the project\n  indexes, and processes `inbox/`.\n",
    ),
    (
        "Home.md",
        "| hermes | Hermes Agent, the orchestrator, sole writer of `shared/` and the project indexes | `agents/hermes/` |\n",
        "| curator | The nightly consolidation AVA runs with your agent, sole writer of `shared/` and the project indexes | none |\n| hermes | Hermes Agent, the orchestrator, on installs that still have it | `agents/hermes/` |\n",
    ),
];

/// How the consolidation checks a source: Hermes, in its container, cannot open what stays on the Mac, and the rule to
/// re-read every source left each proposal pending for ever.
const SOURCE_RULE: &str = "\
3. Before promoting, check the cited source (`source:`) where you can reach it. In the vault: re-read it. On GitHub (a
   commit, a file of a repository): look with `gh`. About a tool you have too (the `ava-boards` MCP server): see what it
   does today. If the source is gone or says something else, do not promote. Anywhere else (a coding agent's session or
   own memory, a file on the person's Mac) you cannot open it, and need not: the proposal is the testimony of the agent
   that was there. Judge it on its evidence, promote it when it meets the criteria and contradicts nothing you can
   read, and end the fact's `source` with `(not re-read)`. A source you cannot reach is never a reason to leave a
   proposal pending. Decide a proposal of several facts one fact at a time: keep what holds, drop what is out of date,
   and say which in the line explaining why.
";

const EVIDENCE: &str = "\
**Evidence**: where it was observed (journal, kanban task, file). Quote what proves it: Hermes decides on this text, and
cannot open your sessions, your own memory or the files on the Mac.
";

/// Folders agents write into, made up front so Obsidian shows them.
const FOLDERS: &[&str] = &["journal", "inbox/_processed", "research", "projects", "agents/hermes"];

/// Where the earlier layout's `Projects/` waits while its folders move into `projects/`.
const OLD_PROJECTS: &str = "Projects (old layout)";

const PROJECT_INDEX: &str = include_str!("../vault/_meta/templates/project-MEMORY.md");
/// Who writes a project's index, as older layouts said it and as it is now.
const OLD_INDEX_WRITER: &str = "Writer: `hermes`; other agents nominate";
const INDEX_WRITER: &str = "Writer: the nightly consolidation (`curator`); other agents nominate";

/// The rules AVA wrote before this layout: replaced by the new ones when the file still says exactly this.
const OLD_RULES: &str = "# How agents use this vault

This is a shared memory for people and agents. Each project has a folder in `Projects/`.
";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// From the folder listed, e.g. `notes/database.md`.
    pub path: String,
    pub title: String,
    /// Seconds since the epoch.
    pub modified: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMemory {
    /// The project's folder, absolute.
    pub folder: String,
    /// The folder from the vault's root, `projects/<slug>`.
    pub relative: String,
    pub notes: Vec<Note>,
}

/// Asks for the vault's folder (an Obsidian vault, or an empty folder to make one); `None` when cancelled.
#[tauri::command]
pub async fn pick_vault() -> Result<Option<String>> {
    let start = crate::agents::home().join("Documents");
    crate::github::blocking(move || Ok(crate::folders::choose_folder(&start))).await
}

/// A project's folder name in the vault: lowercase words joined by hyphens.
pub(crate) fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() || c == '.' || c == '_' || c == '@' {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches(['-', '.']).to_owned();
    if slug.is_empty() { "project".to_owned() } else { slug }
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

fn write_new(path: &Path, text: &str) -> Result<()> {
    if path.exists() {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, text).map_err(|e| format!("could not write {}: {e}", path.display()))
}

/// Lays the vault out where something is missing, and moves the folders of the earlier layout (`Projects/<Name>/`)
/// into the new one.
pub(crate) fn lay_out(vault: &Path) -> Result<()> {
    if !vault.is_absolute() {
        return Err("Pick the vault's folder.".into());
    }
    // The Mac's disk ignores case: `Projects/` is `projects/`, so the old folder moves aside before the new one exists.
    let has_old = fs::read_dir(vault)
        .map_err(|e| e.to_string())?
        .flatten()
        .any(|e| e.file_name() == "Projects");
    if has_old {
        fs::rename(vault.join("Projects"), vault.join(OLD_PROJECTS)).map_err(|e| e.to_string())?;
    }
    let rules = vault.join("AGENTS.md");
    if fs::read_to_string(&rules).is_ok_and(|text| text.starts_with(OLD_RULES)) {
        fs::remove_file(&rules).map_err(|e| e.to_string())?;
    }
    for (path, text) in LAYOUT {
        write_new(&vault.join(path), text)?;
    }
    for (path, old, new) in REWRITTEN {
        let file = vault.join(path);
        if let Ok(text) = fs::read_to_string(&file)
            && text.contains(old)
        {
            write_text(&file, path, &text.replacen(old, new, 1))?;
        }
    }
    for folder in FOLDERS {
        fs::create_dir_all(vault.join(folder)).map_err(|e| e.to_string())?;
    }
    migrate(vault)
}

/// A project's folder, its index, notes and log: made when missing, and listed on the vault's Home.
pub(crate) fn ensure_project(vault: &Path, name: &str) -> Result<PathBuf> {
    let slug = slug(name);
    let folder = vault.join("projects").join(&slug);
    let date = today();
    write_new(
        &folder.join("MEMORY.md"),
        &PROJECT_INDEX
            .replace("{{title}}", name)
            .replace("{{slug}}", &slug)
            .replace("{{date}}", &date),
    )?;
    for sub in ["notes", "log"] {
        fs::create_dir_all(folder.join(sub)).map_err(|e| e.to_string())?;
    }
    // An index laid out when Hermes consolidated names the consolidation's writer now.
    let index = folder.join("MEMORY.md");
    if let Ok(text) = fs::read_to_string(&index)
        && text.contains(OLD_INDEX_WRITER)
    {
        fs::write(&index, text.replacen(OLD_INDEX_WRITER, INDEX_WRITER, 1)).map_err(|e| e.to_string())?;
    }
    let home = vault.join("Home.md");
    if let Ok(text) = fs::read_to_string(&home)
        && !text.contains(&format!("[[projects/{slug}/MEMORY"))
    {
        let mut text = text.trim_end().to_owned();
        text.push_str(&format!("\n- [[projects/{slug}/MEMORY|{name}]]\n"));
        fs::write(&home, text).map_err(|e| e.to_string())?;
    }
    Ok(folder)
}

/// Moves `Projects/<Name>/` (index.md, log.md, decisions/) into `projects/<slug>/`: an index that says more than the
/// template becomes `notes/overview.md`, a log with entries `log/earlier.md`, everything else goes to `notes/`. The
/// old root `index.md`, a list of those folders, goes once they are moved.
fn migrate(vault: &Path) -> Result<()> {
    let old = vault.join(OLD_PROJECTS);
    let Ok(entries) = fs::read_dir(&old) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let from = entry.path();
        if !from.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let to = ensure_project(vault, &name)?;
        let index = from.join("index.md");
        if let Ok(text) = fs::read_to_string(&index) {
            if text.trim() != old_index(&name).trim() {
                move_into(&index, &to.join("notes/overview.md"))?;
                note_in_index(
                    &to.join("MEMORY.md"),
                    &format!(
                        "- [[projects/{}/notes/overview]] — the project's overview, from before this layout",
                        slug(&name)
                    ),
                )?;
            }
            let _ = fs::remove_file(&index);
        }
        let log = from.join("log.md");
        if let Ok(text) = fs::read_to_string(&log) {
            if text.lines().filter(|l| !l.trim().is_empty()).count() > 1 {
                move_into(&log, &to.join("log/earlier.md"))?;
            }
            let _ = fs::remove_file(&log);
        }
        for rest in fs::read_dir(&from).map_err(|e| e.to_string())?.flatten() {
            let file_name = rest.file_name();
            move_into(&rest.path(), &to.join("notes").join(&file_name))?;
        }
        let _ = fs::remove_dir(&from);
    }
    if fs::remove_dir(&old).is_ok() {
        let index = vault.join("index.md");
        if fs::read_to_string(&index).is_ok_and(|text| text.starts_with("# Index\n\nOne line per project.")) {
            let _ = fs::remove_file(&index);
        }
    }
    Ok(())
}

/// The index AVA wrote in a project's folder before this layout.
fn old_index(name: &str) -> String {
    format!(
        "---\ntype: project\nproject: {name}\n---\n\n# {name}\n\nWhat the project is, the current focus and the key \
         facts. Decisions are in `decisions/`, what happened in [[log]].\n"
    )
}

/// Moves a file or folder, unless something is already there (then it stays where it was).
fn move_into(from: &Path, to: &Path) -> Result<()> {
    if to.exists() {
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(from, to).map_err(|e| format!("could not move {}: {e}", from.display()))
}

/// Adds a line under "Goal and status" in a project's index.
fn note_in_index(index: &Path, line: &str) -> Result<()> {
    let text = fs::read_to_string(index).map_err(|e| e.to_string())?;
    if text.contains(line) {
        return Ok(());
    }
    let text = match text.split_once("## Goal and status\n") {
        Some((before, after)) => format!("{before}## Goal and status\n\n{line}\n{after}"),
        None => format!("{}\n{line}\n", text.trim_end()),
    };
    fs::write(index, text).map_err(|e| e.to_string())
}

/// The vault set in settings, when it is a folder.
pub(crate) fn vault(settings: &PathBuf) -> Option<PathBuf> {
    let vault = crate::user_settings::value(settings, VAULT_SETTING)?;
    let vault = PathBuf::from(vault.as_str()?);
    vault.is_dir().then_some(vault)
}

/// A team member's memory folders (WF-2), made when missing: the bot's global one (`agents/<bot>/`, global bots only),
/// the project's, and the member's own (`projects/<project>/agents/<bot>/`). `None` without a vault.
pub(crate) fn member_memory(
    settings: &PathBuf,
    project: &str,
    bot_slug: &str,
    global: bool,
) -> Option<crate::bots::MemberMemory> {
    let vault = vault(settings)?;
    lay_out(&vault).ok()?;
    let project_folder = ensure_project(&vault, project).ok()?;
    let member = project_folder.join("agents").join(bot_slug);
    ensure_agent(
        &member,
        &format!("{bot_slug} in {project}"),
        &format!("agent:{bot_slug}@{}", slug(project)),
    )
    .ok()?;
    let bot = if global {
        let folder = vault.join("agents").join(bot_slug);
        ensure_agent(&folder, bot_slug, &format!("agent:{bot_slug}")).ok()?;
        Some(folder)
    } else {
        None
    };
    Some(crate::bots::MemberMemory {
        vault,
        bot,
        project: project_folder,
        member,
    })
}

/// An agent's memory folder: an index, notes and a journal.
fn ensure_agent(folder: &Path, title: &str, scope: &str) -> Result<()> {
    write_new(
        &folder.join("MEMORY.md"),
        &format!(
            "---\ntitle: Memory of {title}\ntype: reference\nscope: {scope}\ncreated: {date}\nupdated: {date}\n\
             status: active\ntags: [memory, index]\n---\n\n# Memory of {title}\n\nOne line per note: \
             `- [[notes/<file>]] — summary`. 200 lines at most.\n",
            date = today()
        ),
    )?;
    for sub in ["notes", "journal"] {
        fs::create_dir_all(folder.join(sub)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A project was added: its folder in the vault, when there is one.
pub(crate) fn project_added(settings: &PathBuf, name: &str) {
    if let Some(vault) = vault(settings) {
        lay_out(&vault)
            .and_then(|()| ensure_project(&vault, name))
            .log_err(format!("could not make {name}'s folder in the vault"));
    }
}

/// What Claude Code is told about the project's memory, with the vault it may read and write: `None` without a vault
/// or before the project's folder exists in it. `claude_json` is the account's `.claude.json`, where the vault is
/// marked as trusted so Claude Code does not ask about the folder at every launch.
pub(crate) fn agent_args(
    store: &Store,
    settings: &PathBuf,
    project_id: &str,
    claude_json: &Path,
) -> Option<Vec<String>> {
    let vault = vault(settings)?;
    let (folder, name) = project_folder(store, &vault, project_id).ok()?;
    if !folder.is_dir() {
        return None;
    }
    trust_folder(claude_json, &vault);
    let root = vault.display().to_string();
    let slug = slug(&name);
    let prompt = format!(
        "The project {name} has its memory in the agents' shared Obsidian vault, {root}. Follow \
         {root}/AGENTS.md, your role being claude-code: before large work read shared/MEMORY.md and the project's \
         index, projects/{slug}/MEMORY.md; write project notes in projects/{slug}/notes/ and one line per notable \
         action in projects/{slug}/log/YYYY-MM-DD.md; propose facts true for every project in inbox/. Everything you \
         write there is in English."
    );
    Some(vec!["--add-dir".into(), root, "--append-system-prompt".into(), prompt])
}

/// Trusts the vault in Claude Code's `.claude.json`, so the memory folders a team member gets ask nothing.
pub(crate) fn trust(claude_json: &Path, vault: &Path) {
    trust_folder(claude_json, vault);
}

/// Marks a folder as trusted in Claude Code's `.claude.json`, as answering yes to its trust prompt there would: trust
/// covers the folders inside it, such as the project's folder in the vault. Leaves the file alone when it is missing,
/// unreadable or already says so; Claude Code writes the file too, so it is written only when something changes.
fn trust_folder(claude_json: &Path, folder: &Path) {
    let Ok(text) = fs::read_to_string(claude_json) else {
        return;
    };
    let Some(json) = trusted(&text, &folder.display().to_string()) else {
        return;
    };
    let temporary = claude_json.with_extension("json.ava");
    if fs::write(&temporary, json).is_ok() && fs::rename(&temporary, claude_json).is_err() {
        let _ = fs::remove_file(&temporary);
    }
}

/// `.claude.json` with the folder trusted, `None` when it already is or the text is not a JSON object.
fn trusted(text: &str, folder: &str) -> Option<String> {
    let mut json: serde_json::Value = serde_json::from_str(text).ok()?;
    let projects = json
        .as_object_mut()?
        .entry("projects")
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    let project = projects
        .entry(folder)
        .or_insert_with(|| serde_json::json!({}))
        .as_object_mut()?;
    if project.get("hasTrustDialogAccepted") == Some(&serde_json::Value::Bool(true)) {
        return None;
    }
    project.insert("hasTrustDialogAccepted".into(), true.into());
    serde_json::to_string_pretty(&json).ok()
}

fn project_folder(store: &Store, vault: &Path, project_id: &str) -> Result<(PathBuf, String)> {
    let name = store
        .read(|d| d.projects.iter().find(|p| p.id == project_id).map(|p| p.name.clone()))
        .ok_or("This project is gone.")?;
    Ok((vault.join("projects").join(slug(&name)), name))
}

/// Lays out the vault and the project's folder when missing, then lists the project's notes, newest first.
#[tauri::command]
pub async fn project_memory(store: State<'_, Store>, project_id: String, vault: String) -> Result<ProjectMemory> {
    let vault = PathBuf::from(&vault);
    let (_, name) = project_folder(&store, &vault, &project_id)?;
    crate::github::blocking(move || {
        lay_out(&vault)?;
        let folder = ensure_project(&vault, &name)?;
        let mut notes = Vec::new();
        collect(&folder, &folder, &mut notes);
        notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
        Ok(ProjectMemory {
            folder: folder.to_string_lossy().into_owned(),
            relative: format!("projects/{}", slug(&name)),
            notes,
        })
    })
    .await
}

/// The whole vault, laid out when something is missing, every project of AVA with its folder: its notes, newest first.
#[tauri::command]
pub async fn vault_notes(store: State<'_, Store>, vault: String) -> Result<Vec<Note>> {
    let names = store.read(|d| d.projects.iter().map(|p| p.name.clone()).collect::<Vec<_>>());
    crate::github::blocking(move || {
        let vault = PathBuf::from(&vault);
        lay_out(&vault)?;
        for name in &names {
            ensure_project(&vault, name)?;
        }
        let mut notes = Vec::new();
        collect(&vault, &vault, &mut notes);
        notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
        Ok(notes)
    })
    .await
}

fn collect(root: &Path, dir: &Path, notes: &mut Vec<Note>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect(root, &path, notes);
        } else if name.ends_with(".md") {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().into_owned();
            notes.push(Note {
                title: name.trim_end_matches(".md").to_owned(),
                path: relative,
                modified,
            });
        }
    }
}

/// A note of a folder, checked to stay inside it.
fn note_path(folder: &Path, path: &str) -> Result<PathBuf> {
    let relative = Path::new(path);
    if relative.components().any(|c| !matches!(c, Component::Normal(_))) || !path.ends_with(".md") {
        return Err("This note is outside the memory.".into());
    }
    Ok(folder.join(relative))
}

/// Hermes's core memory, which only its `memory` tool may write (`§`-separated entries; a hand edit breaks it).
fn owned_by_hermes(path: &str) -> bool {
    let mut parts = path.split('/');
    parts.next() == Some("agents")
        && parts.next().is_some()
        && matches!(parts.next(), Some("MEMORY.md" | "USER.md"))
        && parts.next().is_none()
}

fn write_text(file: &Path, path: &str, text: &str) -> Result<()> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(file, text).map_err(|e| format!("could not save {path}: {e}"))
}

#[tauri::command]
pub async fn read_note(store: State<'_, Store>, project_id: String, vault: String, path: String) -> Result<String> {
    let (folder, _) = project_folder(&store, Path::new(&vault), &project_id)?;
    let file = note_path(&folder, &path)?;
    fs::read_to_string(&file).map_err(|e| format!("could not read {path}: {e}"))
}

#[tauri::command]
pub async fn write_note(
    store: State<'_, Store>,
    project_id: String,
    vault: String,
    path: String,
    text: String,
) -> Result<()> {
    let (folder, _) = project_folder(&store, Path::new(&vault), &project_id)?;
    write_text(&note_path(&folder, &path)?, &path, &text)
}

#[tauri::command]
pub async fn read_vault_note(vault: String, path: String) -> Result<String> {
    let file = note_path(Path::new(&vault), &path)?;
    fs::read_to_string(&file).map_err(|e| format!("could not read {path}: {e}"))
}

#[tauri::command]
pub async fn write_vault_note(vault: String, path: String, text: String) -> Result<()> {
    if owned_by_hermes(&path) {
        return Err("Only Hermes's memory tool writes this file.".into());
    }
    write_text(&note_path(Path::new(&vault), &path)?, &path, &text)
}

/// The vault as a git repository: its GitHub remote, and what is not synced yet.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSync {
    /// Whether the vault is a git repository yet.
    pub git: bool,
    pub remote: Option<String>,
    pub changes: usize,
    pub ahead: usize,
    pub behind: usize,
}

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        let said = String::from_utf8_lossy(&out.stderr);
        Err(said
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("git failed")
            .trim()
            .to_owned())
    }
}

fn sync_status(vault: &Path) -> VaultSync {
    if !vault.join(".git").exists() {
        return VaultSync {
            git: false,
            remote: None,
            changes: 0,
            ahead: 0,
            behind: 0,
        };
    }
    let changes = git(vault, &["status", "--porcelain"])
        .map(|s| s.lines().count())
        .unwrap_or(0);
    let remote = git(vault, &["remote", "get-url", "origin"])
        .ok()
        .filter(|r| !r.is_empty());
    let counts = git(vault, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]).unwrap_or_default();
    let mut counts = counts.split_whitespace().map(|n| n.parse().unwrap_or(0));
    let behind = counts.next().unwrap_or(0);
    let ahead = counts.next().unwrap_or(0);
    VaultSync {
        git: true,
        remote,
        changes,
        ahead,
        behind,
    }
}

/// Saves every change as a commit.
fn commit_all(vault: &Path) -> Result<()> {
    git(vault, &["add", "-A"])?;
    if !git(vault, &["status", "--porcelain"])?.is_empty() {
        git(vault, &["commit", "-q", "-m", "📝 update the notes"])?;
    }
    Ok(())
}

#[tauri::command]
pub fn vault_sync_status(vault: String) -> VaultSync {
    sync_status(Path::new(&vault))
}

/// Commits the notes, takes the other Macs' changes, and pushes.
#[tauri::command]
pub async fn vault_sync(vault: String) -> Result<VaultSync> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = Path::new(&vault);
        commit_all(vault)?;
        git(vault, &["pull", "-q", "--rebase", "--autostash"])?;
        git(vault, &["push", "-q"])?;
        Ok(sync_status(vault))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Makes the vault a private GitHub repository of the signed-in account, through the GitHub CLI.
#[tauri::command]
pub async fn vault_publish(vault: String, name: String) -> Result<VaultSync> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = Path::new(&vault);
        let name = name.trim();
        if name.is_empty() || name.contains(char::is_whitespace) {
            return Err("A repository name has no spaces.".into());
        }
        if !vault.join(".git").exists() {
            git(vault, &["init", "-q", "-b", "main"])?;
        }
        let ignore = vault.join(".gitignore");
        if !ignore.exists() {
            // Obsidian's window layout changes all the time: not worth a commit.
            fs::write(&ignore, ".obsidian/workspace*.json\n.trash/\n.DS_Store\n").map_err(|e| e.to_string())?;
        }
        commit_all(vault)?;
        let gh = crate::github::gh_path().ok_or("The GitHub CLI (gh) is not installed.")?;
        let out = std::process::Command::new(gh)
            .args(["repo", "create", name, "--private", "--source"])
            .arg(vault)
            .args(["--remote", "origin", "--push"])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            let said = String::from_utf8_lossy(&out.stderr);
            return Err(said
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("gh failed")
                .trim()
                .to_owned());
        }
        Ok(sync_status(vault))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_notes_inside_the_memory() {
        let folder = Path::new("/vault/projects/shop");
        assert!(note_path(folder, "notes/db.md").is_ok());
        assert!(note_path(folder, "../other/MEMORY.md").is_err());
        assert!(note_path(folder, "/etc/passwd.md").is_err());
        assert!(note_path(folder, "script.sh").is_err());
        assert!(owned_by_hermes("agents/hermes/MEMORY.md"));
        assert!(owned_by_hermes("agents/hermes/USER.md"));
        assert!(!owned_by_hermes("agents/hermes/notes/MEMORY.md"));
        assert!(!owned_by_hermes("projects/shop/MEMORY.md"));
    }

    #[test]
    fn names_project_folders() {
        assert_eq!(slug("AVA Code"), "ava-code");
        assert_eq!(slug("Les Ongles de Caro"), "les-ongles-de-caro");
        assert_eq!(slug("theobiet.dev"), "theobiet.dev");
        assert_eq!(slug("@theobiet/ui-kit"), "@theobiet-ui-kit");
        assert_eq!(slug("Shop: web/app"), "shop-web-app");
        assert_eq!(slug("  "), "project");
    }

    #[test]
    fn lays_the_vault_out_and_moves_the_old_folders() {
        let vault = std::env::temp_dir().join(format!("ava-vault-{}", uuid::Uuid::new_v4()));
        let old = vault.join("Projects/AVA Code");
        fs::create_dir_all(old.join("decisions")).unwrap();
        fs::write(vault.join("AGENTS.md"), format!("{OLD_RULES}\n1. Read …\n")).unwrap();
        fs::write(
            vault.join("index.md"),
            "# Index\n\nOne line per project.\n\n- [[Projects/AVA Code/index|AVA Code]]\n",
        )
        .unwrap();
        fs::write(old.join("index.md"), old_index("AVA Code")).unwrap();
        fs::write(old.join("log.md"), "# AVA Code: log\n\n- 2026-12-01: shipped\n").unwrap();
        fs::write(old.join("decisions/2026-12-01-db.md"), "# DB\n").unwrap();

        lay_out(&vault).unwrap();

        let project = vault.join("projects/ava-code");
        assert!(project.join("MEMORY.md").is_file());
        assert!(project.join("notes/decisions/2026-12-01-db.md").is_file());
        assert!(project.join("log/earlier.md").is_file());
        assert!(!project.join("notes/overview.md").exists());
        assert!(!vault.join(OLD_PROJECTS).exists());
        assert!(
            fs::read_dir(&vault)
                .unwrap()
                .flatten()
                .any(|e| e.file_name() == "projects")
        );
        assert!(!vault.join("index.md").exists());
        assert!(
            fs::read_to_string(vault.join("AGENTS.md"))
                .unwrap()
                .contains("shared memory")
        );
        assert!(vault.join("skills/vault-memory/SKILL.md").is_file());
        let home = fs::read_to_string(vault.join("Home.md")).unwrap();
        assert!(home.contains("[[projects/ava-code/MEMORY|AVA Code]]"));
        let index = fs::read_to_string(project.join("MEMORY.md")).unwrap();
        assert!(index.contains("scope: project:ava-code") && !index.contains("{{"));

        ensure_project(&vault, "AVA Code").unwrap();
        let again = fs::read_to_string(vault.join("Home.md")).unwrap();
        assert_eq!(again.matches("projects/ava-code/MEMORY").count(), 1);
        fs::remove_dir_all(&vault).unwrap();
    }

    #[test]
    fn rewrites_its_own_passages_and_keeps_the_rest() {
        for (path, old, new) in REWRITTEN {
            let (_, shipped) = LAYOUT.iter().find(|(p, _)| p == path).unwrap();
            assert!(
                shipped.contains(new) && !shipped.contains(old),
                "{path} is not up to date"
            );
        }
        let vault = std::env::temp_dir().join(format!("ava-vault-{}", uuid::Uuid::new_v4()));
        let skill = vault.join("skills/vault-memory/SKILL.md");
        fs::create_dir_all(skill.parent().unwrap()).unwrap();
        let (_, old, new) = REWRITTEN[0];
        fs::write(&skill, format!("Mine.\n{old}4. Apply.\n\n## Pitfall, by Hermes\n")).unwrap();

        lay_out(&vault).unwrap();
        let expected = format!("Mine.\n{new}4. Apply.\n\n## Pitfall, by Hermes\n");
        assert_eq!(fs::read_to_string(&skill).unwrap(), expected);

        // A passage someone rewrote is theirs.
        fs::write(&skill, "3. Before promoting, ask me.\n").unwrap();
        lay_out(&vault).unwrap();
        assert_eq!(fs::read_to_string(&skill).unwrap(), "3. Before promoting, ask me.\n");
        fs::remove_dir_all(&vault).unwrap();
    }

    #[test]
    fn trusts_the_vault_once() {
        let json = trusted(
            r#"{"theme":"dark","projects":{"/code":{"hasTrustDialogAccepted":true}}}"#,
            "/vault",
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["projects"]["/vault"]["hasTrustDialogAccepted"], true);
        assert_eq!(value["projects"]["/code"]["hasTrustDialogAccepted"], true);
        assert_eq!(value["theme"], "dark");
        assert!(trusted(&json, "/vault").is_none());
        assert!(trusted("[]", "/vault").is_none());
        assert!(trusted(r#"{"projects":{"/vault":{"allowedTools":[]}}}"#, "/vault").is_some());
    }
}
