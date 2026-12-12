---
title: AVA Code's agent environment
type: reference
scope: shared
agent: hermes
created: 2026-12-09
updated: 2026-12-09
status: active
tags: [reference, environment]
---

# AVA Code's agent environment

| In Hermes's container | On the Mac | Content |
| --- | --- | --- |
| `/vault` | the vault's folder, picked in AVA (Home, Memory) | this vault (`OBSIDIAN_VAULT_PATH=/vault`) |
| `/opt/data` | Docker volume `ava-hermes-data` | Hermes's config, keys, sessions, local skills |
| `/opt/data/memories` | `agents/hermes/` | link to Hermes's core memory |

- Hermes runs in the Docker container `ava-hermes`, set up from AVA (Home, Hermes). Its dashboard is on this Mac only.
- When AVA links the vault to Hermes, it sets `skills.external_dirs: [/vault/skills]`.
- AVA consolidates the memory every night at 03:00 with the user's own agent (Claude Code or Codex), run headless in
  the vault as `curator` (Home, Automations: "Consolidate the memory").
- The coding agents (Claude Code, Codex) run on the Mac, in a project's folder or one of its sessions (git worktrees).
  AVA tells Claude Code the vault's path and the project's folder in it (`projects/<slug>/`).
- Task state lives on AVA's boards, reachable by every agent through the `ava-boards` MCP server.
- AVA syncs the vault with a private GitHub repository (Memory, "Sync with GitHub"): agents never commit in it.
- Limits worth knowing: Hermes's core memory is 2,200 chars, its context files 20,000 chars.
