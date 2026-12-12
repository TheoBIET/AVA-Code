---
title: Memory architecture
type: reference
scope: shared
agent: hermes
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [meta, memory, architecture]
---

# Memory architecture

This vault is the shared memory of the agents working on the projects AVA Code manages. Hermes Agent, the
orchestrator, owns it: AVA mounts it in Hermes's container at `/vault` (`OBSIDIAN_VAULT_PATH=/vault`). The coding
agents AVA starts in a project (Claude Code, Codex) read and write it on the Mac, where AVA tells them its path.

**Language rule: every document in this vault is written in English**, whatever language people and agents speak.

## The layers

| Layer | Where | Who writes | Loaded when |
| --- | --- | --- | --- |
| **Core memory of Hermes** (native) | `agents/hermes/MEMORY.md`, `agents/hermes/USER.md` | Hermes's `memory` tool only | In Hermes's system prompt every turn (2,200 + 1,375 chars max) |
| **Private extended memory per agent** | `agents/<role>/journal/`, `agents/<role>/notes/` | That agent only | On demand (the agent reads its recent journal at task start) |
| **A bot, every project** | `agents/<bot>/` (index `MEMORY.md`) | That bot only, from any project | Index read at task start by a member of a team (global bots only) |
| **A bot in one project** | `projects/<slug>/agents/<bot>/` (index `MEMORY.md`) | That member only | Index read at task start; the only folder a member of that team writes besides the project's notes and log |
| **Shared** | `shared/` (index `shared/MEMORY.md`) | the nightly consolidation (`curator`), and `hermes` | Index read at the start of every task |
| **Project** | `projects/<slug>/` (index `projects/<slug>/MEMORY.md`) | `curator` for the index; everyone for `notes/` and `log/` | Index read at the start of every task on that project |
| **Procedural** | `skills/<name>/SKILL.md` | `hermes`, reviewed by the person | Skill list always in Hermes's prompt, body on demand (`skills.external_dirs`) |
| **Team journal** | `journal/YYYY-MM-DD.md` | Everyone, append only | Last day read at task start |
| **Inbox** | `inbox/` | Everyone | Processed by the nightly consolidation |

```
vault/
├── Home.md                    entry map (MOC)
├── AGENTS.md                  rules every agent loads in the vault
├── shared/                    shared memory, small and curated
│   ├── MEMORY.md              INDEX: one line per fact, 200 lines max
│   ├── decisions/             ADR-NNNN-slug.md
│   ├── conventions/           one convention per file
│   └── references/            tools, URLs, environment
├── projects/<slug>/           one folder per project of AVA Code, made when the project is added
│   ├── MEMORY.md              project INDEX
│   ├── notes/                 designs, specs, analyses, decisions
│   ├── log/YYYY-MM-DD.md      project log, append only
│   └── agents/<bot>/          a team member's own memory in this project (MEMORY.md, notes/, journal/)
├── agents/<role>/             hermes, claude-code, codex, and the global bots of AVA's teams
│   ├── MEMORY.md, USER.md     Hermes core memory (§ format, NEVER hand-edit), in agents/hermes/ only
│   ├── journal/YYYY-MM-DD.md  private journal, append only
│   └── notes/                 private notes
├── journal/YYYY-MM-DD.md      team journal (Obsidian daily notes)
├── inbox/                     proposals for promotion to shared/ or a project
├── research/                  sourced research notes
├── skills/<name>/SKILL.md     procedural memory, read by Hermes
└── _meta/                     this schema, templates, Bases views, DREAMS.md
```

## Why this split

- Hermes's native memory is **per profile** and **tiny** (2,200 chars, frozen at session start). It keeps what must be
  present every turn (who the person is, stable conventions); AVA links it to `agents/hermes/` so it shows in
  Obsidian, but it cannot be shared: Hermes forbids two processes writing the same memory.
- No Hermes memory provider reads a Markdown folder. The vault is therefore shared **through the filesystem**, as
  Hermes documents it (pattern "long-running journal on an Obsidian vault").
- Every file-based memory (Claude Code, OpenClaw, Letta MemFS, Hermes skills) converged on the same shape: **a tiny
  always-loaded index + one fact per file + append-only logs + a single promotion path**. That is what this vault
  reproduces.

## Write rules

1. **One fact = one file**, with the frontmatter below. Replace in place (`status: superseded` + `supersedes`); never
   create a second file on the same subject.
2. **One owner per file.** An agent never writes into `agents/<other>/`. In journals, append a line
   `- HH:MM [role] …`; never edit someone else's line.
3. **`shared/` and the project `MEMORY.md` files have a single writer: the nightly consolidation** (`curator`, run
   by AVA with the user's agent; `hermes` on older installs). Others propose through `inbox/`, or nominate an index line in a log (`- HH:MM [role] index: …`).
   AVA writes a new project's first `MEMORY.md` when the project is added.
4. **Never hand-edit `agents/hermes/MEMORY.md` or `USER.md`**: `§`-delimited format owned by Hermes's `memory` tool.
   A manual edit triggers a `.bak` backup and a drift error.
5. **Do not memorize what can be derived from the code or is already in a repository's AGENTS.md.** A reusable
   procedure goes into `skills/`, not into memory. Task state lives on AVA's boards, not here.
6. **Index ≤ 200 lines**, one line per entry, ≤ 150 chars: `- [[path/file]] — summary`. What is not in the index is
   never recalled.
7. Internal links as `[[wikilinks]]`, external URLs as `[text](url)`. File names lowercase, hyphens, no spaces.
   **Everything in English.**

## Frontmatter

```yaml
---
title: Readable title
type: decision | convention | reference | lesson | note | proposal | log
scope: shared | project:<slug> | agent:<role>
agent: hermes                      # author: hermes, claude-code, codex
created: 2026-12-09
updated: 2026-12-09
status: active | superseded
supersedes: "[[old-note]]"         # optional
source: "journal/2026-12-09.md"    # where the fact comes from, optional
tags: []
---
```

## Lifecycle of a fact

```
observation ──► journal (team / project / agent)        [everyone, append]
      │
      ▼
  inbox/YYYY-MM-DD-<role>-<slug>.md                     [proposal]
      │
      ▼  nightly consolidation (AVA's automation "Consolidate the memory", 03:00)
  shared/<type>/<slug>.md  +  line in shared/MEMORY.md
  or projects/<slug>/notes/… + line in projects/<slug>/MEMORY.md
      │
      ▼
  replaced in place when the fact changes (status: superseded)
```

Promotion criteria for `shared/`: the fact holds whatever the project, it was observed at least twice or by two agents,
and it would change a future decision. Otherwise it stays at project level or in the journal.

The consolidation procedure is in [[skills/vault-memory/SKILL]] and logged in [[_meta/DREAMS]].

## What stays out of the vault

- Raw sessions (Hermes's `state.db`, the coding agents' transcripts).
- Keys and secrets. Never a secret in the vault: it is synced to a GitHub repository.
- Task state: AVA's boards are the work queue, not memory.
