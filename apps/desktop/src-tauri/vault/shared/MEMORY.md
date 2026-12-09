---
title: Shared memory — index
type: reference
scope: shared
agent: hermes
created: 2026-12-09
updated: 2026-12-09
tags: [index]
---

# Shared memory — index

One line per fact, 150 chars max, 200 lines max. Only `hermes` edits this file (directly or through the nightly
consolidation). What is not listed here does not exist for the agents. Schema: [[_meta/ARCHITECTURE]].

## Decisions

- [[shared/decisions/ADR-0001-obsidian-vault-as-shared-memory]] — shared knowledge in the vault; Hermes's native memory stays private

## Conventions

- [[shared/conventions/writing-in-the-vault]] — one fact per file, frontmatter, append-only journals, one owner per file
- [[shared/conventions/language-and-tone]] — vault in English, conversation in the person's language, verified vs assumed

## References

- [[shared/references/ava-environment]] — where the vault, Hermes and the coding agents live, and what AVA sets up
