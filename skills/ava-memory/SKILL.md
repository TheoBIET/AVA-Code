---
name: ava-memory
description: Keep the project's memory in its Obsidian vault up to date while working in AVA Code. Use when AVA Code has told you about the project's memory folder (index.md, log.md, decisions/), at the start of large work and whenever a decision, a finding or a change of plan is worth remembering.
---

# The project's memory

AVA Code gives each project a folder in an Obsidian vault, and says where in your instructions ("The project … has a
memory in an Obsidian vault: <folder>"). Without that line there is no memory to keep: skip this skill.

## Read

Before large work, read `index.md` in that folder: what the project is, where things stand, links to the decisions.
Read a note in `decisions/` when the work touches what it decided.

## Write

Write when something would help the next person, or agent, who works on the project:

- **A decision** (a choice between ways, a rule, something tried and dropped): a note `decisions/YYYY-MM-DD-<slug>.md`
  with what was decided, why, and what else was weighed. Link it from `index.md` if it changes how the project works.
- **The log**: one dated line at the end of `log.md` per piece of work that mattered: `- YYYY-MM-DD: <what changed>,
  <link to the decision or the pull request>`.
- **The index**: keep `index.md` true when the state it describes changes. Edit it, do not append to it.

Write short notes in plain Markdown, with Obsidian links (`[[decisions/…]]`) between them. Follow the vault's
`AGENTS.md` when it says otherwise.

## Never

- No secrets, tokens, keys or personal data in the vault: it is synced to a GitHub repository.
- Not a diary of every step: only what is still worth reading in a month.
- Nothing outside the project's folder, except what the vault's `AGENTS.md` allows.
