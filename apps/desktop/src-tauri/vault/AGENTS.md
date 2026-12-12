# Obsidian vault: shared agent memory

This vault is the shared memory of the agents working on the projects AVA Code manages: Hermes, the orchestrator, and
the coding agents (Claude Code, Codex) AVA starts in each project. The full schema is in `_meta/ARCHITECTURE.md`, the
read and write protocol in the `vault-memory` skill (`skills/vault-memory/SKILL.md`). **Everything written in this
vault is in English.**

Paths below start at the vault's root. Hermes sees it at `/vault`; on the Mac, AVA tells the coding agents where it is.

## Before working

1. Read `shared/MEMORY.md`, the index of shared facts.
2. If the task concerns a project, read `projects/<slug>/MEMORY.md`.
3. Read today's and yesterday's team journal in `journal/`.

## While working

- Log what you do in `journal/YYYY-MM-DD.md`: one line `- HH:MM [your role] …`, append only. Your role is
  `claude-code`, `codex`, `curator` (the nightly consolidation AVA runs) or `hermes`.
- Project notes go into `projects/<slug>/notes/`, with the frontmatter of `_meta/templates/fact.md`; what happened on
  one project into `projects/<slug>/log/YYYY-MM-DD.md`.
- A durable, cross-project fact: write a proposal in `inbox/` (template `_meta/templates/proposal.md`). Only the
  nightly consolidation (`curator`, run by AVA with your agent; `hermes` on older installs) writes into `shared/` and
  into the project `MEMORY.md` files.

## Forbidden

- Never write into `agents/<another-agent>/`.
- Never edit `agents/hermes/MEMORY.md` or `USER.md`: they are owned by Hermes's `memory` tool.
- A member of a project's team (a bot AVA started, told its folders) writes its own memory only: what it learned in
  this project into `projects/<slug>/agents/<bot>/`, what holds in every project into `agents/<bot>/`. A private bot
  has no `agents/<bot>/`. It reads another member's memory, never writes it.
- No secrets, no raw dumps, no task state (that is the job of AVA's boards), no second file on a subject that already
  has one.
