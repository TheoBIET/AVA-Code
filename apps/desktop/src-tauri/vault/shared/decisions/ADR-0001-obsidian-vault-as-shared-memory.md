---
title: "ADR-0001: the Obsidian vault is the agents' shared memory"
type: decision
scope: shared
agent: curator
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [decision, memory]
---

# ADR-0001: the Obsidian vault is the agents' shared memory

## Context

The agents working on AVA Code's projects (the coding agents AVA starts, Claude Code and Codex, and the orchestrator
across projects) must share knowledge across projects and sessions. Each agent's own memory is private to one tool
and cannot be shared between processes, and a person must be able to read and correct what the agents remember.
Hermes Agent was the first orchestrator and kept a memory of its own beside the vault; it was removed on 2026-12-12.

## Decision

- One Obsidian vault holds the shared, project and extended memory, following [[_meta/ARCHITECTURE]]. Every agent
  works on the Mac, and AVA gives it the vault's path.
- The agents AVA launches write their memory here, not in their own tool's memory.
- Shared skills live in the vault's `skills/` folder, read on demand.
- The nightly consolidation (`curator`, the user's own agent run headless by AVA) is the sole writer of `shared/` and
  of the project indexes, and processes `inbox/`.
- AVA makes a project's folder when the project is added, and syncs the vault with a private GitHub repository.
- Every document in the vault is written in English.

## Alternatives rejected

- External memory provider (Honcho, Mem0, Holographic…): sharing is possible but outside Markdown, not readable in
  Obsidian, and only one provider can be active.
- Obsidian REST API or CLI: both require the desktop app to be open.
- Each agent's own memory folder, shared: every tool owns its format and overwrites the others.

## Consequences

- Agents must read the indexes at the start of every task (rule in AGENTS.md and in the `vault-memory` skill).
- Memory quality depends on the nightly consolidation (`curator`): an index that bloats or contradicts itself is a
  priority fix.
- The lead (the user's agent in AVA's Home chat) reads the same vault as the coding agents, and writes as they do.
