//! The agents' shared memory: one Obsidian vault the agents read and write on this Mac (the coding agents AVA starts,
//! and the lead, the user's own agent in Home's chat). Its layout follows `vault/` at the crate's root: a small curated
//! `shared/` memory, a folder per project (`projects/<slug>/`: an index, notes and a daily log), journals, an inbox of
//! proposals that the nightly consolidation sorts (automations.rs: the user's agent run headless as `curator`), and the
//! rules every agent follows (AGENTS.md, the `vault-memory` skill). AVA lays it out, makes a project's folder when the
//! project is added, and reads and writes the notes.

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
    ),
    // The nightly consolidation runs as `curator`, with the user's own agent, rather than in Hermes (2026-12-12).
    (
        "AGENTS.md",
        "- Log what you do in `journal/YYYY-MM-DD.md`: one line `- HH:MM [your role] …`, append only. Your role is `hermes`,\n  `claude-code` or `codex`.\n",
        "- Log what you do in `journal/YYYY-MM-DD.md`: one line `- HH:MM [your role] …`, append only. Your role is\n  `claude-code` or `codex` (the lead too, as the agent it runs on), or `curator` (the nightly consolidation AVA runs).\n",
    ),
    (
        "AGENTS.md",
        "Only `hermes`\n  writes into `shared/` and into the project `MEMORY.md` files.\n",
        "Only the\n  nightly consolidation (`curator`, run by AVA with your agent) writes into `shared/` and into the project `MEMORY.md`\n  files.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "The full schema is in `_meta/ARCHITECTURE.md`. Your role id is `hermes` (the orchestrator), `claude-code` or `codex`.\n",
        "The full schema is in `_meta/ARCHITECTURE.md`. Your role id is `claude-code` or `codex` (the lead in AVA's Home\nchat too, as the agent it runs on), or `curator` (the nightly consolidation AVA runs headless).\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "- Writing into `shared/` or into a project `MEMORY.md` unless you are `hermes`. Propose through `inbox/`.\n",
        "- Writing into `shared/` or into a project `MEMORY.md` unless you are `curator`. Propose through `inbox/`.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "## 6. `hermes` only: maintaining the indexes and consolidating\n\n`hermes` is the sole writer of `shared/` and of the project `MEMORY.md` files. Two moments:\n",
        "## 6. `curator` only: maintaining the indexes and consolidating\n\n`curator`, the nightly consolidation AVA runs with the user's own agent, is the sole writer of `shared/` and of the\nproject `MEMORY.md` files. Two moments:\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "**Nightly consolidation** (cron \"Memory consolidation\", `--workdir /vault`):\n",
        "**Nightly consolidation** (AVA's automation \"Consolidate the memory\", run headless in the vault):\n",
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
        "| the nightly consolidation (`curator`) |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| `hermes` for the index; everyone for `notes/` and `log/` |",
        "| `curator` for the index; everyone for `notes/` and `log/` |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "3. **`shared/` and the project `MEMORY.md` files have a single writer: `hermes`** (directly or through the nightly\n   consolidation).",
        "3. **`shared/` and the project `MEMORY.md` files have a single writer: the nightly consolidation** (`curator`, run\n   by AVA with the user's agent).",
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
        "Only the nightly consolidation (`curator`) edits this\nfile.",
    ),
    (
        "shared/references/ava-environment.md",
        "- When AVA links the vault, it sets `skills.external_dirs: [/vault/skills]` and a Hermes cron job \"Memory\n  consolidation\" at 03:00 (`--workdir /vault`, skills `vault-memory` and `obsidian`).\n",
        "- AVA consolidates the memory every night at 03:00 with the user's own agent (Claude Code or Codex), run headless in\n  the vault as `curator` (Home, Automations: \"Consolidate the memory\").\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "- `hermes` is the sole writer of `shared/` and of the project indexes; a nightly consolidation processes `inbox/`.\n",
        "- The nightly consolidation (`curator`, the user's own agent run headless by AVA) is the sole writer of `shared/` and\n  of the project indexes, and processes `inbox/`.\n",
    ),
    (
        "Home.md",
        "| hermes | Hermes Agent, the orchestrator, sole writer of `shared/` and the project indexes | `agents/hermes/` |\n",
        "| curator | The nightly consolidation AVA runs with your agent, sole writer of `shared/` and the project indexes | none |\n",
    ),
    // Hermes is removed (2026-12-12): the curator and the lead, the user's own agent in Home's chat, take its place.
    (
        "AGENTS.md",
        "This vault is the shared memory of the agents working on the projects AVA Code manages: Hermes, the orchestrator, and\nthe coding agents (Claude Code, Codex) AVA starts in each project. The full schema is in `_meta/ARCHITECTURE.md`, the\nread and write protocol in the `vault-memory` skill (`skills/vault-memory/SKILL.md`). **Everything written in this\nvault is in English.**\n",
        "This vault is the shared memory of the agents working on the projects AVA Code manages: the coding agents (Claude\nCode, Codex) AVA starts in each project, the lead (the user's own agent in AVA's Home chat, across every project) and\nthe nightly consolidation. The full schema is in `_meta/ARCHITECTURE.md`, the read and write protocol in the\n`vault-memory` skill (`skills/vault-memory/SKILL.md`). **Everything written in this vault is in English.**\n",
    ),
    (
        "AGENTS.md",
        "Paths below start at the vault's root. Hermes sees it at `/vault`; on the Mac, AVA tells the coding agents where it is.\n",
        "Paths below start at the vault's root. Every agent runs on the Mac, where AVA tells it the vault's path.\n",
    ),
    (
        "AGENTS.md",
        "Your role is\n  `claude-code`, `codex`, `curator` (the nightly consolidation AVA runs) or `hermes`.\n",
        "Your role is\n  `claude-code` or `codex` (the lead too, as the agent it runs on), or `curator` (the nightly consolidation AVA runs).\n",
    ),
    (
        "AGENTS.md",
        "Only the\n  nightly consolidation (`curator`, run by AVA with your agent; `hermes` on older installs) writes into `shared/` and\n  into the project `MEMORY.md` files.\n",
        "Only the\n  nightly consolidation (`curator`, run by AVA with your agent) writes into `shared/` and into the project `MEMORY.md`\n  files.\n",
    ),
    (
        "AGENTS.md",
        "- Never write into `agents/<another-agent>/`.\n- Never edit `agents/hermes/MEMORY.md` or `USER.md`: they are owned by Hermes's `memory` tool.\n",
        "- Never write into `agents/<another-agent>/`.\n",
    ),
    (
        "AGENTS.md",
        "- Never write into `agents/<another-agent>/`.\n- Never edit `agents/*/MEMORY.md` or `USER.md`: they are owned by Hermes's `memory` tool.\n",
        "- Never write into `agents/<another-agent>/`.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "the Obsidian vault AVA Code links to Hermes\"\n",
        "the Obsidian vault AVA Code links to every project\"\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "platforms: [linux, macos]\nmetadata:\n  hermes:\n    tags: [memory, obsidian, vault, team]\n    related_skills: [obsidian]\n---\n",
        "platforms: [macos]\n---\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "The Obsidian vault is the shared memory of the agents working on the projects AVA Code manages. Hermes sees it at\n`/vault` (`OBSIDIAN_VAULT_PATH`); the coding agents get its path on the Mac from AVA. Below, paths start at the vault's\nroot. This skill says **what to read, when, and where to write**. For file handling (read, search, anchored append)\nHermes uses the `obsidian` skill: tools `read_file`, `search_files`, `write_file`, `patch`, with absolute paths.\n",
        "The Obsidian vault is the shared memory of the agents working on the projects AVA Code manages. Every agent runs on\nthe Mac and gets the vault's path from AVA. Below, paths start at the vault's root. This skill says **what to read,\nwhen, and where to write**. Handle the files with your own tools, with absolute paths.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "Your role id is `claude-code`, `codex`, `curator` (the nightly\nconsolidation AVA runs headless) or `hermes` (the orchestrator, on older installs).\n",
        "Your role id is `claude-code` or `codex` (the lead in AVA's Home\nchat too, as the agent it runs on), or `curator` (the nightly consolidation AVA runs headless).\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "| A reusable procedure (how to do X) | a skill in `skills/<name>/SKILL.md` (Hermes, through `skill_manage`) |\n| Who the person is, stable preferences | Hermes: the `memory` tool, target `user`. Others: a proposal in `inbox/` |\n",
        "| A reusable procedure (how to do X) | a skill in `skills/<name>/SKILL.md`, reviewed by the person |\n| Who the person is, stable preferences | a proposal in `inbox/` |\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "unless you are `curator` (or `hermes`). Propose",
        "unless you are `curator`. Propose",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "- Writing into `agents/<other>/`.\n- Hand-editing `agents/hermes/MEMORY.md` or `USER.md` (`§` format of Hermes's `memory` tool; a manual edit breaks the\n  file).\n",
        "- Writing into `agents/<other>/`.\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "project `MEMORY.md` files (`hermes` too, on installs that still have it). Two moments:\n",
        "project `MEMORY.md` files. Two moments:\n",
    ),
    (
        "skills/vault-memory/SKILL.md",
        "run headless in the vault; Hermes's cron\n\"Memory consolidation\" on older installs):\n",
        "run headless in the vault):\n",
    ),
    (
        "skills/team-lead/SKILL.md",
        "Use when the user asks Hermes to run a project, to hand out its tasks or to say where the agents stand, or when a member writes to Hermes.",
        "Use when the user asks you, the lead, to run a project, to hand out its tasks or to say where the agents stand, or when a member writes to the lead.",
    ),
    (
        "skills/team-lead/SKILL.md",
        "board and messages. You lead: you decide who does what and keep the work moving. The code is the members' to write and\nthe user's to merge; AVA knows you as `hermes`.\n",
        "board and messages. You are the lead: the user's own agent (Claude Code, Codex, OpenCode…) in AVA's Home chat,\nacross every project's board. You decide who does what and keep the work moving. The code is the members' to write and the user's\nto merge; AVA knows you as `lead`, and members report to you unless told otherwise.\n",
    ),
    (
        "skills/team-lead/SKILL.md",
        "one that is not running waits for the user to start it\nfrom the Team tab, as AVA does not start agents on its own yet.\n",
        "one that is not running starts when you give it the task\n(update_task or create_task), or with start_member.\n",
    ),
    (
        "_meta/templates/proposal.md",
        "Quote what proves it: Hermes decides on this text, and\ncannot open your sessions, your own memory or the files on the Mac.\n",
        "Quote what proves it: the consolidation decides on this\ntext, and cannot open your sessions, your own memory or your project's files.\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "This vault is the shared memory of the agents working on the projects AVA Code manages. Hermes Agent, the\norchestrator, owns it: AVA mounts it in Hermes's container at `/vault` (`OBSIDIAN_VAULT_PATH=/vault`). The coding\nagents AVA starts in a project (Claude Code, Codex) read and write it on the Mac, where AVA tells them its path.\n",
        "This vault is the shared memory of the agents working on the projects AVA Code manages. They all run on the Mac,\nwhere AVA tells them its path: the coding agents AVA starts in a project (Claude Code, Codex), the lead (the user's own\nagent in AVA's Home chat, across every project) and the nightly consolidation (`curator`, the same agent run headless).\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| --- | --- | --- | --- |\n| **Core memory of Hermes** (native) | `agents/hermes/MEMORY.md`, `agents/hermes/USER.md` | Hermes's `memory` tool only | In Hermes's system prompt every turn (2,200 + 1,375 chars max) |\n",
        "| --- | --- | --- | --- |\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| the nightly consolidation (`curator`), and `hermes` |",
        "| the nightly consolidation (`curator`) |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "| `hermes`, reviewed by the person | Skill list always in Hermes's prompt, body on demand (`skills.external_dirs`) |",
        "| Any agent, reviewed by the person | On demand, when AGENTS.md or a task points to one |",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "├── agents/<role>/             hermes, claude-code, codex, and the global bots of AVA's teams\n│   ├── MEMORY.md, USER.md     Hermes core memory (§ format, NEVER hand-edit), in agents/hermes/ only\n",
        "├── agents/<role>/             claude-code, codex, and the global bots of AVA's teams\n│   ├── MEMORY.md              a global bot's index\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "├── agents/<role>/             hermes, claude-code, codex\n│   ├── MEMORY.md, USER.md     Hermes core memory (§ format, NEVER hand-edit), in agents/hermes/ only\n",
        "├── agents/<role>/             claude-code, codex, and the global bots of AVA's teams\n│   ├── MEMORY.md              a global bot's index\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "├── skills/<name>/SKILL.md     procedural memory, read by Hermes\n",
        "├── skills/<name>/SKILL.md     procedural memory, read on demand\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "- Hermes's native memory is **per profile** and **tiny** (2,200 chars, frozen at session start). It keeps what must be\n  present every turn (who the person is, stable conventions); AVA links it to `agents/hermes/` so it shows in\n  Obsidian, but it cannot be shared: Hermes forbids two processes writing the same memory.\n- No Hermes memory provider reads a Markdown folder. The vault is therefore shared **through the filesystem**, as\n  Hermes documents it (pattern \"long-running journal on an Obsidian vault\").\n- Every file-based memory (Claude Code, OpenClaw, Letta MemFS, Hermes skills) converged",
        "- Each coding agent's own memory (Claude Code's, Codex's) is private to one tool and cannot be shared. The agents AVA\n  launches write here instead, so what one learns, the others and the person read.\n- The vault is shared **through the filesystem**: plain Markdown files every agent opens with its own tools, and that\n  Obsidian shows without a plugin.\n- Every file-based memory (Claude Code, OpenClaw, Letta MemFS) converged",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "   by AVA with the user's agent; `hermes` on older installs).",
        "   by AVA with the user's agent).",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "4. **Never hand-edit `agents/hermes/MEMORY.md` or `USER.md`**: `§`-delimited format owned by Hermes's `memory` tool.\n   A manual edit triggers a `.bak` backup and a drift error.\n5. **Do not memorize",
        "4. **Do not memorize",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "6. **Index ≤ 200 lines**",
        "5. **Index ≤ 200 lines**",
    ),
    ("_meta/ARCHITECTURE.md", "7. Internal links as", "6. Internal links as"),
    (
        "_meta/ARCHITECTURE.md",
        "agent: hermes                      # author: hermes, claude-code, codex\n",
        "agent: claude-code                 # author: claude-code, codex, curator\n",
    ),
    (
        "_meta/ARCHITECTURE.md",
        "- Raw sessions (Hermes's `state.db`, the coding agents' transcripts).\n",
        "- Raw sessions (the agents' transcripts).\n",
    ),
    (
        "_meta/DREAMS.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "Home.md",
        "| curator | The nightly consolidation AVA runs with your agent, sole writer of `shared/` and the project indexes | none |\n| hermes | Hermes Agent, the orchestrator, on installs that still have it | `agents/hermes/` |\n",
        "| curator | The nightly consolidation AVA runs with your agent, sole writer of `shared/` and the project indexes | none |\n",
    ),
    (
        "Home.md",
        "| claude-code | Claude Code, started by AVA in a project | `agents/claude-code/` |\n| codex | Codex, started by AVA in a project | `agents/codex/` |\n",
        "| claude-code | Claude Code, started by AVA in a project, or the lead in AVA's Home chat | `agents/claude-code/` |\n| codex | Codex, started by AVA in a project, or the lead in AVA's Home chat | `agents/codex/` |\n",
    ),
    (
        "shared/MEMORY.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "shared/MEMORY.md",
        "Only the nightly consolidation (`curator`, or `hermes`)\nedits this file.",
        "Only the nightly consolidation (`curator`) edits this\nfile.",
    ),
    (
        "shared/MEMORY.md",
        " — shared knowledge in the vault; Hermes's native memory stays private\n",
        " — shared knowledge in the vault, not in each agent's own memory\n",
    ),
    (
        "shared/MEMORY.md",
        " — where the vault, Hermes and the coding agents live, and what AVA sets up\n",
        " — where the vault and the agents live, and what AVA sets up\n",
    ),
    (
        "shared/references/ava-environment.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "shared/references/ava-environment.md",
        "| In Hermes's container | On the Mac | Content |\n| --- | --- | --- |\n| `/vault` | the vault's folder, picked in AVA (Home, Memory) | this vault (`OBSIDIAN_VAULT_PATH=/vault`) |\n| `/opt/data` | Docker volume `ava-hermes-data` | Hermes's config, keys, sessions, local skills |\n| `/opt/data/memories` | `agents/hermes/` | link to Hermes's core memory |\n\n- Hermes runs in the Docker container `ava-hermes`, set up from AVA (Home, Hermes). Its dashboard is on this Mac only.\n",
        "- Every agent runs on the Mac. The vault is the folder picked in AVA (Home, Memory); AVA tells each agent its path.\n",
    ),
    (
        "shared/references/ava-environment.md",
        "- When AVA links the vault to Hermes, it sets `skills.external_dirs: [/vault/skills]`.\n- AVA consolidates",
        "- AVA consolidates",
    ),
    (
        "shared/references/ava-environment.md",
        "- The coding agents (Claude Code, Codex) run on the Mac, in a project's folder or one of its sessions (git worktrees).\n  AVA tells Claude Code the vault's path and the project's folder in it (`projects/<slug>/`).\n",
        "- The coding agents (Claude Code, Codex) run in a project's folder or one of its sessions (git worktrees).\n  AVA tells Claude Code the vault's path and the project's folder in it (`projects/<slug>/`).\n- The lead is the user's own agent (Claude Code, Codex, OpenCode, Kilo, Cursor or Antigravity) in AVA's Home chat:\n  it works across every project's board and with the vault. On the boards it is `lead`.\n",
    ),
    (
        "shared/references/ava-environment.md",
        "agents never commit in it.\n- Limits worth knowing: Hermes's core memory is 2,200 chars, its context files 20,000 chars.\n",
        "agents never commit in it.\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "Hermes and the coding agents AVA starts (Claude Code, Codex) must share knowledge across projects while Hermes keeps a\nmemory of its own. Hermes's native memory (`MEMORY.md`/`USER.md`) is per profile, capped at 2,200 chars, and cannot be\nshared between processes. No Hermes memory provider reads a Markdown folder.\n",
        "The agents working on AVA Code's projects (the coding agents AVA starts, Claude Code and Codex, and the orchestrator\nacross projects) must share knowledge across projects and sessions. Each agent's own memory is private to one tool\nand cannot be shared between processes, and a person must be able to read and correct what the agents remember.\nHermes Agent was the first orchestrator and kept a memory of its own beside the vault; it was removed on 2026-12-12.\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "AVA mounts it\n  in Hermes's container at `/vault` and gives its path to the coding agents.\n- Hermes's native memory stays private; AVA links it to `agents/hermes/` so it shows in Obsidian.\n- Shared skills live in the vault's `skills/` folder, loaded by Hermes through `skills.external_dirs`.\n",
        "Every agent\n  works on the Mac, and AVA gives it the vault's path.\n- The agents AVA launches write their memory here, not in their own tool's memory.\n- Shared skills live in the vault's `skills/` folder, read on demand.\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "- The nightly consolidation (`curator`; `hermes` before AVA ran it) is the sole writer of `shared/` and of the project\n  indexes, and processes `inbox/`.\n",
        "- The nightly consolidation (`curator`, the user's own agent run headless by AVA) is the sole writer of `shared/` and\n  of the project indexes, and processes `inbox/`.\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "- Obsidian REST API or CLI: both require the desktop app to be open; Hermes's container has no access to it.\n- One `memories/` folder for every agent: forbidden by the Hermes documentation (cross-overwrites).\n",
        "- Obsidian REST API or CLI: both require the desktop app to be open.\n- Each agent's own memory folder, shared: every tool owns its format and overwrites the others.\n",
    ),
    (
        "shared/decisions/ADR-0001-obsidian-vault-as-shared-memory.md",
        "- Memory quality depends on consolidation: an index that bloats or contradicts itself is a priority fix.\n",
        "- Memory quality depends on the nightly consolidation (`curator`): an index that bloats or contradicts itself is a\n  priority fix.\n- The lead (the user's agent in AVA's Home chat) reads the same vault as the coding agents, and writes as they do.\n",
    ),
    (
        "shared/conventions/language-and-tone.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "shared/conventions/writing-in-the-vault.md",
        "scope: shared\nagent: hermes\n",
        "scope: shared\nagent: curator\n",
    ),
    (
        "shared/conventions/writing-in-the-vault.md",
        "belong to\n  `hermes`.\n",
        "belong to\n  `curator`, the nightly consolidation.\n",
    ),
    (
        "shared/conventions/writing-in-the-vault.md",
        "- Hermes's tools: `read_file`, `search_files`, `write_file`, `patch` from the `obsidian` skill; avoid shell heredocs\n  on paths with spaces.\n",
        "- Write files with your own file tools, with absolute paths; avoid shell heredocs on paths with spaces.\n",
    ),
    (
        "AGENTS.md",
        "- No secrets, no raw dumps, no task state (that is the job of AVA's boards), no second file on a subject that already\n  has one.\n",
        OWN_MEMORY_SECTION,
    ),
    // Every agent chats since 2026-12-16: the lead may be any of them (the entries above say so already).
    (
        "skills/team-lead/SKILL.md",
        "board and messages. You are the lead: the user's own agent (Claude Code or Codex) in AVA's Home chat, across every\nproject's board.",
        "board and messages. You are the lead: the user's own agent (Claude Code, Codex, OpenCode…) in AVA's Home chat,\nacross every project's board.",
    ),
    (
        "shared/references/ava-environment.md",
        "- The lead is the user's own agent (Claude Code or Codex) in AVA's Home chat: it works across every project's board\n  and with the vault.",
        "- The lead is the user's own agent (Claude Code, Codex, OpenCode, Kilo, Cursor or Antigravity) in AVA's Home chat:\n  it works across every project's board and with the vault.",
    ),
];

/// The vault's rules on the agents' built-in memory (2026-12-12), after the forbidden list.
const OWN_MEMORY_SECTION: &str = "- No secrets, no raw dumps, no task state (that is the job of AVA's boards), no second file on a subject that\n  already has one.\n\n## Your built-in memory\n\nThis vault is the agents' only memory. AVA turns Claude Code's auto-memory and Codex's memories off in the sessions it\nstarts. Keep only personal preferences about the person (how they like to work, their language, their tools) in your\nuser-level instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`); what you learn about a project goes here.\nMemories Claude Code kept before move here from a project's Memory tab in AVA.\n";

/// How the consolidation checks a source: run in the vault, it cannot open what lies elsewhere (an agent's session, a
/// project's files), and the rule to re-read every source left each proposal pending for ever.
const SOURCE_RULE: &str = "\
3. Before promoting, check the cited source (`source:`) where you can reach it. In the vault: re-read it. On GitHub (a
   commit, a file of a repository): look with `gh`. About a tool you have too (AVA's `ava-board` MCP server): see what it
   does today. If the source is gone or says something else, do not promote. Anywhere else (a coding agent's session or
   own memory, a file on the person's Mac) you cannot open it, and need not: the proposal is the testimony of the agent
   that was there. Judge it on its evidence, promote it when it meets the criteria and contradicts nothing you can
   read, and end the fact's `source` with `(not re-read)`. A source you cannot reach is never a reason to leave a
   proposal pending. Decide a proposal of several facts one fact at a time: keep what holds, drop what is out of date,
   and say which in the line explaining why.
";

const EVIDENCE: &str = "\
**Evidence**: where it was observed (journal, kanban task, file). Quote what proves it: the consolidation decides on this
text, and cannot open your sessions, your own memory or your project's files.
";

/// Folders agents write into, made up front so Obsidian shows them.
const FOLDERS: &[&str] = &["journal", "inbox/_processed", "research", "projects"];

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
    // An index laid out when Hermes (removed since) consolidated names the consolidation's writer now.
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

/// What every agent AVA starts is told about its own memory: the vault replaces it (2026-12-12).
pub(crate) const OWN_MEMORY_RULE: &str = "The vault is your memory: AVA turns your built-in memory off in its sessions \
     (Claude Code's auto-memory, Codex's memories). Facts, decisions and lessons about a project go to the vault. Keep \
     only personal preferences about the user (how they like to work, their language, their tools) in your user-level \
     instructions (~/.claude/CLAUDE.md or ~/.codex/AGENTS.md).";

/// The environment variable that turns Claude Code's auto-memory off for one launch (checked on Claude Code 2.1.346:
/// its system prompt then has no memory folder). The user's own settings stay as they are.
pub(crate) const CLAUDE_AUTO_MEMORY_OFF: &str = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
/// Codex's memories feature, off for one launch (`-c` beats its config.toml; checked on codex-cli 0.175.0).
pub(crate) const CODEX_MEMORIES_OFF: &str = "features.memories=false";

/// Turns the agent's own memory off for this launch when the vault is its memory: Claude Code's auto-memory through
/// its environment, Codex's memories through a `-c` override. Nothing else is touched (no settings file is written).
pub(crate) fn own_memory_off(
    kind: crate::agents::AgentKind,
    env: &mut Vec<crate::agents::EnvChange>,
    args: &mut Vec<String>,
) {
    match kind {
        crate::agents::AgentKind::Claude => {
            env.retain(|(variable, _)| variable != CLAUDE_AUTO_MEMORY_OFF);
            env.push((CLAUDE_AUTO_MEMORY_OFF.to_owned(), Some("1".to_owned())));
        }
        crate::agents::AgentKind::Codex => args.extend(["-c".to_owned(), CODEX_MEMORIES_OFF.to_owned()]),
        _ => {}
    }
}

/// What the agent is told about the project's memory, with the vault it may read and write: `None` without a vault
/// or before the project's folder exists in it. Claude Code gets the vault as a folder of its own and the rules in its
/// system prompt; Codex the vault as a writable root of its sandbox and the rules in its developer instructions.
/// `claude_json` is the account's `.claude.json`, where the vault is marked as trusted so Claude Code does not ask
/// about the folder at every launch.
pub(crate) fn agent_args(
    store: &Store,
    settings: &PathBuf,
    project_id: &str,
    kind: crate::agents::AgentKind,
    claude_json: &Path,
) -> Option<Vec<String>> {
    let vault = vault(settings)?;
    let (folder, name) = project_folder(store, &vault, project_id).ok()?;
    if !folder.is_dir() {
        return None;
    }
    let root = vault.display().to_string();
    let slug = slug(&name);
    let role = match kind {
        crate::agents::AgentKind::Claude => "claude-code",
        crate::agents::AgentKind::Codex => "codex",
        crate::agents::AgentKind::Kilo | crate::agents::AgentKind::Opencode => kind.slug(),
        _ => return None,
    };
    let prompt = format!(
        "The project {name} has its memory in the agents' shared Obsidian vault, {root}. Follow \
         {root}/AGENTS.md, your role being {role}: before large work read shared/MEMORY.md and the project's \
         index, projects/{slug}/MEMORY.md; write project notes in projects/{slug}/notes/ and one line per notable \
         action in projects/{slug}/log/YYYY-MM-DD.md; propose facts true for every project in inbox/. Everything you \
         write there is in English. {OWN_MEMORY_RULE}"
    );
    if kind == crate::agents::AgentKind::Codex {
        let roots = serde_json::to_string(&root).unwrap_or_default();
        let text = serde_json::to_string(&prompt).unwrap_or_default();
        return Some(vec![
            "-c".into(),
            format!("sandbox_workspace_write.writable_roots=[{roots}]"),
            "-c".into(),
            format!("developer_instructions={text}"),
        ]);
    }
    // OpenCode and Kilo take Claude Code's flags inside AVA (opencode/); only Claude Code has a folder to trust.
    if kind == crate::agents::AgentKind::Claude {
        trust_folder(claude_json, &vault);
    }
    Some(vec!["--add-dir".into(), root, "--append-system-prompt".into(), prompt])
}

/// The vault and what the lead (Home's chat, across every project) is told about it: `None` without a vault. Trusted in
/// Claude Code's `claude_json` as `agent_args` does.
pub(crate) fn lead_memory(settings: &PathBuf, claude_json: &Path, role: &str) -> Option<(String, String)> {
    let vault = vault(settings)?;
    if !vault.is_dir() {
        return None;
    }
    trust_folder(claude_json, &vault);
    let root = vault.display().to_string();
    let prompt = format!(
        "Every project's memory is in the agents' shared Obsidian vault, {root}. Follow {root}/AGENTS.md, your role \
         being {role}: before work on a project read shared/MEMORY.md and its index, projects/<project>/MEMORY.md; \
         write notes in projects/<project>/notes/ and propose facts true for every project in inbox/. Everything you \
         write there is in English. {OWN_MEMORY_RULE}"
    );
    Some((root, prompt))
}

/// Trusts the vault in Claude Code's `.claude.json`, so the memory folders a team member gets ask nothing.
pub(crate) fn trust(claude_json: &Path, vault: &Path) {
    trust_folder(claude_json, vault);
}

/// Marks a folder as trusted in Claude Code's `.claude.json`, as answering yes to its trust prompt there would: trust
/// covers the folders inside it, such as the project's folder in the vault. Leaves the file alone when it is missing,
/// unreadable or already says so; Claude Code writes the file too, so it is written only when something changes.
fn trust_folder(claude_json: &Path, folder: &Path) {
    let _ = crate::agents::rewrite_config(claude_json, |text| trusted(text, &folder.display().to_string()));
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

pub(crate) fn collect(root: &Path, dir: &Path, notes: &mut Vec<Note>) {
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
pub(crate) fn note_path(folder: &Path, path: &str) -> Result<PathBuf> {
    let relative = Path::new(path);
    if relative.components().any(|c| !matches!(c, Component::Normal(_))) || !path.ends_with(".md") {
        return Err("This note is outside the memory.".into());
    }
    Ok(folder.join(relative))
}

pub(crate) fn write_text(file: &Path, path: &str, text: &str) -> Result<()> {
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
    write_text(&note_path(Path::new(&vault), &path)?, &path, &text)
}

/// The vault as a git repository: its remote (on GitHub or a GitLab), and what is not synced yet.
#[derive(Debug, Serialize)]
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
    git_with(dir, None, args)
}

/// git in the vault, glab's token given to it when `origin` is an HTTP(S) remote on a GitLab glab is signed in to: a
/// vault backed up on a self-hosted GitLab over HTTPS pushes and pulls with no credential helper of the user's.
fn git_remote(dir: &Path, args: &[&str]) -> Result<String> {
    let token = git(dir, &["remote", "get-url", "origin"])
        .ok()
        .and_then(|remote| crate::clone::GlabToken::for_remote(&remote));
    git_with(dir, token.as_ref(), args)
}

fn git_with(dir: &Path, token: Option<&crate::clone::GlabToken>, args: &[&str]) -> Result<String> {
    let mut command = crate::wsl::Command::new("git");
    if let Some(token) = token {
        token.apply(&mut command);
    }
    let out = command
        .arg("-C")
        .arg(dir)
        .args(args)
        // No terminal to ask in: a missing login fails at once rather than waiting for a prompt nobody sees. A
        // credential manager's own window (Git Credential Manager's sign-in) still opens.
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        let said = last_line(&out.stderr, "git failed");
        Err(token.map_or_else(|| said.clone(), |t| t.hide(&said)))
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
    tauri::async_runtime::spawn_blocking(move || sync(Path::new(&vault)))
        .await
        .map_err(|e| e.to_string())?
}

fn sync(vault: &Path) -> Result<VaultSync> {
    commit_all(vault)?;
    git_remote(vault, &["pull", "-q", "--rebase", "--autostash"])?;
    git_remote(vault, &["push", "-q"])?;
    Ok(sync_status(vault))
}

/// Makes the vault a private repository of the signed-in account: on GitHub through the GitHub CLI, or on the GitLab
/// `gitlab_host` names through the GitLab CLI (the primary account's, as the UI picks it).
#[tauri::command]
pub async fn vault_publish(vault: String, name: String, gitlab_host: Option<String>) -> Result<VaultSync> {
    tauri::async_runtime::spawn_blocking(move || publish(Path::new(&vault), &name, gitlab_host.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

fn publish(vault: &Path, name: &str, gitlab_host: Option<&str>) -> Result<VaultSync> {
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
    match gitlab_host.map(str::trim).filter(|h| !h.is_empty()) {
        Some(host) => publish_on_gitlab(vault, name, host)?,
        None => {
            let gh = crate::github::gh_path().ok_or("The GitHub CLI (gh) is not installed.")?;
            let out = crate::wsl::Command::new(gh)
                .args(["repo", "create", name, "--private", "--source"])
                .arg(vault)
                .args(["--remote", "origin", "--push"])
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(last_line(&out.stderr, "gh failed"));
            }
        }
    }
    Ok(sync_status(vault))
}

/// A private project of the account's on `host`, made through the GitLab CLI's API call (`glab repo create <name>` adds
/// no remote when it does not run in a TTY), then `origin` set to it with the protocol glab was set up with, and the
/// first push. Over SSH refused (no key of this machine's on the account, an unknown host key), it goes on over HTTPS
/// with glab's token, as a clone does. A project of that name already the account's is the one a failed push left:
/// it is used again.
fn publish_on_gitlab(vault: &Path, name: &str, host: &str) -> Result<()> {
    if host.is_empty()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return Err(format!("{host} is not a GitLab host."));
    }
    let glab = crate::gitlab::glab_path().ok_or("The GitLab CLI (glab) is not installed.")?;
    // `GITLAB_HOST` alone: glab's `--hostname` takes no port (`localhost:8929` is "an invalid hostname" to it).
    let api = |args: &[&str]| {
        crate::wsl::Command::new(&glab)
            .env("GITLAB_HOST", host)
            .arg("api")
            .args(args)
            .output()
            .map_err(|e| e.to_string())
    };
    let out = api(&[
        "-X",
        "POST",
        "projects",
        "-f",
        &format!("name={name}"),
        "-f",
        "visibility=private",
    ])?;
    let project = if out.status.success() {
        out.stdout
    } else if String::from_utf8_lossy(&out.stdout).contains("has already been taken") {
        let search = format!("projects?owned=true&simple=true&search={}", crate::gitlab::encode(name));
        let found = api(&[&search])?;
        owned_project(&found.stdout, name)
            .ok_or_else(|| format!("{name} is taken on {host} by a project that is not yours: pick another name."))?
    } else {
        return Err(gitlab_said(&out.stdout, &out.stderr));
    };
    let protocol = crate::wsl::Command::new(&glab)
        .env("GITLAB_HOST", host)
        .args(["config", "get", "git_protocol", "--host", host])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .unwrap_or_default();
    let remote = gitlab_remote(&project, &protocol)?;
    let https = gitlab_remote(&project, "https")?;
    set_origin(vault, &remote)?;
    let push = |vault: &Path| git_remote(vault, &["push", "-q", "-u", "origin", "HEAD"]);
    match push(vault) {
        Err(over_ssh) if remote != https && crate::clone::GlabToken::for_remote(&https).is_some() => {
            set_origin(vault, &https)?;
            push(vault).map_err(|e| format!("{over_ssh} Over HTTPS with glab's login: {e}"))?;
        }
        done => {
            done?;
        }
    }
    Ok(())
}

/// `origin` set to `remote`, made when there is none yet.
fn set_origin(vault: &Path, remote: &str) -> Result<()> {
    if git(vault, &["remote", "get-url", "origin"]).is_ok() {
        git(vault, &["remote", "set-url", "origin", remote]).map(drop)
    } else {
        git(vault, &["remote", "add", "origin", remote]).map(drop)
    }
}

/// The project named `name` in a search of the account's own projects, as JSON.
fn owned_project(found: &[u8], name: &str) -> Option<Vec<u8>> {
    let projects: Vec<serde_json::Value> = serde_json::from_slice(found).ok()?;
    let project = projects
        .into_iter()
        .find(|p| p["name"].as_str() == Some(name) || p["path"].as_str() == Some(name))?;
    serde_json::to_vec(&project).ok()
}

/// What GitLab said when `glab api` failed: its `message` (`name has already been taken`), else glab's last words.
fn gitlab_said(stdout: &[u8], stderr: &[u8]) -> String {
    let answer: serde_json::Value = serde_json::from_slice(stdout).unwrap_or_default();
    let message = answer.get("message").or_else(|| answer.get("error"));
    let said = match message {
        Some(serde_json::Value::String(text)) => Some(text.clone()),
        Some(serde_json::Value::Object(fields)) => {
            let parts: Vec<String> = fields
                .iter()
                .map(|(field, why)| {
                    let why = why
                        .as_array()
                        .map(|w| w.iter().filter_map(|t| t.as_str()).collect::<Vec<_>>().join(", "))
                        .unwrap_or_else(|| why.to_string());
                    format!("{field} {why}")
                })
                .collect();
            (!parts.is_empty()).then(|| parts.join("; "))
        }
        _ => None,
    };
    said.map_or_else(|| last_line(stderr, "glab failed"), |s| format!("GitLab said: {s}."))
}

/// The new project's address to push to, as glab picks it: HTTPS when its `git_protocol` says so, else SSH.
fn gitlab_remote(created: &[u8], protocol: &str) -> Result<String> {
    let project: serde_json::Value =
        serde_json::from_slice(created).map_err(|e| format!("Unexpected answer from GitLab: {e}"))?;
    let key = if protocol.eq_ignore_ascii_case("https") {
        "http_url_to_repo"
    } else {
        "ssh_url_to_repo"
    };
    project[key]
        .as_str()
        .filter(|url| !url.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "GitLab did not say where the new project is.".to_owned())
}

/// A CLI's last words on stderr: the reason it failed.
fn last_line(stderr: &[u8], fallback: &str) -> String {
    String::from_utf8_lossy(stderr)
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or(fallback)
        .trim()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pushes_a_new_gitlab_project_with_glabs_protocol() {
        let created = br#"{"ssh_url_to_repo":"git@gitlab.acme.dev:jo/obsidian-vault.git","http_url_to_repo":"https://gitlab.acme.dev/jo/obsidian-vault.git"}"#;
        assert_eq!(
            gitlab_remote(created, "").unwrap(),
            "git@gitlab.acme.dev:jo/obsidian-vault.git"
        );
        assert_eq!(
            gitlab_remote(created, "https").unwrap(),
            "https://gitlab.acme.dev/jo/obsidian-vault.git"
        );
        assert!(gitlab_remote(b"{}", "ssh").is_err());
        assert!(gitlab_remote(b"not json", "ssh").is_err());
    }

    #[test]
    fn tells_what_gitlab_said_and_finds_a_project_left_by_a_failed_push() {
        let taken = br#"{"message":{"name":["has already been taken"],"path":["has already been taken"]}}"#;
        assert_eq!(
            gitlab_said(taken, b"glab: map[message:map[...]]"),
            "GitLab said: name has already been taken; path has already been taken."
        );
        assert_eq!(
            gitlab_said(br#"{"message":"401 Unauthorized"}"#, b""),
            "GitLab said: 401 Unauthorized."
        );
        assert_eq!(
            gitlab_said(b"", b"\nglab: connection refused\n"),
            "glab: connection refused"
        );

        let found = br#"[{"name":"obsidian-vault-old","path":"obsidian-vault-old"},
                         {"name":"obsidian-vault","path":"obsidian-vault","ssh_url_to_repo":"ssh://git@h:2224/jo/obsidian-vault.git"}]"#;
        let project = owned_project(found, "obsidian-vault").unwrap();
        assert_eq!(
            gitlab_remote(&project, "ssh").unwrap(),
            "ssh://git@h:2224/jo/obsidian-vault.git"
        );
        assert!(owned_project(found, "notes").is_none());
        assert!(owned_project(b"{}", "notes").is_none());
    }

    /// The vault backed up on a live GitLab through glab (`AVA_TEST_GITLAB_HOST`, see `gitlab::live`), as Memory's
    /// Back up does: the project made, the first push (over SSH, else HTTPS with glab's token), then a sync that
    /// pushes a new note. Run with `--ignored`, once with glab's `git_protocol` at `ssh` and once at `https`.
    #[test]
    #[ignore = "a live GitLab: AVA_TEST_GITLAB_HOST, glab signed in to it"]
    fn backs_the_vault_up_on_a_live_gitlab() {
        use crate::gitlab::live;
        let host = live::host();
        let name = live::fresh_name("ava-vault-test");
        let vault = std::env::temp_dir().join(format!("ava-live-vault-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(vault.join("projects")).unwrap();
        fs::write(vault.join("projects/MEMORY.md"), "# Memory\n").unwrap();
        let published = publish(&vault, &name, Some(&host));
        let synced = published.as_ref().ok().map(|_| {
            fs::write(vault.join("projects/decision.md"), "Ship on Friday.\n").unwrap();
            sync(&vault)
        });
        let user = live::api(&["user"]).unwrap();
        let path = crate::gitlab::encode(&format!("{}/{name}", user["username"].as_str().unwrap()));
        let file = live::api(&[&format!(
            "projects/{path}/repository/files/projects%2Fdecision.md?ref=main"
        )]);
        let project = live::api(&[&format!("projects/{path}")]);
        // A second Back up of the same name (a push that failed once) goes on with the same project.
        let again = published.as_ref().ok().map(|_| publish(&vault, &name, Some(&host)));
        live::delete_project(&name);
        let status = published.unwrap();
        assert!(status.remote.is_some(), "{status:?}");
        let status = synced.unwrap().unwrap();
        assert_eq!((status.ahead, status.behind, status.changes), (0, 0, 0), "{status:?}");
        assert_eq!(project.unwrap()["visibility"], "private");
        assert!(file.is_ok(), "the note reached GitLab: {file:?}");
        again.unwrap().unwrap();
        let config = fs::read_to_string(vault.join(".git/config")).unwrap();
        assert!(!config.contains("glpat-"), "no token kept in the vault's config");
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn keeps_notes_inside_the_memory() {
        let folder = Path::new("/vault/projects/shop");
        assert!(note_path(folder, "notes/db.md").is_ok());
        assert!(note_path(folder, "../other/MEMORY.md").is_err());
        assert!(note_path(folder, "/etc/passwd.md").is_err());
        assert!(note_path(folder, "script.sh").is_err());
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
    fn turns_the_agents_own_memory_off_for_one_launch() {
        use crate::agents::AgentKind;
        let mut env = vec![("CLAUDE_CONFIG_DIR".to_owned(), Some("/a".to_owned()))];
        let mut args = Vec::new();
        own_memory_off(AgentKind::Claude, &mut env, &mut args);
        own_memory_off(AgentKind::Claude, &mut env, &mut args);
        assert_eq!(
            env,
            [
                ("CLAUDE_CONFIG_DIR".to_owned(), Some("/a".to_owned())),
                ("CLAUDE_CODE_DISABLE_AUTO_MEMORY".to_owned(), Some("1".to_owned()))
            ]
        );
        assert!(args.is_empty());
        own_memory_off(AgentKind::Codex, &mut env, &mut args);
        assert_eq!(args, ["-c", "features.memories=false"]);
        let shipped = LAYOUT.iter().find(|(p, _)| *p == "AGENTS.md").unwrap().1;
        assert!(shipped.contains("## Your built-in memory"));
        assert!(OWN_MEMORY_RULE.contains("personal preferences about the user"));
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
