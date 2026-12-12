---
name: vault-memory
description: "Read and write the agents' shared memory in the Obsidian vault AVA Code links to Hermes"
version: 2.1.0
author: AVA Code
license: MIT
platforms: [linux, macos]
metadata:
  hermes:
    tags: [memory, obsidian, vault, team]
    related_skills: [obsidian]
---

# Shared memory in the vault

The Obsidian vault is the shared memory of the agents working on the projects AVA Code manages. Hermes sees it at
`/vault` (`OBSIDIAN_VAULT_PATH`); the coding agents get its path on the Mac from AVA. Below, paths start at the vault's
root. This skill says **what to read, when, and where to write**. For file handling (read, search, anchored append)
Hermes uses the `obsidian` skill: tools `read_file`, `search_files`, `write_file`, `patch`, with absolute paths.

**Every file you write in the vault is in English**, even when you talk to the person in another language.

The full schema is in `_meta/ARCHITECTURE.md`. Your role id is `claude-code`, `codex`, `curator` (the nightly
consolidation AVA runs headless) or `hermes` (the orchestrator, on older installs).

## 1. At the start of every task (orientation, 3 reads)

1. `shared/MEMORY.md`: the index of shared facts. Follow the `[[links]]` relevant to your task.
2. If the task concerns a project `<slug>`: `projects/<slug>/MEMORY.md`.
3. `journal/<today>.md` and yesterday's if they exist, then your private journal `agents/<role>/journal/` (most recent
   file).

What is not in these indexes is invisible to you: these reads are what keep you from redoing finished work or
contradicting a decision.

To search beyond the indexes, search the content of `*.md` files in the vault. For raw conversation history, use your
own session search (outside the vault).

## 2. During the task

- **Team journal** `journal/YYYY-MM-DD.md`: one line per notable action, `- HH:MM [role] text`, **append only** (if the
  file does not exist, create it from `_meta/templates/team-journal.md`). Never edit someone else's line.
- **Project log** `projects/<slug>/log/YYYY-MM-DD.md`: same format, for what concerns only this project.
- **Project notes** `projects/<slug>/notes/<subject-slug>.md`: designs, specs, analyses, decisions. Frontmatter from
  `_meta/templates/fact.md` (or `decision.md`), `scope: project:<slug>`, `agent: <role>`. Before creating, search for a
  note on this subject: if one exists, update it (bump `updated`) instead of duplicating.
- **Private notes** `agents/<role>/notes/` and **private journal** `agents/<role>/journal/YYYY-MM-DD.md`: what only
  serves you (hypotheses in progress, abandoned leads, reminders). You are the only writer in `agents/<role>/`.

## 3. At the end of the task

Ask yourself: "did I learn something that stays true after this task?"

| What you learned | Where it goes |
| --- | --- |
| A fact specific to this project (technical choice, pitfall, status) | `projects/<slug>/notes/` + nominate an index line in the project log (`- HH:MM [role] index: …`) |
| A fact true for every project (convention, tool, environment, lesson) | a proposal in `inbox/YYYY-MM-DD-<role>-<slug>.md` (template `_meta/templates/proposal.md`) |
| A reusable procedure (how to do X) | a skill in `skills/<name>/SKILL.md` (Hermes, through `skill_manage`) |
| Who the person is, stable preferences | Hermes: the `memory` tool, target `user`. Others: a proposal in `inbox/` |
| Task progress | AVA's boards (the `ava-boards` MCP server), not memory |

Triage rule: do not memorize what can be derived from the code, what is already in a repository's AGENTS.md, or raw
dumps.

## 4. Forbidden

- Writing into `shared/` or into a project `MEMORY.md` unless you are `curator` (or `hermes`). Propose through `inbox/`.
- Writing into `agents/<other>/`.
- Hand-editing `agents/hermes/MEMORY.md` or `USER.md` (`§` format of Hermes's `memory` tool; a manual edit breaks the
  file).
- Putting a secret, key or token in the vault: it is synced to a GitHub repository.
- Creating a second file on a subject that already has one.
- Writing in any language other than English.

## 5. File format

```yaml
---
title: Readable title
type: decision | convention | reference | lesson | note | proposal | log
scope: shared | project:<slug> | agent:<role>
agent: <role>
created: YYYY-MM-DD
updated: YYYY-MM-DD
status: active | superseded | pending
supersedes: "[[old-note]]"        # when replacing
source: "journal/YYYY-MM-DD.md"    # where the fact comes from
tags: []
---
```

Internal links `[[path/without-extension]]`, external URLs `[text](url)`. File names lowercase with hyphens.

## 6. `curator` only: maintaining the indexes and consolidating

`curator`, the nightly consolidation AVA runs with the user's own agent, is the sole writer of `shared/` and of the
project `MEMORY.md` files (`hermes` too, on installs that still have it). Two moments:

**Live**, when a decision is taken with the person: write the file (`shared/decisions/ADR-NNNN-slug.md` with the
`decision.md` template, or a project note) and add its line to the index: `- [[path]] — summary ≤ 150 chars`.

**Nightly consolidation** (AVA's automation "Consolidate the memory", run headless in the vault; Hermes's cron
"Memory consolidation" on older installs):

1. Read `shared/MEMORY.md`, the project `MEMORY.md` files, then everything in `inbox/` (except `_processed/`) and the
   journals (team, projects, agents) of the last two days.
2. For each proposal and each journal line marked `index:`, decide: **add**, **merge** with an existing fact,
   **supersede** an existing fact, or **leave** in the journal. Promotion criteria for `shared/`: true whatever the
   project, observed at least twice or by two roles, and likely to change a future decision. Otherwise project level,
   or nothing.
3. Before promoting, check the cited source (`source:`) where you can reach it. In the vault: re-read it. On GitHub (a
   commit, a file of a repository): look with `gh`. About a tool you have too (the `ava-boards` MCP server): see what it
   does today. If the source is gone or says something else, do not promote. Anywhere else (a coding agent's session or
   own memory, a file on the person's Mac) you cannot open it, and need not: the proposal is the testimony of the agent
   that was there. Judge it on its evidence, promote it when it meets the criteria and contradicts nothing you can
   read, and end the fact's `source` with `(not re-read)`. A source you cannot reach is never a reason to leave a
   proposal pending. Decide a proposal of several facts one fact at a time: keep what holds, drop what is out of date,
   and say which in the line explaining why.
4. Apply: create or update the target file (one fact = one file; replacement = `status: superseded` on the old one +
   `supersedes` on the new one), then the index line. Set `status: done` or `rejected` on the proposal and move it to
   `inbox/_processed/` with a line explaining why.
5. Guard rails: never remove more than 25% of an index's lines in one night; index ≤ 200 lines; an index line pointing
   to a missing file must be fixed; two files on the same subject must be merged; every note of
   `projects/<slug>/notes/` that still holds has its line in that project's index.
6. Log in `_meta/DREAMS.md`: date, proposals read, added / merged / superseded / rejected, with paths. Append a line
   `- HH:MM [curator] consolidation: …` to the team journal.
7. Do not commit: AVA commits and syncs the vault with GitHub.

Weekly (same task, on Sundays): list `active` facts whose `updated` is older than 60 days, duplicate titles, and orphan
index lines; fix or report in DREAMS.md.
