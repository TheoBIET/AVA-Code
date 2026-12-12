---
title: Home
type: reference
scope: shared
created: 2026-12-09
updated: 2026-12-09
tags: [moc]
---

# Home

Entry map of the vault. Agents read [[shared/MEMORY]] first; people can start here.

## Memory

- [[shared/MEMORY|Shared memory]] — the index of facts every agent must know
- [[_meta/ARCHITECTURE|Memory architecture]] — schema, rules, lifecycle
- [[_meta/DREAMS|Consolidation log]] — what the nightly consolidation promoted or replaced
- Pending proposals: folder `inbox/` (view [[_meta/bases/inbox.base|inbox]])

## Agents

| Role | Who | Memory |
| --- | --- | --- |
| curator | The nightly consolidation AVA runs with your agent, sole writer of `shared/` and the project indexes | none |
| hermes | Hermes Agent, the orchestrator, on installs that still have it | `agents/hermes/` |
| claude-code | Claude Code, started by AVA in a project | `agents/claude-code/` |
| codex | Codex, started by AVA in a project | `agents/codex/` |

## Views

- [[_meta/bases/shared-memory.base|Shared facts]] · [[_meta/bases/decisions.base|Decisions]] · [[_meta/bases/inbox.base|Inbox]] · [[_meta/bases/journal.base|Journals]]

## Projects

