# AVA Code

Desktop project hub for project managers, in the spirit of Orca, Linear and Jira but narrower and cleaner.
Tauri 2 app, Rust backend, React 19 + Tailwind 4 UI, pnpm + turbo monorepo. Architecture copied from OpenVI.

**Stage: MVP to find the product.** Ship fast, iterate fast. No prod-readiness work (auth, sync, migrations,
packaging) until the product is clear. Prefer the smallest change that lets us try an idea.

## Where things are

- `apps/desktop/src/`: React UI. Components in `components/`, Tauri calls and types in `lib/`.
- `apps/desktop/src-tauri/src/`: Rust backend, one module per concern (`store.rs`: JSON persistence,
  `projects.rs`: project and service commands, `repo.rs`: GitHub/GitLab URL parsing (credentials dropped), `repos.rs`: a
  project's repositories on this Mac (clones found under its folder, `find_clones` up to 4 folders down and
  `adopt_clones` when a folder of many repositories is opened, each service's `place` and `remote` kept in `ava.json`,
  missing clones cloned back there by `clone.rs`: gh, else glab over SSH then HTTPS with glab's token for that command only, every way tried and a hint in the error, shown whole with Copy by `CloneFailures`; `scripts/sample-workspace.mjs`, `pnpm sample:workspace <path>`, makes a sample
  folder of 12 repos), `github.rs`: GitHub account
  through the GitHub CLI, and API, `gitlab.rs`: GitLab accounts through `glab`, one per host (no token stored),
  `gitlab_overview.rs`: a GitLab project's overview, releases and versions (`repo_overview.rs`'s twin; `lib/useGitLab.ts`), `gitlab_mr.rs`: GitLab merge requests wherever pull requests are (dialog, CI loop on pipelines, assignees; tokens only to known hosts, `gitlab::may_send_token`), `gitlab_profile.rs`: the Profile page from a GitLab account, `pulls.rs`: a pull request in AVA (its header, Approve, Request changes, Merge or Add
  to merge queue, through `gh`; `delete_head` deletes a PR's own branch in its head repository), `pull_review.rs` and `pull_pipelines.rs`: the pull request dialog's Files tab (diffs, threads: reply, resolve, Send to agent) and its Pipelines/Checks tab (job logs, retry, cancel, manual jobs) on GitHub and GitLab, `gitlab_review.rs`: a merge request's threads (`discussion_of` marks the ones on an older diff outdated), `tasks.rs`: kanban tasks, `sprints.rs`: optional sprints (dates, goal, committed and completed points, per-member capacity kept on this Mac, `Sprints::shared`/`with_own` for shared boards; `lib/sprints.ts`, the Sprint view; `sprint` on `create_task`/`update_task`, `list_sprints`), `properties.rs`: a project's own properties (single and multi-selects on tasks and services, a task's rollup "via services"; `checked_over`, `list_properties` on the boards' server; `lib/properties.ts`), `workflow.rs`: a project's board columns (name, colour, kind, WIP limit, hidden; none
  stored means the default eight; `lib/workflow.ts`, `lib/tasks.ts` `columnsOf`/`isDone`; the sync server's
  `x-ava-columns` header, without which older AVAs see a custom column as the default one of its kind), `website.rs`: project website and favicon, `agents.rs`:
  Claude Code, Codex, Cursor, Antigravity, Kilo and OpenCode detection, accounts and launching (`AgentKind::headless`:
  the ones runs, automations, delegations and members run on), `opencode/`: OpenCode and its fork Kilo as runtimes
  (a launch built the Claude Code way made theirs by `prepare`: AVA's and `.mcp.json`'s MCP servers, instructions,
  allowed folders and the events plugin `events_plugin.js` in `OPENCODE_CONFIG_CONTENT`/`KILO_CONFIG_CONTENT`, never in
  the user's files; `run --format json` read into runs; `agent_models` from `<cli> models`, internal providers of
  `opencode.json` included; a read-only run is `--agent plan` with the shell and edits denied in the config, and their
  delegations are reviewed by the same CLI and model; fixtures captured from the real CLIs; a member's runtime is its own, else the project's or
  the user's `agents.defaultRuntime`, else its bot's first, its model `agents.<kind>.model` when it has none for that
  runtime: `bots::runtime`/`bots::model`, UI `lib/memberRuntime.ts`, `components/ModelField.tsx`), `quota.rs`: usage-limit counter (its windows drawn as concentric rings by `lib/quotaWindows.ts`), `cursor_usage.rs`: Cursor's limits from its dashboard, `usage.rs` and
  `pricing.rs`: usage statistics and estimated API cost from the agents' logs (OpenCode's and Kilo's database through
  `<cli> db … --format json`, at the cost they recorded), `status.rs`: the status bar (keep awake,
  CLI updates, agent processes, listening ports), `manifest.rs`: reading a service's repository manifests and monorepo
  packages, `projects.rs`'s `save_addons` (`set_project_addons`): a project's add-on views (`lib/viewLayout.ts` `landingView`), `folders.rs`: a project's folder on this Mac (detected at launch or picked), `skills.rs`: the project's
  agent skills (`skills-lock.json`, skills.sh search and audits), `cover.rs`: the project's cover (patterns, Openverse
  images), `files.rs`: the file explorer (listing, git status, opening in an editor or Terminal), `integrations/`: connections to services by API key, for every
  project or one (`mod.rs`: keys in the keychain, inherited and overridden, shown after Touch ID; `catalog.json`: the
  services and the MCP server each offers; `servers.rs`: adding them to a project's `.mcp.json` from its MCP tab, and
  Codex's `-c`), `mcp.rs`: the project's
  `.mcp.json` (checks, MCP Registry search, adding and removing servers), `sessions.rs`: sessions (git worktrees on a
  branch of their own, where agents work; `SessionOrigin`: who started one, `touched_at`; the sidebar's order, Inactive fold and Mine / Agents' / All filter in `lib/sessionList.ts`), `session_groups.rs`: multi-repo sessions (a worktree per repository on one
  branch in `~/ava/sessions/<project>/<session>/<repo>`, one tile, `add_session_repo`/`remove_session_repo`, the
  folder's `.mcp.json` copied in; a task's `pullRequests`, `Task::pulls()` / `pullsOfTask`), `session_links.rs`: a multi-repo session's libraries linked into the repositories that use them (`node_modules` links, editable installs in `.venv`; `lib/sessionLinks.ts`), `isolation.rs`: a session's own ports and database (`.env.ava`, env vars in
  its terminals, chats and runs), `goals.rs`: a session's goal (Claude Code's `/goal`, else AVA re-prompts at each turn's
  end), `aside.rs`: `/btw`, side questions about a session answered by a read-only run, `mcp_share.rs`: stdio MCP
  servers run once and shared between sessions over Streamable HTTP (`127.0.0.1:<port>/mcp/<token>`),
  `repo_overview.rs`: a GitHub repository's overview (README, languages, releases, contributors, commits, activity),
  `code.rs`: the Code tab (reading, writing, listing and searching files), `file_ops.rs`: the explorer's changes (new,
  rename, duplicate, paste, Trash), `lint.rs`: problems from the project's own linters (oxlint or ESLint, tsc, Ruff),
  `lint_project.rs`: the same linters over the whole open folder for the Problems view (each tool where a monorepo
  installs it, every tsconfig, files from git, a few processes at once, a cap),
  `user_settings.rs`: `settings.json` and `keybindings.json` (VS Code's format; VS Code's, Cursor's and Windsurf's
  read for import), the user's settings as files, and the Mac's fonts, `snippets.rs`: the user's and the project's
  snippets in VS Code's format (offered by `lib/snippets.ts`; Emmet is `lib/emmet.ts`, all UI), `terminal.rs`: terminals
  (a PTY per tab), `chat.rs`: chats with every agent (Claude Code's stream-json and Codex's app-server bridges, the others over ACP in `chat/acp.rs`: `opencode acp`, `kilo acp`, `cursor-agent acp`, `agy acp`, their modes and models as the composer's pickers, recorded fixtures in `chat/fixtures/`; each chat in a process group of its own, killed whole when it closes; transcripts in `chats/`, a reopened chat going on with the model, effort and mode it last ran with, `chat::last_settings`), `browser.rs`: the built-in browser (native webviews), `annotate.rs`: notes on a page's elements (picked by
  `lib/annotator.js` in the page) written as one message for an agent, `docker.rs`: Docker containers and stats,
  `discord.rs`: Discord rich presence, `commit.rs`: commit messages written by an agent (gitmoji skill) and commits,
  plus `ask`, the one-shot headless agent call, `inline_edit.rs`: Ctrl+K in the Code tab, `complete.rs`: autocomplete
  from a local Ollama model, `ai.rs`: the Code tab's AI providers (capabilities, accounts; see `docs/AI_PROVIDERS.md`),
  `cursor.rs`: Cursor through `cursor-agent`, `copilot.rs`: GitHub Copilot through its official language server (LSP
  ghost text, ACP for Ctrl+K), `ide.rs`: AVA as Claude Code's IDE (lock file in `~/.claude/ide`, WebSocket MCP:
  open file, selection, diagnostics, ⌥⌘K @-mentions, and `openDiff`: Claude's edits shown as a diff tab to accept or reject;
  the same tools for Codex and any MCP client at `127.0.0.1:9130/ide`), `imports.rs`: imports that follow moved files, `inbox.rs`: the "needs you" inbox (items derived from events, tasks and messages; snoozes and dismissals stored; a `ciInfra` item per project for pull requests red only because the CI could not run, told apart in `ci.rs`: `Check.diagnosis`, `infra_of`, GitHub annotations and GitLab `failure_reason`; Needs you / FYI tiers and levels per kind in `lib/inboxItems.ts`, settings `inbox.levels` and `inbox.countFyi`), `board.rs`: the task boards as an MCP server for agents (`127.0.0.1:9130/mcp`, every tool); `ava_mcp.rs`: the same split by concern at `127.0.0.1:9130/mcp/<slug>` (ava-board, ava-orchestrator, ava-ask, ava-memory, ava-design, ava-pages), the servers a project's add-ons give each agent AVA launches (Claude's `--mcp-config`, Codex's `-c`), `X-Ava-Servers`/`AVA_MCP_SERVERS` emptying the old `/mcp` for them, `ava_mcp_servers` shown in Settings → Agents (`components/AvaServersSettings.tsx`, browser mock `lib/avaMcp.ts`); `memory_mcp.rs`: the vault's tools `memory_list`, `memory_search`, `memory_read`, `memory_write` (paths relative to the vault, hidden folders refused); `asks/`: the agents' typed asks to the user (`ask_user`, `ask_answer`, `ask_cancel` on the boards' server; questionnaires and canvas reviews answered in the inbox; late answers typed into the asking terminal, `AVA_TERMINAL_ID`); every request to 9130 carries
  AVA's local token (`X-Ava-Token`, kept in `local-token` in the app data dir); an agent sends its project as a
  bearer token (`AVA_PROJECT_ID`, set in AVA's terminals) and writes to that board and the ones linked in Settings;
  the project's orchestrator session runs as `AVA_MEMBER_ID=orchestrator` and starts members (`start_member`, handled
  by the UI through the `member-run` event and `lib/memberRuns.ts`),
  `bots.rs`: bots (identities) and project teams of members, `org_chart.rs`: a team's org chart (`Team.chart`: node
  places, departments, reporting lines; `save_team_chart`; `OrgChart::under`; `whoami`/`list_team` reports first,
  `delegate_task`'s note outside your line; UI `lib/orgChart.ts`, `components/team/OrgChart.tsx`), `launch.rs`: how a member's agent starts (identity,
  memory folders, hooks), `events.rs`: what agents report (Claude Code hooks, Codex notify, MCP calls) and the
  members' states, `workforce.rs`: the team tools of the boards' MCP server (claim, assign, messages, handoffs),
  `design/{canvas,edit,layout,open,media,server,proxy,capture,sharpness,mcp}.rs`: the Design view, a canvas of live frames of the
  project's own app (`.ava/design/canvas.json`: model, batched changes, layout; opening a session's canvas; media;
  the dev server in a terminal tab; a local proxy that frames it and injects the frame agent; captures through the
  UI; the `design_*` MCP tools on `127.0.0.1:9130/mcp`), the frame agent that runs inside each framed page
  (`src/frameAgent`, built to `resources/frame-agent.js`), its UI in `lib/design/*` and `components/design/*`, and the
  agent skill `skills/ava-design` (3 variants per surface as real pages, picks, comments, before/after proofs); a frame marked `installed` shows its
  page as a PWA (`frameAgent/installed.ts`: display mode and safe areas; the phone's bars drawn by `AppScreen`); an element changed by hand: `StylePanel` and
  `useElementEdit`, the classes chosen by `lib/design/styling.ts`, previewed by the frame agent (`looks.ts`), found and
  written in the JSX by `design/{source,jsx}.rs` (oxc, one step of the canvas's history),
  `delegations.rs`: `delegate_task`, `list_delegations`, `cancel_delegation` on the boards' server: a child agent
  (any provider, or a member) in a session of its own with a brief (OWNS, MUST NOT TOUCH, DONE MEANS, RETURNS TO)
  that AVA checks with git and by running DONE MEANS, a review by the other model family, caps in `team.*`,
  `ava_skills.rs`: AVA's own agent skills (`skills/` at the root), installed for Claude Code and Codex,
  `runs.rs`: headless runs of the user's Claude Code (`claude -p`) or Codex (`codex exec`): stream into a record and a
  transcript (`runs/<id>.jsonl`), timeout, retries, cancel, API keys stripped so the subscription is billed,
  `automations.rs`: automations (a schedule or a board event starts a headless run; one scheduler thread, no polling),
  the vault's nightly consolidation the first built-in one; workflow rules (move, tag, assign, comment, the agent run
  optional; `answers_since()`: a forge rule answers from max(created_at, last_fired), `last_fired` also set when it is
  turned back on or given another trigger), `forge.rs`: what GitHub (`gh`) and GitLab (API, connected hosts only) say
  of a task's PR/MR after it ships (merged or closed, first tag or release holding the merge, its pipeline, deployments
  to a named environment), polled for the rules in `Data::forge`; UI `lib/workflowRules.ts` (the column templates),
  `components/BoardActionsField.tsx` (`assigneesOf(project, bots)`, `assigneeName(project, bots)`),
  `memory.rs`: the agents' shared memory, an Obsidian vault (layout from `src-tauri/vault/`, migrated from the old
  `Projects/` one; a folder per project made when it is added; notes, backup and sync on GitHub or a GitLab (glab, a self-hosted host on a port too; glab's token given to the vault's HTTPS pushes by `clone::GlabToken`, SSH refused falls back to HTTPS), what Claude Code is told; its
  indexes written by the nightly consolidation, role `curator`),
  `memory_import.rs`: moving Claude Code's auto-memory into the vault, `limit_reset.rs`: when a usage limit resets (the message's time, else the account's quota windows),
  `limit_resume.rs`: resuming a stopped agent when its limit resets (stops in `ava.json`, a wall-clock thread, the
  prompt into the same terminal, chat or run), `limits.rs`: usage limits (detection, the
  accounts to go on with, then OpenCode or Kilo on their default model when `limits.fallbackAgents` allows, the handover prompt),
  `pages.rs`: a project's Overview pages, grids of blocks from templates (Weekly, Sprint planning, Sprint review,
  Services health, Blank) kept as `.ava/pages/<slug>.yaml` or in `ava.json` without a folder, `save_from_ui` refusing to
  write over an unreadable file, `page_*` tools on ava-pages; UI `components/pages/`, `lib/pages.ts`,
  `lib/pageTemplates.ts` (the browser preview's copy of the templates), `datasources.rs`: a project's data sources
  (`Project.sources`: Prometheus, PostgreSQL, Grafana; the old single `metrics` source migrated into the list at
  load; tokens and passwords kept as the integrations' keys, tied to the source's origin; `lib/dataSources.ts` resolves
  a block's source through its page's map, `components/pages/DataSources.tsx` in Settings and from a page),
  `metrics.rs`: running a monitoring block's queries on its source (`metrics_query`: series, or tables of rows;
  `window(secs)` keeps a range between a minute and 400 days; long tables made wide, empty buckets filled),
  `metrics_sql.rs`: PostgreSQL through tokio-postgres and rustls (Grafana's `$__` macros, a read-only transaction,
  `statement_timeout`, a row cap, a pool per source closed when idle), `grafana_proxy.rs`: a Grafana source
  (`/api/datasources`, `/api/ds/query` with raw targets, frames as tables), `metrics_vars.rs`: a page's variables
  (`$var`, `${var:sqlstring|csv|regex…}`, `[[var]]` put into queries, SQL-safe quoting; pickers at the page's top in
  `components/pages/Monitoring.tsx`, `lib/pageVariables.ts`), for the pages' monitoring blocks (time series, stat,
  gauge, table: `components/pages/MetricBlocks.tsx`, `MetricSettings.tsx`, `QueryEditor.tsx`, `lib/metrics.ts`; the
  demo's PostgreSQL in `lib/sampleSql.ts`), `grafana.rs`: a Grafana dashboard's JSON imported as a page's YAML (each
  data source mapped once to a project's source, kept on the page; variables, rows, units, thresholds, overrides by
  name; importing it again updates its page) and a page's monitoring blocks exported as YAML
  (`components/pages/GrafanaImport.tsx`; `grafana_v2.rs`: Grafana 12/13's dashboard resources, V2 included, as the
  classic JSON, `lib/grafanaV2.ts` its twin; `lib/grafanaImport.ts` its port for dev:web, held to Rust's answers in
  `fixtures/grafana/imports.expected.json`; `monitoring_stack.rs`: ignored tests against the Docker stack of
  `fixtures/monitoring`, `pnpm monitoring:stack up`; a page's grid of 6, 12 or 24 columns in `lib/pageGrid.ts`),
  `profile.rs`: the user's page opened from the avatar (its saved layout of blocks, Home's dashboard layout, and the GitHub account read in one
  GraphQL query: bio, status, contributions, pinned and active repositories, languages, organizations),
  `home_chat.rs`: Home's chat, the conversations with the lead (the user's own agent, any of them, across every
  project, `chat.rs` without a project, `X-AVA-Member: lead` on the boards), `stt.rs`: dictation
  (whisper.cpp through Homebrew, models in the app data dir), `format.rs`: Format Document with the project's own formatter, `scm.rs`: the Source control view (stage,
  discard, diffs, commit, branches, sync), `lsp.rs`: language servers for the Code tab (relayed to `lib/lsp.ts`), `lsp_servers.rs`: which server serves
  a language and installing a missing one into the app data's `servers/`, `lsp_edits.rs`: a server's edits to files no
  editor holds,
  `scm_hunks.rs`: staging or unstaging a hunk or selected lines (a patch through `git apply --cached`),
  `scm_history.rs`: a file's Timeline, blame, the commit graph and a commit's files (cached per HEAD),
  `dap.rs`: the debugger, a Debug Adapter Protocol client (stdio or TCP, the handshake, `runInTerminal`, js-debug's
  child sessions through `startDebugging`; events to `lib/debug.ts` through a Channel), `dap_config.rs`: its
  configurations (`.vscode/launch.json` as JSONC, `${…}` variables, generated ones, CodeLLDB's `cargo`, a mappable
  `preLaunchTask`) and the breakpoints in `ava.json`, `dap_adapters.rs`: js-debug, CodeLLDB and debugpy installed on
  demand into `servers/`, `dap_attach.rs`: attaching (the user's processes for `${command:pickProcess}`, a Node
  process given by id opened with SIGUSR1), `dap_task.rs`: a `preLaunchTask` that runs on (tasks.json `isBackground`,
  ready by its `endsPattern`), `test_debug.rs`: the launch configuration that debugs one test, `dap_real.rs`: tests
  against the real adapters (ignored), `editorconfig.rs`: `.editorconfig` for a file, `testing.rs`: the Tests view (Vitest, Jest, pytest and cargo test
  found, listed, run and stopped), `themes.rs`: VS Code colour themes (installed ones listed, imported into `themes/`), `watch.rs`: the open folder's changes on disk, `wsl.rs`: Windows, where AVA runs its tools in WSL (`wsl/server.rs`, `process.rs`, `pty.rs`: AVA's server in the distro, `apps/wsl-server`, built for Linux into the app by `build.rs` with `pnpm build:wsl-server`, running programs, terminals in Linux ptys and carrying AVA's ports to `127.0.0.1` there so Windows never listens on WSL's network; a `wsl.exe` each when it cannot run; the `Command`
  every module spawns with, path translation between `\\wsl.localhost\...` and Linux), `scripts.rs`: the Run view (package.json scripts, Cargo, Makefile, justfile, Deno, `.vscode/tasks.json`), `updates.rs`: AVA's own updates (stable or experimental
  channel) and its GitHub releases as patch notes), `companion.rs`: the companion (AVA: the app icon's or one of its own,
  the desktop window it roams, time spent with it), `popout.rs`: pop-out windows (a session or a chat in a window of its
  own, attached to the same PTYs and chat processes), `subagents.rs`: the subagents a session's agent launched, read
  from Claude Code's and Codex's transcripts and watched. Every agent has an AVA too: a bot's `ava` recipe, or one its id
  gives it (`seededAva`); `components/ava/` draws them (`AvaPet`, the animated `AvaRig`, `lib/avaState.ts` for its states).
  Team's Room (`components/room/`, three.js, its own chunk) shows a project's agents' AVAs in a 3D office, in the room
  that matches their last event (`lib/room.ts`).
- GitHub and GitLab accounts in one shape, and the primary one (settings.json `accounts.primary`): `lib/accounts.ts`,
  `lib/useAccounts.ts`; the forge's words (pull/merge request, organization/group) in `lib/forge.ts`.
- Commands and shortcuts live in one table, `lib/commands.ts` (⌘K palette, keybindings, the editor's commands too:
  `lib/editorCommands.ts` runs them, `lib/when.ts` reads `when` clauses, `lib/vscodeKeymap.ts` maps VS Code's ids); appearance (themes, fonts,
  zoom) in `lib/appearance.ts`, read from `settings.json`; file icons from Material Icon Theme in `lib/fileIcons.ts`.
- `PRODUCT.md`: what the product is and what the MVP covers. Read it before proposing a feature.
- `docs/HANDOFF.md`: current state and next ideas. Read it first when you pick up the work.
- `DESIGN.md`: the visual direction (glass over a calm graphite canvas, lit by the project). Read it before touching the UI.
- `packages/theme/theme.css`: colour tokens, light and dark; `kit.css`: glass, squircle, press and motion utilities.
- `packages/ui` (`@ava/ui`): the components the desktop app and the sync server's console share (buttons, plates,
  agent marks, bot faces, status icons, skeletons).
- `apps/sync-server` (`ava-sync`): the shared boards' server; `apps/console`: its admin console (React), built into it.
- `pnpm dev:web`: the UI alone in a browser, on an in-memory sample backend (`lib/browserBackend.ts`), for fast UI
  iteration without rebuilding Rust.
  Its data are the demo projects of `lib/sampleData.ts` (Halden, a made-up company): keep them believable, they are
  what the README and the website show. A terminal there plays a recorded agent session (`lib/demoTerminal.ts`).
- `apps/showcase`: the README's and the website's media. `pnpm --filter @ava/showcase capture` screenshots and records
  the demo projects (Playwright), `render` edits them with Remotion into `docs/media`, `preview` serves the website and
  the README at http://localhost:4321 to review them before they reach main.
- Commands: root `package.json` scripts; Rust: `cargo clippy --workspace -- -D warnings`, `cargo test --workspace`.
- Agent skills are not committed: after cloning, `npx skills install` restores them from `skills-lock.json`.

## Rules

- Data lives in one JSON file in the app data dir (`ava.json`). New fields get `#[serde(default)]` so old files load.
- The Rust backend owns the data; the UI never writes files itself. `ava.json` holds no token: GitHub calls take one
  from `gh auth token` each time, and integrations' keys live in the macOS keychain (`integrations/`).
- Preferences go in `settings.json` (`setSetting`/`useSettingValue` in `lib/appearance.ts`, starter keys in
  `user_settings.rs`), a project's overrides of them in `Project.settings`; `ava.json` holds data, not preferences;
  localStorage only what may be lost without anyone minding (view state, sizes, caches as `lib/cache.ts`).
- Every multi-line text field is a `MarkdownEditor` (Tiptap), stored as Markdown. No `<textarea>`.
  A note of the vault opens in `NoteEditor`, which keeps its YAML properties out of the editor.
- Visual identity follows `DESIGN.md`; colours come from the tokens in `packages/theme/theme.css`.
- English for code, comments, docs and commits. Commits follow the `gitmoji` skill.
- Done means `pnpm format:check`, `pnpm lint`, `pnpm check-types`, `pnpm test:ui` (vitest, `src/**/*.test.ts`), clippy
  and `cargo test` all pass.
