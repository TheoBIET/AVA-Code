# Integrations, reworked: connections in Settings, MCP servers chosen per project

Date: 2026-12-10. Status: draft for approval.

## Intent

An integration is a **connection to a service account** (Railway, Linear, Vercel…), made once. It is not an MCP server.
Today (0.4.0-exp.21 to exp.24) connecting a service also installs its MCP server, without asking, in the project's
`.mcp.json` (or Claude Code's user config for global ones) and in Hermes. The user found this confusing ("adding an
integration looks like installing an MCP server") and wants the two separated:

- **Settings › Integrations** holds connections only: keys and where they come from. No MCP wording.
- **A project's MCP tab** offers the MCP servers its integrations make available; the project picks which it uses.
- **Hermes** picks the same way in its own tab, so nobody connects a service twice (once in AVA, once in Hermes).

Why: one place to connect; AVA's own screens, the agents and Hermes all benefit; nothing is installed behind the
user's back.

## Goals

1. Integrations are connections: a set of keys, for every project (global) or for one project (which wins there).
2. A project's integrations page lists every integration that applies to it, with a badge saying where it comes from.
3. A key can be shown or copied after Touch ID or the Mac's password; inherited keys are read-only in a project.
4. A project's MCP tab has a "From your integrations" block: add or remove each integration's MCP server.
5. The MCP tab tells the user when the project's `.mcp.json` already uses a service of the catalog that is not
   connected in AVA, and offers to connect it.
6. Hermes's tab has a "From your integrations" block for the global integrations: give Hermes a server, and optionally
   the key for the CLIs in its terminal.
7. Railway's project list shows the projects of every workspace (fix already written, uncommitted, in `railway.rs`).

## Non-goals (this document)

- Google (Gmail, Calendar) through the developer's own OAuth client: next phase, its own design.
- A Deployments tab for Vercel and Netlify, and syncing Linear issues with the board: separate designs, after this.
- OAuth for MCP servers: dropped. A token issued for an MCP server usually does not open the service's API or CLI;
  API keys serve more uses. The user chose keys.
- A gateway in AVA that adds keys to MCP calls (considered, see Approaches): not now.
- Integration servers working for agents started outside AVA's terminals (iTerm, VS Code) or for teammates without
  AVA: accepted. The `${KEY}` placeholders are empty there.
- iCloud Keychain sync: needs the app signed with an Apple Developer team and a keychain-sharing entitlement. Keys stay
  in the local login keychain.
- Project-only integrations for Hermes: Hermes is not tied to a project; it gets the global integrations only.

## Anti-goals

- Installing anything (an MCP server, a config entry, a key in Hermes) without the user clicking for it.
- A key written to a file in a project, in `ava.json`, or in an agent's config.
- Writing a command into a config file that came from the UI rather than AVA's built-in catalog.

## Constraints

- MVP stage (`AGENTS.md`): smallest change that does the job; new `ava.json` fields get `#[serde(default)]`.
- `ava.json` holds no secret. Keys live in the login keychain (service `AVA Code integrations`, account
  `*:<VARIABLE>` for global, `<project id>:<VARIABLE>` for a project), as today.
- Hermes runs in Docker (`ava-hermes`); its `config.yaml` expands `${env:VAR}` from its `.env`, and its terminal only
  sees secret-like variables listed in `terminal.env_passthrough`.
- Claude Code expands `${VAR}` in `.mcp.json`.
- Done means `pnpm format:check`, `pnpm lint`, `pnpm check-types`, clippy (`-D warnings`) and `cargo test` pass.

## Approaches considered

- **A. Reshape in place (chosen).** Integrations hold keys. AVA's terminals carry the resolved keys as environment
  variables. "Add" writes the integration's server into the project's `.mcp.json` with `${KEY}` placeholders. Hermes
  gets the key in its `.env` and the server in its config when the user adds it there. Reuses what works today
  (keychain, two-level store, Hermes writes); `.mcp.json` stays a standard file.
- **B. AVA as an MCP gateway.** `.mcp.json` and Hermes point at AVA, which adds the key when forwarding. Considered
  first for security, then dropped: AVA's terminals must keep the keys anyway for the CLIs (`railway`, `vercel`), so
  agents and the servers they start see them either way; Hermes needs keys for its CLIs too; the gateway would only
  add instant revocation, for much more code (an HTTP proxy and a stdio bridge) and servers that stop when AVA does.
  It can be added later on top of A.
- Dropped: integrations stored in the repository for teammates (keys near the code; shared projects already go through
  the sync server).

## Design

### Model

- `Integration { id, keys: Vec<String> }`. The `server` and `hermes` fields go away (old files still load: serde
  ignores unknown fields; see Migration).
- Global integrations: `Data.integrations`. A project's own: `Project.integrations`. Unchanged.
- **Resolution**, one Rust function used by every consumer: for a project, every global integration and every one of
  the project's own, each with its source:
  - `inherited`: global, and the project has none of its own;
  - `override`: the project has its own and a global one exists;
  - `project`: the project has its own and there is no global one.
    An override replaces the whole integration (its own keys only). The project's resolved keys feed its terminals and
    AVA's own screens (the Railway tab today).
- **The catalog moves to the backend** (`src-tauri/src/integrations/catalog.json`, `include_str!`), served to the UI by
  a command. Each entry: id, name, category, description, icon, domain, keys (name, label, placeholder), key URL, note,
  and optionally its MCP server, either remote (`url`, and the header that carries which key) or local (`command`,
  `args`, `env`: the key names it reads), plus `matches`: strings that identify the same server in an existing
  `.mcp.json` (package name, URL host). The backend builds every config entry it writes from this, never from the UI.
- Catalog entries without keys (Playwright, Chrome DevTools, Shopify dev, Context7, Figma) leave the catalog: they are
  plain MCP servers, already addable from the MCP tab's registry search. Entries without an MCP server (Vercel,
  Cloudflare) stay: they are connections for AVA, the terminals and Hermes's CLIs.

### Settings › Integrations (global) and a project's Integrations page

- Global page: the catalog by category and the connected list, as today, with no MCP or Hermes wording or toggle.
- Project page: the connected list shows every integration that applies, each with a badge before "Connected":
  `Inherited`, `Overrides global`, `Project`. The catalog below lets the project connect its own.
- Detail of an integration, per key: a masked field (`••••`) with **Show** and **Copy** buttons.
  - Both call `integration_reveal(project_id | null, id, key)`. The backend first asks macOS for the owner's presence
    (LocalAuthentication, `LAPolicyDeviceOwnerAuthentication`: Touch ID or the password, reason naming the key), then
    returns the value. A shown value hides again after 30 seconds and when the page closes. A cancelled prompt shows
    nothing.
  - In a project, an inherited key is read-only (Show and Copy only), with "Override for this project", which opens
    empty fields. An override has "Revert to global", which removes the project's integration and its keychain items.
  - Editing a key: the field takes a new value; empty keeps the saved one (as today).
- The detail says what AVA does with it: "AVA's terminals get `X`" and, where it applies, "AVA uses it for the Railway
  tab". Nothing about MCP.

### A project's MCP tab

- **"From your integrations"**, between "Built into AVA" and "This project's servers": a card per resolved integration
  that has a server, with logo, name, badge and one of:
  - **Add**: writes the catalog's server into `.mcp.json` under the integration id, with `${KEY}` for every key (no
    secret: the file can be committed). Remote: `{ "type": "http", "url": …, "headers": { "<header>": "<format with
    ${KEY}>" } }`. Local: `{ "command": …, "args": […], "env": { "KEY": "${KEY}" } }`.
  - **Added** (that entry is in `.mcp.json`) with **Remove**.
  - **Already in this project**: another server in `.mcp.json` matches the catalog's `matches` (for example the user's
    own `railway-mcp-server`). It offers "Use the integration instead", which, after a confirmation, replaces that entry
    with AVA's.
- **Sessions** (call made by the writer): when `.mcp.json` is tracked by git, Add and Remove change the project's folder
  only, and the card says "Commit .mcp.json so sessions get it" (writing into every worktree would leave a change on
  every session branch). When it is untracked, Add and Remove also apply to every existing session worktree, and
  `create_session` copies the project's untracked `.mcp.json` into a new worktree.
- **Disconnecting** (call made by the writer): when an integration stops applying to a project (its own one
  disconnected with no global one, or the global one disconnected), AVA removes the entries it wrote (exactly what Add
  writes) from that project's `.mcp.json` and its untracked worktree copies; the confirmation says which projects.
  "Revert to global" keeps them: they still resolve.
- **Detection (goal 5):** when the project's `.mcp.json` has a server (other than an entry AVA wrote) matching a catalog
  entry whose integration does
  not apply to this project (not connected globally nor for the project), the MCP tab gets a dot, and the tab shows a
  banner: "This project uses Railway in .mcp.json, but Railway is not connected in AVA. [Connect Railway]". The button
  opens that integration in Settings (project scope by default). Dismissing the banner hides it for that project
  (`ava.json`, per project, by integration id).
- No folder: the block says the project needs one, as the servers list does today.
- Codex: AVA launches Codex with `-c mcp_servers.<id>.…` for every integration server added to the project (remote:
  `url` and `bearer_token_env_var` or `env_http_headers`; local: `command`, `args`, `env_vars`), the way `board.rs`
  passes the boards (`codex_args`). The keys come from the terminal's environment.

### Hermes's tab

- **"From your integrations"**: a card per **global** integration, with two independent switches:
  - **MCP server** (only when the catalog has one): writes `mcp_servers.<id>` into Hermes's `config.yaml`, each key as
    `${env:KEY}`, and the keys into its `.env`.
  - **Key in its terminal**: writes the keys into its `.env` and lists them in `terminal.env_passthrough`, so the
    service's CLI works there.
    Turning both off removes the keys from `.env`, the names from `env_passthrough` and the server. Hermes restarts after
    a change. Reuse `hermes.rs`'s `SHARE` script (ruamel, minimal diff).
- Key names are plain (`RAILWAY_API_TOKEN`); no project suffix any more.
- **Which lines are AVA's** (call made by the writer): AVA writes its keys in its own block of Hermes's `.env`, between
  `# >>> AVA Code integrations` and `# <<< AVA Code integrations`, and touches nothing outside it. The switches' state
  is read from that block, the server entries AVA wrote (same shape as its writes) and `env_passthrough`. A variable of
  the same name outside the block (the user's own, such as `HF_TOKEN`) is left alone; the card says Hermes already has
  its own `HF_TOKEN` and the switch stays off.
- **Which Hermes** (call made by the writer): the backend gets the Docker installs from `hermes.rs`; changes go to every
  Docker install whose files hold AVA's entries for that integration (the Hermes tab writes to the install it shows).
  When a container is stopped, AVA keeps the change as pending in `ava.json` (install id, integration id) and applies it
  the next time it sees that install running (`hermes_state`); the UI says "Hermes is stopped: it gets the change when
  it starts".
- When a global key changes in AVA, AVA rewrites it in Hermes's `.env` if Hermes has it, and restarts Hermes. When the
  global integration is removed, AVA removes it from Hermes too (after the user's confirmation, which says so).
- Hermes's local (npx) servers run inside its container, as today.

### Terminals

- `integrations::env(store, project_id)` keeps giving the project's resolved keys to AVA's terminals.

### Railway

- The Railway tab takes the key from the integration (project's, else global, else the CLI's login), as today.
- Its project list reads every workspace (`me.workspaces`, then `projects(workspaceId)`), already written.

### Migration (users of exp.21 to exp.24)

On the first launch of the new version, once (a flag in `ava.json`):

- Project integrations that had `server: true`: their `.mcp.json` entry stays (it is the same shape as "Add" writes);
  the MCP tab will show it as Added.
- Global integrations that had a server: remove the Claude Code user-scope entry AVA added (`claude mcp remove --scope
  user <id>`, with the active account, as `board.rs` does). The user adds it per project from now on.
- Hermes: remove the entries AVA wrote for project integrations (`<id>-<project>` servers, `KEY__PROJECT` keys, and
  those names in `env_passthrough`), and move the keys AVA wrote for global integrations into its `.env` block. An
  install that is stopped is migrated when AVA next sees it running (pending, as above); the flag is per install.

### Removed

- `integration_connect`'s `server` and `hermes` parameters; the Claude Code user-scope writes; the "Give it to Hermes"
  toggle and the MCP lines of the integration detail; project-suffixed names for Hermes.

## Left to the builder

- Module layout (for example `integrations/` with `catalog.rs`, `resolve.rs`, `keychain.rs`, `hermes.rs`).
- The LocalAuthentication binding (the `objc2-local-authentication` crate or a small Objective-C call) and how its
  async answer is awaited.
- How "Added" is recognised in `.mcp.json` (the entry under the integration id equals what Add would write, or at
  least has the same URL or command).
- The browser sample backend (`lib/browserBackend.ts`): believable data for the new screens; reveal returns a fake key
  after a short delay.
- Exact copy, within `DESIGN.md`'s voice; badge styling from existing tokens.
- Tests: resolution (sources and precedence), catalog loads and every entry is valid, `.mcp.json` writes and
  detection on sample files, Hermes writes on sample files (as the current `SHARE` dry runs), migration on sample
  files.
