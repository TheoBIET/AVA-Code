# Integrations Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Integrations become connections (keys only); each project picks the MCP servers its integrations offer; Hermes
picks servers and CLI keys for global integrations.

**Architecture:** `integrations.rs` becomes a module folder: `catalog.rs` (the catalog, JSON compiled in), `resolve.rs`
(which integrations apply to a project and from where), `keychain.rs`, `servers.rs` (`.mcp.json` entries, detection,
worktrees), `hermes.rs` (AVA's block in Hermes's files, pending changes, migration). The UI reads the catalog from the
backend.

**Tech Stack:** Rust (Tauri 2, serde, security-framework, objc2-local-authentication), React 19, Tailwind 4.

**Spec:** `docs/superpowers/specs/2026-12-10-integrations-design.md`

## Global Constraints

- Keychain service `AVA Code integrations`; accounts `*:<VARIABLE>` (global) and `<project id>:<VARIABLE>`.
- Hermes `.env` block markers: `# >>> AVA Code integrations` and `# <<< AVA Code integrations`.
- `.mcp.json` entries are written under the integration id, keys as `${KEY}`; never a key value.
- New `ava.json` fields get `#[serde(default)]`.
- Commits: gitmoji, no AI trailer. Done = format, lint, check-types, clippy `-D warnings`, cargo test.

## Review Focus

- A `.mcp.json` that is not valid JSON: Add/Remove fail with a clear message, the file is not overwritten.
- A project without a folder: the MCP block says so; Add is disabled.
- Hermes stopped while a global key changes: the key saves, the change is pending, applied when Hermes is seen running.
- A user's own `HF_TOKEN` in Hermes's `.env` outside AVA's block: never touched; its switch stays off.
- Touch ID cancelled: nothing is shown or copied, no error toast.

---

### Task 1: Catalog in the backend

**Files:** Create `src-tauri/src/integrations/catalog.json`, `src-tauri/src/integrations/catalog.rs`; move
`integrations.rs` to `integrations/mod.rs`; modify `src/lib/integrations.ts` (keep `CATEGORIES`, types; drop the
array), `src/lib/api.ts`, `src/lib/browserBackend.ts` (imports the same JSON).

**Interfaces:** Produces `catalog::all() -> &'static [Entry]`, `catalog::get(id) -> Option<&'static Entry>`;
`Entry { id, name, category, description, icon: Option, domain, keys: Vec<KeySpec{name,label,placeholder}>, key_url:
Option, note: Option, server: Option<Server>, matches: Vec<String> }`;
`Server::Remote { url, header, format }` / `Server::Local { command, args, env: Vec<String> }`;
`Entry::mcp_entry() -> Option<Value>` (the `.mcp.json` value with `${KEY}`); command `integrations_catalog()`.

- [ ] Test `catalog_is_valid`: every id is valid, every key name valid, ids unique, every `${KEY}` in a server is one of
      the entry's keys, keyless entries absent.
- [ ] Implement; JSON from the current TS catalog minus Playwright, Chrome DevTools, Shopify dev, Context7, Figma.
- [ ] Test `writes_mcp_entries`: Linear gives `{"type":"http","url":"https://mcp.linear.app/mcp","headers":{"Authorization":"Bearer ${LINEAR_API_KEY}"}}`;
      Sentry gives `{"command":"npx","args":["-y","@sentry/mcp-server@latest"],"env":{"SENTRY_AUTH_TOKEN":"${SENTRY_AUTH_TOKEN}"}}`.
- [ ] Commit `♻️ integrations: the catalog lives in the backend`.

### Task 2: Resolution and keys-only connections

**Files:** `integrations/resolve.rs`, `integrations/keychain.rs`, `integrations/mod.rs`, `store.rs` (Integration loses
`server`, `hermes`).

**Interfaces:** `Source { Inherited, Override, Project }` (serde camelCase); `Resolved { id, keys, source }`;
`resolve(data: &Data, project_id: &str) -> Vec<Resolved>`; `env()` and `key()` use it; commands
`integration_connect(project_id: Option, id, keys) -> Vec<Integration>`, `integration_disconnect(project_id: Option,
id) -> Vec<Integration>` (also removes AVA's `.mcp.json` entries where it stops applying, Task 3's `servers::forget`),
`integrations_resolved(project_id) -> Vec<Resolved>`, `integration_reveal(project_id: Option, id, key) ->
Option<String>` (LocalAuthentication first; `None` when cancelled).

- [ ] Tests `resolves_sources` (global only → Inherited; both → Override with the project's keys; project only →
      Project) and `env_prefers_the_project`.
- [ ] Implement; reveal through `objc2-local-authentication` `LAContext::evaluatePolicy_localizedReason_reply`
      (DeviceOwnerAuthentication), awaited with a oneshot channel.
- [ ] Commit `♻️ integrations: connections hold keys only, resolved per project`.

### Task 3: Integration servers in a project

**Files:** `integrations/servers.rs`, `sessions.rs` (copy untracked `.mcp.json` into a new worktree),
`board.rs`/`terminal.rs` (Codex `-c` args).

**Interfaces:** `ServerState { Available, Added, Foreign { name }, Unconnected { name } }`;
`IntegrationServer { id, source: Option<Source>, state, tracked: bool }`;
commands `integration_servers(project_id) -> Vec<IntegrationServer>`, `integration_server_add(project_id, id,
replace: Option<String>)`, `integration_server_remove(project_id, id)`, `integration_dismiss(project_id, id)`;
`servers::forget(store, project_ids, id)`; `codex_integration_args(store, project_id, dir) -> Vec<String>`.
Project gains `dismissed_integrations: Vec<String>`.

- [ ] Tests on temp folders: `adds_and_detects` (Add writes the catalog entry; state Added), `finds_foreign`
      (`railway-mcp-server` with `@railway/mcp-server` → Foreign when Railway applies, Unconnected when not),
      `skips_tracked_worktrees` (tracked file: only the folder changes), `refuses_broken_json`.
- [ ] Implement.
- [ ] Commit `✨ integrations: a project adds the servers its integrations offer`.

### Task 4: Hermes

**Files:** `integrations/hermes.rs`, `hermes.rs` (new script, `hermes_state` applies pending), `store.rs`
(`Data.hermes_pending: Vec<Pending{install,id}>`, `Data.integrations_migrated: Vec<String>` per install).

**Interfaces:** commands `hermes_integrations(install) -> Vec<HermesIntegration { id, server: bool, terminal: bool,
own: bool }>`, `hermes_integration_set(install, id, server: bool, terminal: bool)`; `hermes::sync_key(store, id)`
called on global connect/disconnect.

- [ ] Script tests as dry runs on sample files (block rewrite, foreign variable untouched, passthrough, server entry).
- [ ] Implement; migration (drop `<id>-<project>` servers and `KEY__TAG` keys, move AVA's global keys into the block).
- [ ] Commit `✨ integrations: Hermes takes servers and CLI keys from the global integrations`.

### Task 5: UI

**Files:** `IntegrationsSettings.tsx` (badges, masked keys with Show/Copy, read-only inherited, Override/Revert; no MCP
or Hermes), `McpView.tsx` + new `IntegrationServers.tsx` (block, banner, tab dot via `ProjectView` tab badge),
Hermes Configuration section `HermesIntegrations.tsx`, `api.ts`, `browserBackend.ts`.

- [ ] Implement; check in the browser build (catalog, project with inherited/override, MCP block, Hermes section).
- [ ] Commit `✨ integrations: badges, keys behind Touch ID, servers in the MCP tab`.

### Task 6: Railway workspaces, migration of `.mcp.json`/Claude user scope, docs, release

- [ ] Global integrations that had a server: `claude mcp remove --scope user <id>` once.
- [ ] HANDOFF, AGENTS, CHANGELOG `0.4.0-exp.N`; all checks; bump, tag, push, watch the build.
