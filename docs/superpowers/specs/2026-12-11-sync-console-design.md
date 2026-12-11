# Sync console: an admin dashboard for the sync server

Date: 2026-12-11. Status: design, approved approach 2 (a web app served by the server).

## Intent

`code.ava.theobiet.dev` is AVA's sync server (`apps/sync-server`, `ava-sync`): the boards of shared projects. Its
pages today are bare server-rendered HTML (`admin.rs`): a setup page, a GitHub sign-in, three counters, the allowlist,
the admins and a raw audit table.

This server is meant to become the core of a commercial, team version of AVA Code. The console that sits on it must
look like AVA (same identity, same components) and feel premium: someone at a company who opens it should see, at a
glance, what the team and its agents are doing, who has access, and what the agents cost.

The user asked for the fullest console the server's data allows, plus a global cost of every token spent on the
server's projects, filterable by project and by user.

## Goals

1. **A console web app** (`apps/console`, React 19, Tailwind 4, Vite) served by `ava-sync` at `/`, replacing the HTML
   pages. Same visual identity as AVA Code (`DESIGN.md`, `packages/theme`), light and dark following the system.
2. **Shared components**: what the console and the desktop app both show comes from one package, `packages/ui`
   (`@ava/ui`), used by both.
3. **Pages**:
   - **Overview**: key figures (shared projects, people, open tasks, agents working now, estimated cost over 30 days),
     cost per day, and the live activity feed.
   - **Projects**: every shared project on the server: repository, members, tasks per status, agents working now,
     estimated cost. A project's page: its members, its board as a read-only list grouped by status, its live claims,
     its activity and its cost.
   - **People**: everyone who uses the server (members of projects, allowlisted logins, admins): their projects and
     roles, last activity, estimated cost; and the allowlist (add and remove a login or `org:name`).
   - **Costs**: tokens and estimated cost, filterable by project, person, agent (Claude, Codex), model and period
     (7, 30, 90 days, or a range); a chart over time and breakdown tables.
   - **Activity**: one feed of everything: the audit log (sign-ins refused, admins, allowlist, projects created,
     joins, approvals, roles, removals, auto-accept, forced releases) and the boards' task activity (created, status
     changes, assignees, pull request linked, comments, archived), and claims (which agent of whom took which task, on
     which branch). Filterable by person, project and kind.
   - **Settings**: admins (the owner adds and removes them, as today) and the switch **Collect agents' usage** (on by
     default).
   - **Setup** and **sign-in** screens (the txAdmin-style claim with the setup code, GitHub's device flow) restyled in
     the app, same rules as today.
4. **Usage reporting**: AVA sends the server its agents' usage in each shared project, as daily aggregates, unless the
   server's admins turned collection off.
5. **Live**: figures, claims and the feed update without reloading.

## Non-goals

- Billing, plans, payment, licences; SSO/SAML; several organisations on one server.
- Editing boards from the console (tasks stay edited in AVA); the console is for watching and administering.
- Actual billed cost: the cost is AVA's estimate at API prices (`pricing.rs`), for subscription users too.
- GitHub data the server does not have (merges read from GitHub, commits): "linked a pull request" and "moved to Done"
  come from task activity.
- A Codex-specific or Cursor usage beyond what `usage.rs` already reads.

## Anti-goals

- Storing prompts, messages, file contents or any text of the agents' work: usage is numbers only.
- Storing GitHub tokens (the server still uses them once to learn the login).
- A console that looks like a generic admin template rather than AVA.
- Breaking existing AVA versions: old clients that never send usage keep working.

## Constraints

- The server stays one binary with its SQLite file on a volume; Railway deploys the Dockerfile.
- Strict CSP: scripts from the server itself only (`script-src 'self'`), no inline script, `frame-ancestors 'none'`.
- Admin sessions stay as today (database, hashed token in an `HttpOnly` cookie, 12 h, CSRF token on every write).
- The claim flow and its warnings stay: an unowned server prints a setup code; whoever enters it and signs in owns it.
- `AVA_SYNC_DEV_TOKENS` (open mode) keeps working for local tries. *(Call made in the design)* There the console is
  open without signing in, as a development admin, under a "Development mode" banner: the mode is for one Mac and
  already lets anyone with a token act as anyone; it makes the console quick to develop and screenshot.
- AGENTS.md rules: English for code and docs, gitmoji commits, `pnpm format:check`, `lint`, `check-types`, clippy and
  `cargo test` pass.

## Approaches considered

1. **Server-rendered pages, restyled** (keep `admin.rs`, SVG charts drawn in Rust, filters by URL): simplest and
   tightest, but no live updates and little interaction; it would stay "a tidy admin table", not a product.
2. **A web app served by the server** (chosen): React + Tailwind sharing AVA's tokens and components, a JSON API behind
   the admin session, live through server-sent events. Costs a build step in the image and more surface to secure; it
   is what makes the console premium and ready for a commercial version.
3. **An "Organisation" view in the desktop app**: dropped, since a company's IT admin may not have AVA installed.

## Decisions

### Shared package `packages/ui` (`@ava/ui`)

- A workspace package with source exports (no build step, as `@ava/theme`), consumed by `apps/desktop` and
  `apps/console`.
- It takes, from `apps/desktop/src/components`, the presentational pieces both apps show, moved (not copied): the
  primitives of `ui.tsx`, `Plates`, `AgentMark` (with `ProviderIcon`, `team/BotAvatar`, `team/botFaces`), `StatusIcon`,
  `PriorityIcon`, `TaskTypeIcon`, `Skeleton`, `Motion` and the usage charts (`UsageChart`, made to take plain data).
  The desktop imports them from `@ava/ui`; the types they need (`AgentKind`, a bot's look) live in `@ava/ui` and the
  desktop's `lib/api.ts` uses them.
- Glass and plate utilities move from the desktop's `styles.css` to `packages/theme` so both apps get them.
- Accessible overlay primitives the console needs (dialog, popover, tooltip, tabs, switch) may come from
  `@getnothing/ui` (the user's own library), pinned to a GitHub release tarball since it is not on npm yet; the
  builder uses it where AVA has no equivalent and keeps AVA's look through its CSS custom properties. Matepedia's
  `packages/ui` is a reference only.

### The console app

- `apps/console`: Vite, React 19, Tailwind 4, `@ava/theme`, `@ava/ui`. Client-side routes: `/` (overview, or setup /
  sign-in when needed), `/projects`, `/projects/:id`, `/people`, `/costs`, `/activity`, `/settings`.
- The built files are embedded in the `ava-sync` binary and served with long cache headers for hashed assets; every
  unknown non-API path serves `index.html`. The Dockerfile gains a Node stage that builds the console first.
- Public pages that exist today keep their URLs: `/` (what the server is, for someone who is not an admin), `/join/:id`
  (a project's join page), `/health`.

### The server's admin API

- Under `/api/admin/`, JSON, the admin session cookie; writes also send the CSRF token in a header. The pages' current
  form posts become endpoints (setup, login, device polling, allowlist, admins, logout).
- Reads: overview figures, projects (list and one), people, costs (with the filters as query parameters), activity
  (filters, paged by time), settings.
- Live: `/api/admin/events`, server-sent events that tell the console what changed (a task, a claim, an audit entry,
  usage received), so it refetches or patches what it shows.

### Usage reporting

- New client endpoint `PUT /projects/{id}/usage`, authenticated as every client call (the person's `gh` token, checked
  with GitHub; the login comes from GitHub, never from the body). Only a member of the project may report for it.
- Body: the machine it comes from and the person's daily aggregates for that project: `{ device, days: [{ day, agent,
  model, requests, input, output, cacheRead, cacheWrite, cost }] }`, the last 35 days at most.
- *(Call made in the design)* One person may work on several Macs, each reading only its own agents' logs: the server
  keys usage by (project, login, device, day, agent, model) and adds devices up. `device` is a hash of the Mac's
  hardware UUID, so the stable and experimental builds of AVA on one Mac report as one device and never count twice.
- *(Call made in the design)* A report never lowers what the server has: per key, each figure keeps the higher of the
  stored and the received value. Figures can only shrink on the client (a deleted session's worktree is no longer
  matched, Claude Code drops logs after about 30 days), and those losses must not erase recorded cost. A resend never
  counts twice.
- *(Call made in the design)* The project snapshot AVA already reads says whether the server collects usage
  (`collectsUsage`). A missing flag (an older server) means "do not send". When collection is off, the endpoint
  answers without storing, and AVA does not send.
- AVA (desktop): a new function in `usage.rs` groups the agents' requests by (folder → project, day, agent, model).
  A request belongs to a shared project when its folder is the project's folder, one of its services' folders, or one
  of its sessions' worktrees. AVA sends each shared project's aggregates at launch and every hour while it runs, to the
  project's own server. Settings › Sharing says that usage figures of shared projects go to their server when it
  collects them.
- Turning collection off keeps what was collected; an admin can delete it from Settings.

### Look

- AVA's identity: graphite ground, opaque plates with hairlines, glass for what floats (the top bar, menus, dialogs),
  one iris accent for the primary action and what is live, mint/amber/coral states with words. Agents always shown by
  `AgentMark`; people by their GitHub avatar.
- Dense but calm, Linear-like tables (44 px rows), figures in tabular numerals, charts in the providers' colours
  (`series-claude`, `series-codex`).

## Left to the builder

- The exact SQL schema of the usage table and its indexes; how the activity feed merges audit rows and task activity
  efficiently (a materialised table filled on writes is acceptable).
- Component breakdown inside the console, chart details, empty states, loading skeletons.
- Whether a moved desktop component needs a thin wrapper to keep the desktop's call sites unchanged.
- The rust crate used to embed the built files.
