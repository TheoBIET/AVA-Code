---
title: Writing in the vault
type: convention
scope: shared
agent: hermes
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [convention, memory]
---

# Writing in the vault

- **One fact = one file**, lowercase hyphenated name, frontmatter from [[_meta/templates/fact]].
- **One owner per file.** `agents/<role>/` belongs to that agent. `shared/` and `projects/*/MEMORY.md` belong to
  `hermes`.
- **Journals are append only**: `- HH:MM [role] text`. Never edit someone else's line.
- **Replace, do not duplicate**: when a fact changes, set `status: superseded` on the old file and `supersedes` on the
  new one, then fix the index line.
- **Index**: one line per entry, `- [[path]] — summary`, 150 chars max, 200 lines max.
- **No secrets, no raw dumps, no task state** (that is the job of AVA's boards).
- **Reusable procedures → `skills/<name>/SKILL.md`**, not memory.
- Hermes's tools: `read_file`, `search_files`, `write_file`, `patch` from the `obsidian` skill; avoid shell heredocs
  on paths with spaces.
- **English only**, in every file of the vault.
