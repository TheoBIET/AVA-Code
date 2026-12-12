---
title: "ADR-0001: the Obsidian vault is the agents' shared memory"
type: decision
scope: shared
agent: hermes
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [decision, memory]
---

# ADR-0001: the Obsidian vault is the agents' shared memory

## Context

Hermes and the coding agents AVA starts (Claude Code, Codex) must share knowledge across projects while Hermes keeps a
memory of its own. Hermes's native memory (`MEMORY.md`/`USER.md`) is per profile, capped at 2,200 chars, and cannot be
shared between processes. No Hermes memory provider reads a Markdown folder.

## Decision

- One Obsidian vault holds the shared, project and extended memory, following [[_meta/ARCHITECTURE]]. AVA mounts it
  in Hermes's container at `/vault` and gives its path to the coding agents.
- Hermes's native memory stays private; AVA links it to `agents/hermes/` so it shows in Obsidian.
- Shared skills live in the vault's `skills/` folder, loaded by Hermes through `skills.external_dirs`.
- The nightly consolidation (`curator`; `hermes` before AVA ran it) is the sole writer of `shared/` and of the project
  indexes, and processes `inbox/`.
- AVA makes a project's folder when the project is added, and syncs the vault with a private GitHub repository.
- Every document in the vault is written in English.

## Alternatives rejected

- External memory provider (Honcho, Mem0, Holographic…): sharing is possible but outside Markdown, not readable in
  Obsidian, and only one provider can be active.
- Obsidian REST API or CLI: both require the desktop app to be open; Hermes's container has no access to it.
- One `memories/` folder for every agent: forbidden by the Hermes documentation (cross-overwrites).

## Consequences

- Agents must read the indexes at the start of every task (rule in AGENTS.md and in the `vault-memory` skill).
- Memory quality depends on consolidation: an index that bloats or contradicts itself is a priority fix.
