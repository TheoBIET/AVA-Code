# Sync Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A premium admin console for the sync server (`apps/console`), served by `ava-sync`, sharing AVA Code's
components through `packages/ui`, with agents' usage reported by AVA and filterable costs.

**Architecture:** `ava-sync` gains a JSON admin API (`/api/admin/*`, admin session cookie + CSRF header), a live
stream (`/api/admin/events`), a usage table fed by `PUT /projects/{id}/usage`, and serves the console's built files
embedded in its binary. The console is a Vite + React 19 + Tailwind 4 SPA on `@ava/theme` and `@ava/ui`. AVA's
desktop groups its agents' usage by shared project and sends daily aggregates.

**Tech Stack:** Rust (axum 0.8, rusqlite, rust-embed), React 19, Tailwind 4, Vite, recharts, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-11-sync-console-design.md`

## Global Constraints

- English for code, comments, docs; gitmoji commits without AI trailers.
- Done = `pnpm format:check`, `pnpm lint`, `pnpm check-types`, `cargo clippy --all-targets -- -D warnings` (toolchain
  1.100.1, `CARGO_TARGET_DIR=target/ci`), `cargo test --workspace` (`CARGO_TARGET_DIR=target/check`) all pass.
- Colours only from `packages/theme` tokens; visual rules from `DESIGN.md`.
- Usage carries numbers only; GitHub tokens are never stored.
- Old AVA clients and old servers keep working (missing `collectsUsage` = do not send).
- CSP for console pages: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'
  https://avatars.githubusercontent.com data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'`.

## Review Focus

- A report from a second Mac adds up, a resend of the same Mac never doubles, a smaller resend never lowers.
- Collection off: the endpoint stores nothing, the snapshot says `collectsUsage: false`, AVA sends nothing.
- A non-admin (or no session) gets 401 on every `/api/admin/*` read and write; a write without the CSRF header gets
  403; development mode reads as admin `dev` with no session.
- The unowned server: `/` shows the setup screen, `/api/admin/*` (other than setup and device polling) answers 409
  `setup-required`.
- The console's routes live under `/c/` and never collide with the client API AVA uses (`POST /projects`,
  `GET /projects?repo=`, `/projects/{id}/...`): `/c/costs` serves `index.html`, `/projects` keeps its JSON.

---

### Task 1: `packages/ui` (`@ava/ui`) and shared CSS

**Files:**

- Create: `packages/ui/package.json`, `packages/ui/tsconfig.json`, `packages/ui/src/index.ts`,
  `packages/ui/src/types.ts`, `packages/ui/src/{ui,Plates,ProviderIcon,AgentMark,BotAvatar,botFaces,StatusIcon,
  PriorityIcon,TaskTypeIcon,Skeleton,Motion,GitHubMark,colors}.tsx` (moved), `packages/ui/src/assets/*` (agent logos).
- Create: `packages/theme/kit.css` (glass, glass-strong, squircle, press utilities and the `@theme` radius/shadow
  scales moved from `apps/desktop/src/styles.css`).
- Modify: the desktop files above become one-line re-exports (`export * from '@ava/ui/...'`) so call sites stay;
  `apps/desktop/src/lib/api.ts` imports `AgentKind`, `AGENT_NAMES`, `Presence`, `TaskStatus`, `TaskPriority`,
  `TaskType` from `@ava/ui/types` and re-exports them; `apps/desktop/src/styles.css` imports `@ava/theme/kit.css` and
  adds `@source "../../../packages/ui/src"`.

**Interfaces:**

- Produces: `@ava/ui` exports `Button`, `Input`, `Select` (ui.tsx), `Plate`, `PlateRow` (Plates), `AgentMark`,
  `ProviderIcon`, `BotAvatar`, `StatusIcon`, `PriorityIcon`, `TaskTypeIcon`, `Skeleton`, `GitHubMark`, `inkFor`,
  `COLORS`, types `AgentKind`, `Presence`, `TaskStatus`, `TaskPriority`, `TaskType`, `BotLook`.

- [ ] Move the files, keep behaviour identical; `BotAvatar` takes presence labels as constants inside the package.
- [ ] `pnpm check-types && pnpm lint` pass; `pnpm dev:web` renders the Team view and a task card as before
      (screenshot).
- [ ] Commit `♻️ ui: AVA's shared components in packages/ui`.

### Task 2: Server usage (storage, endpoint, collection switch)

**Files:** Modify `apps/sync-server/src/db.rs`, `apps/sync-server/src/lib.rs`; tests in `lib.rs`'s test module.

**Interfaces:**

- Produces (db): `usage` table `(project_id, login, device, day TEXT, agent, model, requests, input, output,
  cache_read, cache_write, cost REAL, PRIMARY KEY(project_id, login, device, day, agent, model))`;
  `Db::record_usage(project, login, device, rows: &[UsageRow]) -> Result<()>` (per column `MAX(old, new)`);
  `Db::usage(filter: &UsageFilter) -> Result<Vec<UsageRow>>` with `UsageFilter { from_day, to_day, project, login,
  agent, model }`; `settings` table `(key PRIMARY KEY, value)`; `Db::setting(key) / set_setting(key, value)`;
  `Db::collects_usage() -> bool` (default true); `Db::delete_usage()`.
- Produces (http): `PUT /projects/{id}/usage` body `{ device: String, days: [{ day, agent, model, requests, input,
  output, cacheRead, cacheWrite, cost }] }` → 204; member only (viewer included); `days` capped at 35 entries' days
  within the last 40 days; snapshot gets `"collectsUsage": bool`.

- [ ] Tests: `usage_adds_devices_and_never_drops` (two devices sum; resend same device smaller → unchanged; larger →
      raised), `usage_needs_membership` (non-member 403), `usage_off_stores_nothing` (collection off → 204, `usage()`
      empty, snapshot `collectsUsage: false`).
- [ ] Implement; `cargo test -p ava-sync` passes. Commit `✨ sync server: agents' usage per project`.

### Task 3: Admin JSON API and live stream

**Files:** Rewrite `apps/sync-server/src/admin.rs` (keep session, device flow, setup logic; replace HTML with JSON),
modify `lib.rs` (routes, `admin_events` broadcast channel published on task updates, claims, audit, usage).

**Interfaces:**

- `GET /api/admin/state` → `{ mode: "dev"|"setup"|"signin"|"admin", login?, owner?, csrf? }` (no auth).
- `POST /api/admin/setup {code}` → starts device flow; `POST /api/admin/login` → starts device flow;
  `GET /api/admin/device` → `{ status: "pending"|"done"|"failed", userCode, verificationUri, error? }`;
  `POST /api/admin/logout`.
- Reads (admin): `GET /api/admin/overview`, `/projects`, `/projects/{id}`, `/people`, `/costs?from&to&project&login&
  agent&model`, `/activity?before&limit&project&login&kind`, `/settings`.
- Writes (admin, header `X-CSRF-Token`): `POST/DELETE /api/admin/allowlist {entry}`, `POST/DELETE /api/admin/admins
  {login}`, `PUT /api/admin/settings {collectUsage}`, `DELETE /api/admin/usage`.
- `GET /api/admin/events` SSE: `{ kind: "task"|"claims"|"audit"|"usage"|"access", project? }`.
- Activity items: `{ at, kind: "audit"|"task"|"claim", actor, agent?, action, project?, projectName?, task?,
  taskTitle?, from?, to?, detail? }`, built from the audit table, tasks' `activity` arrays and current claims.

- [ ] Tests: unauthenticated reads 401; write without CSRF 403; dev mode reads as `dev`; setup-required 409; overview
      counts; costs filter by project and login; activity merges audit and task entries newest first.
- [ ] Implement; tests pass. Commit `✨ sync server: the console's API`.

### Task 4: Serving the console

**Files:** `apps/sync-server/Cargo.toml` (rust-embed), `apps/sync-server/src/console.rs`, `lib.rs` routes,
`apps/sync-server/Dockerfile` (Node stage building `apps/console`), `apps/sync-server/build.rs` only if needed.

- Console routes: `/` and `/c/*` serve `index.html`; `/assets/*` the hashed files (immutable cache); `/join/{id}`
  stays server-rendered, restyled with the same tokens. When `apps/console/dist` is missing at build time, the server
  embeds a one-page placeholder saying to build the console (dev convenience).
- [ ] Test: `/` returns HTML with the CSP header; `/c/costs` returns the same HTML; `/assets/missing.js` 404.
- [ ] Commit `✨ sync server: serves the console`.

### Task 5: Console app

**Files:** `apps/console/{package.json,vite.config.ts,tsconfig.json,index.html,src/main.tsx,src/styles.css,
src/api.ts,src/live.ts,src/App.tsx,src/pages/{Setup,SignIn,Overview,Projects,Project,People,Costs,Activity,
Settings}.tsx,src/parts/*}`.

- Look: graphite ground, glass top bar with the AVA logo + "Sync", nav (Overview, Projects, People, Costs, Activity,
  Settings), signed-in avatar menu; plates with hairlines; KPI tiles; recharts area chart of cost per day by agent in
  `series-claude`/`series-codex`; 44 px rows; `AgentMark` for agents, GitHub avatars for people; live dot on what is
  live; empty states and skeletons.
- Dev: `pnpm --filter @ava/console dev` proxies `/api` to `http://127.0.0.1:9140`.
- [ ] `pnpm check-types`, `pnpm lint` pass; screenshots of each page against a dev server with sample data
      (`AVA_SYNC_DEV_TOKENS`, seeded through the client API) look right.
- [ ] Commit `✨ console: the sync server's dashboard`.

### Task 6: AVA reports usage

**Files:** `apps/desktop/src-tauri/src/usage.rs` (`project_days(sources, folders: &[(String, Vec<PathBuf>)], days)
-> HashMap<String, Vec<UsageDay>>`), `apps/desktop/src-tauri/src/sync.rs` (hourly report per shared project when the
snapshot said `collectsUsage`), a `device_id()` helper (SHA-256 of `IOPlatformUUID`, falling back to the hostname),
`apps/desktop/src/components/…` Settings › Sharing line.

- [ ] Tests: `project_days` assigns a request to the project whose folder (or service folder, or session worktree)
      contains its cwd, longest match first; requests outside every shared project are left out; costs sum per
      (day, agent, model).
- [ ] Implement; tests pass. Commit `✨ sharing: agents' usage goes to the project's server`.

### Task 7: Docs, release, deploy

- [ ] `AGENTS.md` (console, packages/ui), `docs/HANDOFF.md`, `apps/sync-server/README.md`, `CHANGELOG.md` entry.
- [ ] All checks; release the next free `0.5.0-exp.N`; redeploy `ava-sync` on Railway from a clean worktree of
      `origin/experimental`; check `/health` and the console.
