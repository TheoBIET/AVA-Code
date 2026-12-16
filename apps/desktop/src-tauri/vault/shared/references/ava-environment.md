---
title: AVA Code's agent environment
type: reference
scope: shared
agent: curator
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [reference, environment]
---

# AVA Code's agent environment

- Every agent runs on the Mac. The vault is the folder picked in AVA (Home, Memory); AVA tells each agent its path.
- AVA consolidates the memory every night at 03:00 with the user's own agent (Claude Code or Codex), run headless in
  the vault as `curator` (Home, Automations: "Consolidate the memory").
- The coding agents (Claude Code, Codex) run in a project's folder or one of its sessions (git worktrees).
  AVA tells Claude Code the vault's path and the project's folder in it (`projects/<slug>/`).
- The lead is the user's own agent (Claude Code, Codex, OpenCode, Kilo, Cursor or Antigravity) in AVA's Home chat:
  it works across every project's board and with the vault. On the boards it is `lead`.
- Task state lives on AVA's boards, reachable by every agent through AVA's `ava-board` MCP server.
- AVA syncs the vault with a private GitHub repository (Memory, "Sync with GitHub"): agents never commit in it.
