---
name: ava-memory
description: Keep the agents' shared memory in the Obsidian vault up to date while working in AVA Code. Use when AVA Code has told you about the project's memory in the vault (projects/<slug>/MEMORY.md, AGENTS.md), at the start of large work and whenever a decision, a finding or a change of plan is worth remembering.
---

# The agents' shared memory

AVA Code links one Obsidian vault to every project: the shared memory of the coding agents, kept in order every night
by the consolidation AVA runs with your own agent (role `curator`). Your instructions say where it is ("The project … has its memory in the agents' shared Obsidian
vault, <vault>"). Without that line there is no memory to keep: skip this skill.

The vault's `AGENTS.md` and its `vault-memory` skill (`skills/vault-memory/SKILL.md`) are the rules; follow them where
they say more than this. Your role id is `claude-code` (or `codex`). Everything you write in the vault is in English.

## The vault is your memory

In the sessions AVA starts, your built-in memory is off (Claude Code's auto-memory, Codex's memories): what you learn
about a project goes to the vault, where every agent and the person read it, and nowhere else. Keep only personal
preferences about the user (how they like to work, their language, their tools) in your user-level instructions
(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`). Never copy a project fact there, and never write one twice.

## Read

Before large work, read `shared/MEMORY.md` (what holds for every project), then the project's index
`projects/<slug>/MEMORY.md`, and today's team journal `journal/YYYY-MM-DD.md` if it exists. Follow the links that
touch your work. What is not in an index is invisible, and these reads are what keep you from redoing finished work
or contradicting a decision.

## Write

Write when something would help the next person, or agent, who works on the project:

- **A project note** (a decision, a design, a pitfall, something tried and dropped): `projects/<slug>/notes/<subject>.md`
  with the frontmatter of `_meta/templates/fact.md` (`scope: project:<slug>`, `agent: claude-code`). Search first: if a
  note on the subject exists, update it instead of writing a second one.
- **The log**: one line per notable action in `projects/<slug>/log/YYYY-MM-DD.md`, `- HH:MM [claude-code] text`,
  append only. To have the nightly consolidation add a note to the project's index, write
  `- HH:MM [claude-code] index: [[path]] — summary`.
- **A fact true for every project** (a convention, a tool, a lesson): a proposal in
  `inbox/YYYY-MM-DD-claude-code-<slug>.md` from `_meta/templates/proposal.md`. The nightly consolidation sorts the
  inbox.

## Never

- No edits to `shared/` or to a project's `MEMORY.md`: the nightly consolidation alone writes them. Propose instead.
  (When AVA runs you as `curator`, you are that consolidation: its prompt says so.)
- Nothing in `agents/<another-agent>/`.
- No secrets, tokens, keys or personal data in the vault: it is synced to a GitHub repository.
- No task state (that is the job of AVA's boards), no raw dumps, and not a diary of every step: only what is still worth
  reading in a month.
