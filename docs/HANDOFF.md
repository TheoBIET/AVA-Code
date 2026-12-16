# Handoff

## State

### Latest (December 2026)

- Monitoring, finished against a real Grafana (2026-12-16, task/monitoring-finish, AVA-552): a test stack in Docker
  (`fixtures/monitoring`, `pnpm monitoring:stack up|seed|down`: Grafana OSS 13 provisioned with a PostgreSQL data
  source of the user's uid and a Prometheus one, the user's dashboard rebuilt with a Prometheus row, a PostgreSQL of
  their table shapes seeded relative to now with read-only roles, Prometheus scraping itself, node-exporter and
  Grafana; Admin and Viewer service-account tokens made by the script into `.stack.env`). The ignored tests of
  `monitoring_stack.rs` (`cargo test -- --ignored monitoring_stack`) test each source, import the dashboard exported
  from Grafana's API through Grafana (both tokens) and directly, and read every panel both ways with the same series
  and columns. `$__from`/`$__to` filled everywhere (ms, `:date`, `:date:iso`, `:date:seconds`, moment formats, in UTC;
  through Grafana only those, its server fills the rest), `$__timeFrom`/`$__timeTo` without parentheses. Imports pick
  a grid of 6, 12 or 24 columns that every panel's edges fall on (`grafana::grid_of`; a page's `columns` takes 12 and
  24, `lib/pageGrid.ts` shows a fine grid whole while six coarse columns fit, else scaled to columns it divides into).
  dev:web's import is `lib/grafanaImport.ts`, a port of `grafana.rs` held to the same answers
  (`fixtures/grafana/import-cases.json` → `imports.expected.json`, written by `AVA_BLESS=1 cargo test
  imports_as_the_goldens_say`, checked by `grafanaImport.test.ts`). A section title opening a page takes only its
  text's height. Review: Grafana 13's Export › Export as JSON gives a V2 resource by default (the classic model is
  under Advanced options), which the import refused ("it has no panels"); `grafana_v2.rs` (and `lib/grafanaV2.ts`)
  turn V2 resources (grid, rows, tabs, auto grid layouts; `DataQuery` targets; `QueryVariable`…) and V1 ones into the
  classic JSON first, checked against the stack's own V2 export (same page as the classic one, live in the ignored
  stack test too). dev:web's SQL answers read the outer `SELECT` of a `WITH`, months, missions, chains, `a || ' / ' ||
  b` and `startedAt` as such. Not done: Grafana 12.0's v2alpha1 `GridLayoutRow` rows not converted, no note when a
  panel of an unknown layout kind is dropped, the V2 file's import through a Grafana source not in the live stack test.
  Shipped in 0.7.1-exp.5.
- Forge finish (2026-12-16, task/forge-finish, AVA-548): the inbox's "CI could not run" item and a multi-repo
  session's rows say the forge's words (`!7`, "2 merge requests", "1 pull request and 1 merge request"); Services
  blocks, automation variables and the board's tool descriptions say "pull or merge request"; Home's account blocks
  without an account open Settings › GitHub & GitLab; the vault backup works on a self-hosted GitLab, a port included,
  tried against GitLab CE in Docker (details in the GitLab entry below). Not done: the Back up button not clicked in
  the running app (the backend was driven directly), a self-hosted GitLab on HTTPS with a self-signed certificate
  untried, any failed SSH push (even a rejected one) switches the vault's `origin` to HTTPS before retrying.
- OpenCode and Kilo finished (2026-12-16, task/agents-finish, AVA-551): a chat opened again goes on with the model,
  effort and mode it last ran with (`ChatEvent::Settings` kept in its transcript each time one changes, read by
  `chat::last_settings` when the composer picked none; ACP's `models` event carries the model it runs); OpenCode's and
  Kilo's usage and cost in the Usage view (`usage.rs`: their database through `<cli> db … --format json`, re-read when
  the `.db`/`-wal` change, at the cost they recorded; OpenCode and Kilo series show once they have work), no quota ring
  for them (neither CLI exposes a limit; Kilo's balance stays where it was); Settings → Agents → Usage limits: "Go on
  with OpenCode/Kilo" (`limits.fallbackAgents`), offered after the accounts with a known quota, on the runtime's default
  model (`Fallback.model`, runs and handovers); "Background runs", automations and delegations' texts name every
  runtime, `MemberRun.delegation.agent` is any `AgentKind`. The Sessions view's external Open OpenCode/Kilo starts as
  AVA's terminals do (`agents::open_for_project`: `agent_command_as`'s env and config written into the `.command`
  script, the session's ports, `--prompt`). OpenCode's instruction files are one per project, member and seat
  (`<project>.<member>.<seat>.md`), those of deleted projects and the old text-named ones (a week old) taken out once
  per launch of AVA. Kilo's project provider: `agent_models` ran `<cli> models` outside any project, so a project's
  `kilo.json`/`opencode.json` providers never showed in the pickers (now listed in the project's folder: project
  settings, members, automations), and a session's worktree lacked an untracked one (copied now, with `.mcp.json`);
  Kilo still skips a project `kilo.json` that reads `{env:…}`, said where the model is picked. Tried for real: the
  OpenCode 1.19 and Kilo 7.8 TUIs in a PTY against a fake OpenAI-compatible server with `bash: ask`: `waiting` was
  posted with an empty message and stayed until idle; the plugin now says what is asked (`bash: touch …`) and posts the
  tool again when the permission is answered. Not done: no limits for OpenCode/Kilo (none exposed), `opencode stats`
  unused (the database has more), the external launch of Claude Code and Codex still bare. Review: the configured
  Claude Code/Codex permission mode no longer wins over the mode a reopened conversation last ran with (`defaultMode`
  apart from the chat's pick); no `<cli> db` started each minute when the CLI has no database yet; the `.command`
  scripts (they now hold OpenCode's environment, integration keys included) are created private and swept when
  Terminal never ran them. The waiting fix was tried again on both TUIs and holds. Shipped in 0.7.1-exp.2 (0.7.0
  being stable, experimental builds now count from 0.7.1-exp.N), on Windows in 0.7.1-exp.3 (`usage.rs` gave WSL's
  `Command` a `std::process::Stdio`).
- Monitoring data sources (2026-12-16, task/monitoring-sources, AVA-552): several sources per project (`datasources.rs`:
  Prometheus, PostgreSQL read directly through `metrics_sql.rs`, a Grafana instance through `grafana_proxy.rs`), the old
  single source migrated; SQL with Grafana's macros, page variables with pickers, a page-wide range and refresh, imports
  that map each data source once and update their page, tighter page margins. Halden's demo has an Orders page on its
  PostgreSQL. Not done: MySQL and other SQL dialects directly (through a Grafana source only), ad hoc filters,
  `byRegexp`/`byType` overrides and transformations (noted at import), variables chained more than by re-reading, a
  real Grafana tried from the app (the ignored `reads_a_real_postgres` test ran against Docker). Review: only a
  statement that reads runs on PostgreSQL (`metrics_sql::check_reads`: a read-only transaction still let `COPY … TO
  PROGRAM` run as a superuser; Test warns of a superuser sign-in), a single SQL value's quotes doubled as Grafana does,
  a Viewer's Grafana token lists data sources from `/api/frontend/settings`; the ignored
  `runs_the_users_panels_on_a_real_postgres` runs every panel of the user's dashboard on a database shaped as theirs.
  Still not done then (done since, above): `$__from`/`$__to`, uneven stats, dev:web's simplified import. A function in
  the database that writes can still be called by a read: a read-only role is the real guard. Shipped in
  0.7.0-exp.36.
- Every agent in the chats (2026-12-16, task/agent-runtimes, AVA-551 step 2): Home's chat and the project chats run
  any agent. Claude Code and Codex keep their bridges; OpenCode, Kilo, Cursor and Antigravity speak ACP (`<cli> acp`,
  `chat/acp.rs`, `AgentKind::chat_protocol`): streamed text and thoughts, tool calls, permission cards (the agent's
  options, "always" when offered), cancel (`session/cancel`, open permissions answered cancelled), resume
  (`session/resume`, else `session/load` with the replay ignored), the session's models, modes and thought level as
  the composer's pickers (`configOptions`, or Cursor's older `models`/`modes`; a model filter past 12), the agent's
  commands, usage and cost. OpenCode/Kilo get AVA's MCP servers and rules through their config (step 1); Cursor and
  Antigravity get AVA's servers as ACP `mcpServers` and AVA's rules (the lead's role in Home) before the first
  message, having no system prompt. A chat starts on `agents.<kind>.model`. Tried for real: OpenCode 1.19 and Kilo 7.8
  over ACP on free models (prompt, tools, permission, cancel, resume, load), a custom OpenAI-compatible provider
  through ACP end to end (key from `{env:…}`, listed in the picker), `cursor-agent acp` up to `session/new` and a mode
  change (no prompt: it bills the user). Not done: Antigravity's `agy acp` untried (not installed); only Claude Code
  and Codex switch a conversation between chat and terminal, and only theirs show subagents; usage limits of the ACP
  agents are not read; the browser preview's Home chat on OpenCode plays the recorded demo. A chat runs in a process
  group of its own (`process_group(0)`, `taskkill /T` on Windows) and closing it kills the group: Kilo's node launcher
  and Cursor's `worker-server` were left running otherwise. Also not done: a reopened conversation goes back to
  `agents.<kind>.model` rather than its last model; Kilo skips a project `kilo.json` that uses `{env:…}` (its own
  rule: internal providers go in `~/.config/kilo/kilo.jsonc` or `kilo auth`); Cursor's ACP chat never sent a prompt
  (billing); the showcase video not rendered again. Shipped in 0.7.0-exp.34.
- Clone on a self-hosted GitLab (2026-12-16, 0.7.0-exp.33, AVA-550): `clone.rs` tries glab over SSH (when its
  `git_protocol` for the host says so), then HTTPS with glab's token through a one-command credential helper
  (`-c credential.helper=`, env `AVA_GIT_TOKEN`, answered for `AVA_GIT_HOST` only); without a login, the remote then
  HTTPS. glab's config read with ports in keys, `api_host`, `api_protocol`, `git_protocol` (`gitlab::match_host`,
  `match_host_loosely` for clones only). The error lists each command, git's stderr and hints; `CloneFailures`
  (RepoTools) shows it with Copy and Retry. User's original error unknown: waiting for their pasted report.
- OpenCode and Kilo as runtimes (2026-12-16, task/agent-runtimes, AVA-551 step 1): `AgentKind::Opencode` (detected in
  `~/.opencode/bin` too, its mark and `--ava-agent-opencode` tint); OpenCode and Kilo open in sessions (Settings → Agents →
  Default agent), run headless (`run --format json`: runs, automations, delegations as `opencode:<provider/model>`,
  `/btw`, `ask`), and run team members. `opencode/` gives them AVA's MCP servers, the project's `.mcp.json` ones, the
  identity/rules as `instructions`, memory folders as allowed outside folders and an events plugin, all through
  `OPENCODE_CONFIG_CONTENT`/`KILO_CONFIG_CONTENT` (the user's `opencode.json`, internal providers included, stays theirs).
  Settings → Agents → Team runtime (`agents.defaultRuntime`, a project can override) and a default model per runtime
  (`agents.<kind>.model`, picked from `<cli> models` or typed). Tried for real: `run --format json` on OpenCode and Kilo,
  a custom OpenAI-compatible provider declared in the config content end to end, the plugin's events, `debug config` with
  AVA's config. A read-only run (`/btw`, `ask`, reviews) is `--agent plan` with the shell and edits denied in the config
  (OpenCode's `plan` alone runs any command); OpenCode's and Kilo's delegations are reviewed by the same CLI and model,
  not by Claude, so a diff made on an internal LLM stays there; their sessions never take Codex's approval setting
  (`--auto` only for a member on full autonomy). Not done: Home's and the project chats on OpenCode/Kilo (step 2, ACP); usage, costs and limits of
  OpenCode/Kilo (none shown); no fallback to OpenCode/Kilo after a usage limit; the plugin's `waiting` is OpenCode's
  permission/question events, not tried in the TUI with a real permission prompt.
  Also not done: the Sessions view's external "Open OpenCode" starts the bare CLI; a Kilo provider in a project's
  `kilo.json` not picked up in testing; `opencode/instructions/` in app data never cleaned up. Shipped in 0.7.0-exp.30.
- GitHub and GitLab side by side (2026-12-16, branch `task/forge-parity`): one accounts layer (`lib/accounts.ts`,
  `lib/useAccounts.ts`: GitHub through gh, each GitLab host through glab) and a primary account (settings.json
  `accounts.primary`, `github` or `gitlab:<host>`; Settings › GitHub & GitLab, "Make primary"). The sidebar's foot,
  `you` on the boards, Home's account blocks, the Profile page, the sync server's sign-in and the vault's backup
  (`vault_publish` with `gitlabHost`: the project made through `glab api`, `origin` from glab's `git_protocol`) follow
  it; the repository picker lists every account, the primary first; the words follow the forge (`lib/forge.ts`:
  pull/merge request, organization/group, `!17` for a merge request). dev:web: `?accounts=gitlab|github|both|none`.
  Committers ("From GitHub"), "New GitHub issues", GitHub Pages and following an organization's new repositories stay
  GitHub-only, labelled so. Finished (2026-12-16, task/forge-finish): the "CI could not run" inbox item says the
  forge's words (`!7`, "2 merge requests", "1 pull request and 1 merge request"); Home's account blocks without an
  account open Settings › GitHub & GitLab; a multi-repo session's rows show `!n` for an MR. Tried against a real
  GitLab CE 18 in Docker (`gitlab/gitlab-ce`, `external_url http://localhost:8929`, SSH on 2224, glab 1.140 signed in
  with a PAT through `GLAB_CONFIG_DIR`): the vault backup and a self-hosted clone, with glab's `git_protocol` at
  `https`, at `ssh` with no key on the account (refused, then HTTPS with the token) and at `ssh` with one. What broke
  and is fixed: `glab api --hostname localhost:8929` is "an invalid hostname" (`GITLAB_HOST` alone now); the vault's
  push over HTTPS had no credentials (`clone::GlabToken` gives glab's token to that one git command, for the vault's
  `origin` on a host glab knows by its own key, also for each Sync); SSH refused falls back to HTTPS as a clone does; a
  second Back up after a failed push takes the project already made; GitLab's error read from its JSON. glab 1.140
  keeps a new login in the keychain and has no `auth token`: AVA's `config get token` fallback reads it. Ignored tests:
  `clones_a_private_project_from_a_live_self_hosted_gitlab`, `backs_the_vault_up_on_a_live_gitlab` (`AVA_TEST_GITLAB_HOST`,
  `gitlab::live`); CE boots in about 4 minutes with 12 GB for Docker, and refuses a common root password.
- Workflow rules (2026-12-16, 0.7.0-exp.27): automations that move a task to a column, tag, assign or comment, the
  agent run optional, on board events, CI failing or "When the code ships" (PR/MR merged or closed, first tag or release
  holding the merge, its pipeline, a deployment to a named environment) (`automations.rs`, `forge.rs`,
  `lib/workflowRules.ts`, templates for the board's own columns in the new-automation dialog). Not done: two teammates
  with the same rule both apply it; no "Check now" nor last forge state in the UI; a reopened PR is not followed; GitHub
  pipelines are Actions runs only; not tried against a live repository.
- Monitoring blocks (2026-12-16, 0.7.0-exp.27): a project's metrics source (Settings › the project › Metrics source,
  `metrics.rs`), time series, stat, gauge and table blocks with PromQL queries on Overview pages, a Grafana dashboard
  imported as a page (`grafana.rs`, `GrafanaImport.tsx`) and the blocks exported as YAML. Not done: `$__from`/`$__to`,
  variable dropdowns, a page-wide time picker, heatmaps and logs (notes instead), export to Grafana JSON; not tried
  against a real Prometheus from the app.
- Sub-tasks on the board (2026-12-16, 0.7.0-exp.27): Hidden / Own cards / Nested per view, a focus on one or several
  parents (card menu, Filter → Parent, saved in views, new tasks start as the parent's sub-task), the list's three modes
  too (`components/TaskBoard.tsx`, `TaskList.tsx`, `lib/boardTasks.ts`, `useTaskMenu({ focus })`). Not done: reordering
  nested lines, remembering which cards are open; the WIP count ignores sub-tasks.
- AVA's MCP servers by concern (2026-12-16, 0.7.0-exp.26): `ava_mcp.rs` serves ava-board, ava-orchestrator, ava-ask,
  ava-memory (`memory_mcp.rs`: vault tools), ava-design and ava-pages at `127.0.0.1:9130/mcp/<slug>`; `/mcp` still has
  every tool. Each launch (terminal, chat, run, member, delegation, Home's lead) gets its project's servers on the
  command line (Claude `--mcp-config`, Codex `-c`); user-scope ava-boards is emptied for them (`X-Ava-Servers`) or turned
  off (Codex). Settings → Agents → "AVA's servers for agents". Not done: tool names changed so "always allow" is asked
  again; memory tools not limited to a member's folders; the lead gets every server (Home's add-ons in localStorage).
- Inbox tiers and CI that could not run (2026-12-16, 0.7.0-exp.26): Needs you / FYI tiers, filter chips by kind, levels
  per kind in Settings › Sessions › Inbox (`lib/inboxItems.ts`); `ci.rs` diagnoses failures (GitHub annotations, GitLab
  `failure_reason` read in `gitlab_mr::checks_of`) and `inbox.rs` makes one `ciInfra` item per project; such PRs get no
  Fix it nor "When CI fails" run. Not done: re-run or billing actions on the item, Fix it on a GitLab MR without its log.
- Pull request review in AVA (2026-12-16, 0.7.0-exp.26): the dialog's Files (diffs, threads, Send to agent), Commits,
  Pipelines/Checks tabs and a merge panel (method, message, delete the PR's own branch) for GitHub and GitLab
  (`pull_review.rs`, `pull_pipelines.rs`, `gitlab_review.rs`). Not done: several PRs of a multi-repo session side by side
  (AVA-532), GitHub Enterprise, ranged or batched comments, thread pagination; not tried on a real host.
- Sprints (2026-12-16, 0.7.0-exp.26): optional per project (Settings → Project → Sprints), the Sprint view (committed vs
  completed, capacity, burndown, velocity), planning from cards, list, task modal and MCP (`sprints.rs`,
  `lib/sprints.ts`); capacity stays on each Mac on shared boards. Not done: agents creating or closing sprints, group by
  sprint, sprints in the sync console.
- Overview pages (2026-12-16, 0.7.0-exp.26): tabs on a project's Overview, pages of blocks from templates, kept in
  `.ava/pages/` (`pages.rs`, `components/pages/`); agents use `page_*` on ava-pages. Status options follow the project's
  own columns. Not done: reordering tabs, watching `.ava/pages/`, moving ava.json pages when a folder appears.
- Sidebar sessions (2026-12-16, 0.7.0-exp.26): active first, then recent, "Inactive (n)" folded; who started a session
  (`SessionOrigin`), a robot mark and a Mine / Agents' / All filter (`lib/sessionList.ts`). Not done: the full Sessions
  view does not sort, fold or filter.
- Project properties (2026-12-16, 0.7.0-exp.25): a project's own single and multi-selects on tasks and services
  (`properties.rs`, `lib/properties.ts`), edited in Settings → Project → Properties; a task shows its own values and,
  read-only, "<Property> (via services)"; service chips on the Overview; board filters, group-by and saved views on both,
  dropping a card in a lane sets the option. MCP: `properties` on `create_task`/`update_task`/`list_tasks`
  (`propertiesViaServices`), `list_properties`. Shared boards carry definitions and task values; values a teammate's
  change left behind no longer block edits (`properties::checked_over`); empty `properties` is no change in `sync.rs`'s
  diff. Not done: text/number/date properties and a table view, MCP editing of definitions or service values, property
  columns in the list view, per-property merge of synced definitions, a multi-valued task grouped under each option.
- Add-ons (2026-12-16, 0.7.0-exp.25): core views (Overview, Inbox, Tasks, Code, Team) and add-ons (Releases, Memory,
  Automations, Skills & MCP, Design, Railway, Cloudflare, a new Docker view) from a gallery behind the Views header's +;
  `Project.addons` (`projects::save_addons`, `set_project_addons`), new projects start with core views only, older ones
  keep theirs. Home: Team, Automations and Memory are add-ons (localStorage). Switching to a project without the open
  add-on lands on Overview (`lib/viewLayout.ts` `landingView`, `projectTabs.ts` `landingTab`). Not done: third-party
  add-ons, a + on the folded rail.
- Multi-repo sessions, phase 2 (2026-12-16, 0.7.0-exp.25): a library in the session is linked into its consumers while
  the session lives (`session_links.rs`, `lib/sessionLinks.ts`): `node_modules/<pkg>` links (npm, pnpm, Yarn
  node_modules, Bun; the consumer's copy kept in `node_modules/.ava-links`), an editable install in the consumer's
  `.venv` (uv, else pip; the previous version put back); Yarn PnP not linked, with the command to try. The tile shows
  the links; the session folder's `AGENTS.md`/`CLAUDE.md` tell the agent. Not done: Windows, Python environments outside
  the consumer (Poetry), uv workspace members, phase 3 (CI template ref, release order), links in the grid look.
- GitLab level with GitHub, part 2 (2026-12-16, 0.7.0-exp.25): merge requests wherever pull requests are
  (`gitlab_mr.rs`): task links, cards, tiles, the pull request dialog (approvals, jobs, approve, merge, merge train,
  merge when the pipeline succeeds), the CI loop on MR pipelines, assignees; a GitLab-only Profile
  (`gitlab_profile.rs`); the sync server signs in with GitLab (device flow, self-hosted, allowlist `user@host` and
  `group:path`). A token goes only to gitlab.com, glab's hosts or `GITLAB_HOST` (`gitlab::may_send_token`). Not done:
  tried against a real GitLab, bridge and trigger jobs, GitHub Enterprise PRs in the dialog and the CI loop.
- Code tab: snippets, Emmet, large files (2026-12-15, branch `task/editor-write`; tried in the browser preview only).
  Snippets: `snippets.rs` reads VS Code's format (user's `snippets/` beside settings.json, the project's
  `.vscode/*.code-snippets`); `lib/snippetSyntax.ts` expands VS Code's syntax (tab stops, defaults, choices start on
  their first value, nested placeholders flattened into the outer one, variables with transforms, escapes) and
  `templateOf` hands it to CodeMirror's `snippet()` with braces and new lines marked (`unmarked` puts them back as the
  change is made, `lib/snippetApply.ts`). `lib/snippets.ts` is the completion source (by language id, also inside a
  Vue/HTML file's `<script>`/`<style>`), read again on focus and when a `.code-snippets` file changes; read errors are a
  toast and a line in Settings › Editor › Snippets (open file, import from VS Code/Cursor/Windsurf, says how many
  files). `$TM_SELECTED_TEXT` works by typing the prefix over a selection (`overtyped`). Palette: "Edit snippets".
  Emmet: `lib/emmet.ts` (package loaded lazily, its own 72 KB chunk), `lib/codeContext.ts` finds markup/declaration
  context from the text (no parser for Svelte, and half-typed abbreviations confuse parsers); in JSX only among
  children or first in `return (`; a lone tag or a CSS property prefix is offered in a last section, after real
  completions. Tab takes a snippet/Emmet item ahead of ghost text (`lib/editorCompletions.ts`); `emmet.enabled`.
  Large files (`lib/largeFile.ts`): over 4 MB or a line over 50 000 characters, the file opens plain (no language,
  LSP, ghost text, git gutter, blame, linters, indent guides, Markdown preview, conflicts count) and the path row says
  so. Its text leaves CodeMirror only after 1 s without typing (`editLater`/`settle`, also on blur, save, format,
  closing); `read_file` takes the stamp the editor has and sends nothing when the file did not move (focus no longer
  re-sends 30 MB); unsaved text kept in localStorage is capped at 1 M characters for all files together.
  Measured in WebKit on a production build (30 MB file, load average ~100): per-key median 84 ms → 16-22 ms, max
  138-229 → 44-55 ms; window focus stall 40-60 ms → none. Not measured: the Tauri IPC itself, a 50 MB file.
  Not tried: snippets/Emmet with a real language server's list, `$CLIPBOARD` permission prompt in WKWebView.

- Code tab, three VS Code habits (2026-12-15, branch `task/editor-diff`). **Side-by-side diffs**: Git's diffs
  (working tree, staged, a commit) show in `@codemirror/merge`'s `MergeView` (`SideBySideDiff.tsx`, chosen by
  `DiffPane.tsx`), side by side by default as in VS Code (`diffEditor.renderSideBySide`, Settings → Editor → Git in the
  editor, palette "Toggle side-by-side diffs", VS Code's `toggle.diff.renderSideBySide`), inline below 680 px of pane
  (`lib/diffLayout.ts`). The right side is the working tree's buffer, editable, ⌘S saves; Stage/Revert or Unstage per
  change stand in the middle gutter; "Stage selected lines" reads the right side; unchanged lines are folded (click a
  fold, or the header's button to show them all); git moving updates both sides in place (cursor and scroll stay).
  **Compare two files**: explorer menu "Select for compare" then "Compare with <file>", or "Compare the two files" with
  exactly two selected (`compareMenu.ts`); palette "Compare the open file with…" (`ComparePicker.tsx`). A `compare:` tab
  (`CompareBody.tsx`), the right file editable and saved with ⌘S. **Problems**: `lint_project.rs` runs `lint.rs`'s
  linters over the open folder (oxlint or ESLint per package or at the root, `tsc` per tsconfig following
  `references`, incremental with a build-info file in the temp dir, Ruff; files from `git ls-files`; 3 processes at
  once; 1000 problems, errors first, the total said; one run per folder at a time). The Problems view (explorer tab,
  ⇧⌘M from anywhere, VS Code's `workbench.actions.view.problems`) groups by file, filters by text and severity, goes to
  the place, re-runs 1.5 s after saves only while shown, and merges language servers' published diagnostics
  (`lib/lspProblems.ts`; an open TypeScript file's types come from its server, not twice). The editor's own list of the
  file's problems stays in the palette and behind the status bar's counts. Not tried: Ruff for real (not installed on
  this Mac), ESLint for real, a repository with several language servers at once, the desktop app (only the browser
  preview and `lint_project` run from a Rust test).
- Resume when a usage limit resets (2026-12-15). `limit_reset.rs` reads the reset from the agent's message (pure, jiff
  for the named time zone): Claude's "resets 3pm (Europe/Paris)", "resets Dec 18, 9am", "resets Thu 9am", Codex's "try
  again at 3:45 PM", "try again at Dec 18th, 2026 3:45 PM", "try again in 2 hours 3 minutes", headless Claude's
  `…|<epoch>`; a clock time already past (by more than 10 min) is tomorrow's; a zone cut by the terminal's width falls
  back on the Mac's. With no time in the message, the account's quota windows (`agents::account_quota`, quota.rs or
  Codex's logs) say it: the window named (weekly, 5-hour/session), else the last full one, else one ≥ 90 %.
  `limit_resume.rs` keeps every stop it can resume in `ava.json` (`limit_stops`): its seat (a terminal by its
  `AVA_TERMINAL_ID` tag and conversation, a chat by its id and conversation, a headless run by its spec), and
  Offered → Waiting → Sent. The user picks "Resume when it resets" on the terminal's or chat's banner, the session's
  menu (sidebar), the inbox item's Continue menu or the card's Continue menu; then "Resumes at 15:00" with Cancel shows in
  the same places (`lib/limitResume.ts`, `withStops` in `lib/limitState.ts`). `limits.resumeAutomatically` (off by
  default, Settings › Sessions › Usage limits) waits for every stop. One thread reads the wall clock every 10 s while
  something waits (no long timer: sleep and restarts are fine); 2 min after the reset it claims the stop in the store
  (never twice), checks the quota still is not full (else waits for that reset), and sends one line: pasted into the
  same PTY (Escape first for Claude, to close its limit menu; `Terminals::prompt`) or `chat_send` in the same chat. A
  terminal or chat gone (AVA restarted) → `limit-reopen` → the page takes `limit_take_reopens` and opens the
  conversation again through the resume path of `lib/resume.ts` (`--resume <id>` / `codex resume <id>`, the same chat
  id), as the member and on the account it ran on; no conversation known → a handover prompt in a new one. Never sent
  when the user typed in it since the choice (the PTY's last input, the chat's last message), its hooks reported work
  (anything but idle/waiting), its folder had a prompt or start while its seat was gone, or the reset was missed by a
  day. The same limit said again after the prompt (scanner reset so it is seen) keeps the choice, up to 3 tries; a
  later reset (weekly behind 5-hour) is a new wait; the same words redrawn after the reset (scrollback) are ignored. A
  handover (Continue on…) cancels it. Goals do not re-prompt a turn that just ended on a limit. Headless runs and
  automations: `RunSpec.resumeOnReset` ("Resume when the limit resets" in the automation dialog), used when no fallback
  took over: the run starts again in the same folder with the retry note; any later run there (or of the automation)
  replaces it. Chats now detect limits too (a turn's error, or a one-line limit message before the turn ends); a Codex
  chat's message records a `prompt` event (it has no hooks). The terminal scanner joins a message wrapped over the next
  two lines when the time is on them. Tested: parsing (time zones, DST, past times, dates, durations), the decisions
  with a fake clock (sent once, not when typed/worked/replaced, waits again, redraws, restart, every agent of a
  folder), persistence. Not tried in the real app against a real limit (no quota burnt): the paste into Claude Code's
  limit menu (Escape then paste) and Codex's prompt are the parts most worth a look.
- Pop-out windows follow their session (2026-12-15). `components/usePopouts.ts` (moved out of CodeView) keeps each open
  window's spec in `lib/popout.ts` (`specs`) and, on every change of the tabs or a process starting
  (`processStarted`), recomputes it (`tabsToShow`, `lib/popoutTabs.ts`): a tab of the session's folder joins once its
  PTY or chat process runs (its pane here shows "Opened in another window"), a closed one leaves (a one-tab window
  closes; a session's window stays, empty, for the next), titles follow both ways (a session renamed, a program's
  terminal title from the pop-out, `popout-title`). `popout_update` replaces the spec and the window title without
  focusing; the window reloads its spec on `popout-spec` (preview: localStorage + `{type:'spec'}` on the
  BroadcastChannel). Plain shell terminals of the session are included now; the dev server's terminal is not. Attach
  and detach are unchanged. A tab whose process ended keeps its old process id in the window (its last output shows).
- Multi-repo sessions, phase 1 (2026-12-16, 0.7.0-exp.20): one session over several repositories
  (`session_groups.rs`): a worktree per repository on one branch in `~/ava/sessions/<project>/<session>/<repo>`, one
  sidebar tile listing each repository (list look), a repository switcher in Source control, ports per repository
  (`AVA_<REPO>_PORT` in `.env.ava`), the folder's `.mcp.json` copied in, several pull requests per task (`pullRequests`,
  the one-link field kept first by `Task::pulls()` / `pullsOfTask`), headless runs, automations and delegations start one
  on a task over several services. Not done: phases 2-3 (linking a library into its consumers), GitLab MRs in
  `pullOfBranch`/`ci.rs`, the grid look's repository lines.
- GitLab level with GitHub, part 1 (2026-12-16, 0.7.0-exp.20): GitLab accounts per host through `glab` (`gitlab.rs`,
  keyring logins read from `glab auth status --show-token`), a "From GitLab" picker, private manifests, the overview,
  releases and versions for GitLab (`gitlab_overview.rs`), following a GitLab group, cloning through `glab` by path,
  GitHub Enterprise told apart. Not done: part 2 (merge requests in `pulls.rs`, pipelines in the CI loop, assignees),
  sync server sign-in with GitLab, never tried against a live GitLab or GHE.
- Sidebar grids and project Inbox (2026-12-16, 0.7.0-exp.20): fixed-column grids (projects and sessions 5 a row, views
  4), a "Views" header (list/grid, ⋯ menu, +) replacing the "Customize views" row, drag to reorder views, a folded
  "Hidden N" section, and an Inbox view per project (`InboxView` `scoped`, `projectTabs.ts`). Home's conversations default
  to the list. Not done: the add-ons gallery behind the views' +.
- Board columns per project (2026-12-16, 0.7.0-exp.20): `workflow.rs` / `lib/workflow.ts`, edited in Settings → Project
  → Board columns or a column's menu; agents read them from `list_projects`. The sync server keeps older AVAs safe
  (`x-ava-columns` header; without it a custom column reads as the default column of its kind) and a shared board
  refuses column changes until its server keeps workflows (`sync::check_columns`). Not done: reordering by drag, a
  per-column merge, re-pointing a teammate's automations when a column is deleted, the console's stats.
- Team org chart (2026-12-16, 0.7.0-exp.20): the Team page is a canvas (`components/team/OrgChart.tsx`,
  `lib/orgChart.ts`, `org_chart.rs`): nodes, departments, reporting lines, a node's detail; `whoami`/`list_team` put
  your reports first and `delegate_task` adds a note outside your subtree. Not done: asks routed to the manager first,
  moving nodes from the keyboard, the README's Team screenshot.
- A folder of many repositories (2026-12-16, 0.7.0-exp.20): "Open an existing folder…" on a folder that is not a repo
  makes one project with a service per clone (`repos::find_clones`/`adopt_clones`, depth 4, `.code-workspace` read),
  each service's `place` and `remote` (credentials dropped) kept so a missing clone comes back to its place. Sample:
  `pnpm sample:workspace <path>`. Not done: "Look again" adding new clones as services, grouping folders as a property.
- Quota rings (2026-12-16, 0.7.0-exp.19): the sidebar's quota ring (and the folded rail's) draws every limit window of
  the agent's active account as concentric rings, shortest outside, each with its own heat (amber from 80%, coral from
  90%); from three windows the tightest window's figure replaces the logo. Shared logic in `lib/quotaWindows.ts`
  (window length read from its label, a Codex "0 minutes" counting as unknown and keeping Codex's order; sort, tightest,
  heat, ring geometry; tests in `quotaWindows.test.ts`). The limits panel lists the windows shortest first. No backend
  change. Not done: tried in dev:web only, not yet with a real weekly-only account.
- Code tab, what VS Code users miss (branch `task/editor-view`): **sticky scroll** (`lib/stickyScroll.ts`,
  `editor.stickyScroll.enabled`, on): up to 5 lines opening the scopes around the top of the view, read from the Lezer
  tree's fold props (indentation for stream languages, nothing in Markdown), headed by the statement's first line (a
  method whose parameters span lines shows its name), painted with the editor's syntax classes, a click goes there.
  Only nodes around the top lines are read, so a 10,000-line file scrolls as cheaply as a small one. **Minimap**
  (`lib/minimap.ts`, `editor.minimap.enabled`, off by default for the calm look; `toggleMinimap`): the
  `@replit/codemirror-minimap` package in blocks, up to 10,000 lines, redrawn on a theme change (it reads token colours
  at each render: an empty transaction is enough; its selection colour stays the old one until the next selection);
  CSP fine (canvas, inline styles allowed). Both only in a file's own editor (`isFile` in `CodeEditor`), not diffs,
  read-only views or the merge editor. **Breadcrumbs** (`components/Breadcrumbs.tsx`): the path row's segments open
  their folder's files (`listDir`), then the symbols around the cursor (`symbolsAround`; `FileSymbol` now has
  `start`/`end` from the server's `range`, guessed by indentation without a server), each opening its siblings;
  re-read 500 ms after typing stops. **Peek definition** (⌥F12) and **peek references** (`lib/peek.ts`): a block under
  the line like git's peek, a read-only editor on the target (open buffer, else `readFile`; outside the project it
  says so), Escape closes, Enter or double-click opens (`openAbsolute`), previous/next for several places.
  Tried in the browser preview with a real `typescript-language-server` bridged in by Playwright (definition in
  another file and the same one, references, outside the project, nothing found). Not tried: the real app, Enter or
  double-click opening another file (the harness's root is not the demo project's), very long minified lines.
  Known upstream: the minimap package leaks its window mouse listeners each time it is turned off (no patch kept).
  `lib.rs` sets `#![recursion_limit = "256"]`: `user_settings.rs`'s starter `json!` outgrew the default 128.
- Windows follow-ups (0.7.0-exp.14): distro setting `wsl.distro`, NAT networking (`board/wsl_host.rs`), `windows-wsl` CI workflow with tests against a real distro. `cargo test` on Windows needs the Common Controls manifest (workflow passes it; proper fix in `build.rs`).
- Windows (2026-12-15, 0.7.0-exp.13, never run on a real Windows machine yet): an NSIS installer from the release
  workflow (`build-windows`, added to latest.json as `windows-x86_64`; a failed Windows build does not hold the release
  back). AVA runs on Windows and its tools in WSL, after Orca: every module spawns with `crate::wsl::Command`
  (`std::process::Command` on macOS and Linux; on Windows it runs the program through `wsl.exe --cd <dir> --exec env
  K=V ...` with the login shell's PATH, Windows paths turned Linux, `*.exe` staying native). At launch `wsl::setup`
  reads the distro (settings.json `wsl.distro`, read from `%APPDATA%\<identifier>` before Tauri runs; WSL's default
  when empty or gone; Settings → General → WSL → Run in lists them, `wsl_distros`; a change takes effect at the next
  launch; a project on another distro's share still runs in that one) and sets `HOME` to its home's share path (`\\wsl.localhost\<distro>\home\<user>`) and
  `SHELL`, so `~/.claude`, sessions and program lookup work as is. Terminals run `wsl.exe` in ConPTY. Folder picker:
  `rfd`. Agents in WSL reach `127.0.0.1:9130` (boards, IDE) only with mirrored networking (Settings → General → WSL
  says). Cross-check locally: `brew install llvm`, `cargo install cargo-xwin`, then
  `PATH=/opt/homebrew/opt/llvm/bin:$PATH cargo xwin clippy -p ava --all-targets --target x86_64-pc-windows-msvc`.
  Not done: Windows-native projects (`C:\`), code signing.
- Design v2, phase 3: changing an element by hand (2026-12-15, 0.7.0-exp.22; tried on Matepedia's home page through its
  dev server, not yet in the real app). The panel (`StylePanel`, `useElementEdit`) asks the page how the element looks
  (`inspect`: computed values, the classes active at this width, the theme's sizes and colours, `frameAgent/looks.ts`),
  finds its JSX by its classes, component, text and ancestors (`design/{source,jsx}.rs`, oxc; nothing is added to the
  code), and writes Tailwind classes there (`lib/design/styling.ts` picks the variant: `max-md:` on a phone's frame when
  the class is said for every size). `keep` then waits for the page to show it by itself, else the panel says something
  else wins. Writes are steps of the canvas's history. On 44 elements of that page: 39 found in one place, 3 to choose, 2
  not found. Then (0.7.0-exp.24): margins; a page written mobile first (`writtenMobileFirst`, `look.mobileFirst`) gets
  `md:` from a desktop frame; an element of a shared component is also offered on its use only (`instances` in
  `source.rs`, `Place.instance`: the classes go on `<Button>` in the file that renders it, the component's `cn` merges
  them), which is how a `cva` component is changed; handles on the selected element drag its width and height
  (`ElementHandles`, `lib/design/resizing.ts`, the element tracked as the anchor `ava:selected`). Not done, left to
  "Ask an agent": apps without Tailwind (CSS modules: an inline style would be the wrong fix), a text changed in one
  language only (it is the one shown). oxc stays at 0.110 until the toolchain is past Rust 1.98.
- Design: a frame shown as an installed app (2026-12-15, 0.7.0-exp.22): `installed` on a frame, see `AGENTS.md`.
- Design: a frame is covered (`FrameCover`: its last capture, else a page's outline) until the frame agent says `shown`:
  the page draws something and has come to rest (`frameAgent/shown.ts`); 8 s after `ready` at most.
- Design v2, phase 2: the inbox asks (2026-12-13; branch `task/design-asks`, built, not yet tried in the real app).
  Agents ask the user through `ask_user` (kind `questionnaire` or `review`), `ask_answer` and `ask_cancel` on the boards'
  server (`asks/{model,wait,mcp,deliver,mod}.rs`). The ask waits (600 s by default, 3600 at most); AVA writes one-hour
  client timeouts into `~/.claude.json` and Codex's `config.toml`. Past the wait the answer is `pending`, and the late
  answer is typed as a sanitised bracketed paste into the asking terminal only (`AVA_TERMINAL_ID`, `X-Ava-Terminal`),
  on that terminal's own idle event and only if nothing was typed since. Inbox kind `ask` (`AskCard`,
  `lib/asks.ts`); a review opens the Design canvas with a `ReviewBar` (`lib/design/reviewAsk.ts`); `skills/ava-design`
  step 5 asks for reviews. Demo asks are in `sampleData.ts`.
  Polish pass (impeccable, against `DESIGN.md`): "Other…" opens on demand per question; single-choice options carry a
  radio mark so the pick reads without colour; the selected inbox row lost its iris side bar (the tint marks it); a
  draft (answers, notes, a review's note) lives in `lib/asks.ts` and is dropped on a row skip or Redirect too; a failed
  Send reloads the inbox; the review bar keeps "More" on the prompt's line when compact and wraps its actions under the
  chips on a narrow canvas. Kept on purpose: the ask kind's coral icon (`DESIGN.md`: coral is an agent asking), the
  disabled "No comments" (its tooltip says how to comment), and the bar being compact at 1440 and 1920 too (the
  inspector leaves the canvas narrower than the server bar plus 720 px). On a canvas under ~300 px the section chip
  truncates before "No comments" does.
  Final review fixes: an ask keeps who asked (`askedBy`: the launching project, the lead or an outside agent), and only
  that caller reads it with `ask_answer` or withdraws it, by its id alone; the lead, outside agents and a project asking
  into a linked one included. AVA's Codex `notify` runs the account's own `notify` (its `config.toml`) after its own,
  with the same JSON. An answer that comes as the client leaves is not marked delivered: it takes the late path. At
  launch, open asks forget the last run's terminal (they say `ask_answer`). `ava.json` loads with an ask of a kind this
  build doesn't know (left out). Redirect on an ask skips it with the re-brief as its note (the agent's `skipped`
  carries it; `ask_answer` says to follow it). A review sends the threads you replied to since the ask, with their
  replies, and reads the picks on the ask's page only; Send review waits for a comment being written or saved; why Send
  is off is written under the bar.
  **To test in the real app:**
  - A blocking `ask_user` in Claude Code and in Codex, past 60 s and past 5 min (the timeouts AVA writes).
  - Esc during the wait (Claude Code), then answering: the answer should arrive typed into the prompt.
  - The bracketed paste reaching each CLI's prompt (and the 150 ms Enter), in Claude Code and Codex.
  - The `Stop` / `agent-turn-complete` timing: the paste waits for the terminal's own idle, never mid-turn.
  - An agent outside AVA: the 50 s cap and `ask_answer`.
  - The toast for an ask whose terminal is gone: it still says AVA types it into the terminal (needs a backend flag).
  - A review asked in a service clone or a session opens the right root; a removed section shows "Removed".
  - Redirect on an ask: the agent gets "skipped" plus the re-brief as its note.
  - A draft typed at the agent's prompt before its idle is sent along with the pasted answer (the paste joins it).
  - Delete and the arrow keys don't count as input: an answer can be pasted after the user only moved or deleted in the
    prompt. The 150 ms Enter is sent whatever the prompt holds.
  - A Codex account with its own `notify` in `config.toml`: both it and AVA's run at each turn end.

- Design v2, phase 1: the code canvas (2026-12-13; branch `task/design-v2`, built, not yet tried in the real app).
  The Design view is no longer a mock-up editor: it is a canvas of live frames, each one a real page of the project's
  running app (`design/{canvas,edit,layout,open,media,server,proxy,capture,mcp}.rs`, `.ava/design/canvas.json`,
  `lib/design/*`, `components/design/*`). The session's dev server runs in a terminal tab, a local proxy frames it (HMR
  included) and injects the frame agent (`src/frameAgent` -> `resources/frame-agent.js`) for hover, selection, anchors
  and captures. Sections, variants A/B/C with a starred pick, phone twins, comments, image references, captures and
  before/after proofs (noted on the board task). Agents work through the 16 `design_*` tools and the skill
  `skills/ava-design` (3 variants per surface as real pages, never merged). Next: phase 2, the inbox (typed asks: the
  agent asks the user to pick and review there); phase 3, visual edit write-back (a change made on the canvas goes
  into the source).
  **To test in the real app** (from the task reports; only Chromium and WebKit through Playwright so far):
  - WKWebView framing `http://127.0.0.1:<port>` (the proxy) under the app's CSP, and the proxy's dev-server pages
    (HMR WebSocket, Secure cookies: the proxy rewrites them to `SameSite=None; Secure`, which needs a secure context on
    `127.0.0.1`).
  - The parent origin is `tauri://localhost`: the frame agent verifies its parent through `ancestorOrigins` or
    `event.origin`; if WKWebView reports another one, frames never become ready.
  - Clipboard: copy and paste of frames (`navigator.clipboard` in WKWebView), image paste with ⌘V (the `paste` event may
    not fire on a non-editable focus) and Copy PNG of a capture (a promised `ClipboardItem`).
  - Finder drop of images on the canvas (DOM drop, `dragDropEnabled: false` in `tauri.conf.json`).
  - Captures: html-to-image in WKWebView (rounded corners were fixed for WebKit in Playwright), offscreen capture of
    frames that are not mounted, element captures, and proofs on a task.
  - Paste through `navigator.clipboard.readText` in WKWebView when no `paste` event fires.
  - Thumbnails and the capture queue under many frames (the cap is 6 live iframes).
  - A missing thumbnail rejecting cleanly instead of hanging a capture.
  - The dev-server probe: the 1 s check, the PORT fallback and the 180 s give-up timeout.
  - A twin switched to tablet overlapping its neighbour on the canvas.
  - "Logs" focusing the real terminal, the dev server start from the toolbar and from `design_server_start`.
  - A live end-to-end run: an agent adds sections and variants, the user stars one and comments, the agent replies,
    builds the pick and attaches a proof.
  - The toolbar menus' focused row in WKWebView: it is now lit while the keyboard leads (opened from a focused button,
    or an arrow pressed), not left to `:focus-visible`; Playwright's WebKit showed it before and after, so the real app
    is the check.
  - Left as is by the polish pass (task 16): the app's own context menu (`Overlay.tsx`) still lights its rows on
    `:focus-visible` only (outside the Design view); at the window's 900 px minimum with the sidebar open the canvas is
    about 200 px wide, so the toolbar scrolls sideways there (folding the sidebar or a panel is the real fix, a feature);
    the phone twins' titles still truncate between about 15 and 35 % zoom (a 390 px frame is 60 to 140 px wide; the
    full name is in the row's tooltip and in Layers).
- Add to chat, pull requests in AVA, dictation polish (2026-12-13).
  **Add to chat** (`lib/chatQuote.ts`, `components/editorMenu.ts`): ⌥⌘L (`addToChat`; ⌘L stays VS Code's line
  selection, keybindings.json can swap them) or the editor's own right-click menu (new: Add to chat, Mention in Claude
  Code, Edit with AI, definition/references/rename, Cut/Copy/Paste; every `CodeEditor`, so files, diffs, commits and
  read-only views) quotes the selected lines, whole, of the focused editor. CodeView sends it to the agent tab used last
  among the tabs on screen: a chat gets a removable chip (`path L12-30`) in its composer and the message starts with
  `` `path:L12-L30` `` plus the code fenced with its language (`withQuotes`); an agent's terminal gets `@path#L12-30`
  (Claude Code through the IDE link's `at_mentioned`, as ⌥⌘K; typed at the prompt when no Claude is linked, and for
  Codex); no agent tab opens a new chat with the quote. Quotes wait per chat id in a module store, so a chat opened for
  them gets them on mount. Not yet: quoting from the chat's own side panel diff, or into Home's chat.
  **Pull requests** (`pulls.rs`, `lib/pulls.ts`, `PullRequestDialog.tsx`): one GraphQL query (token from `gh auth
  token` per call) reads the header (state, author, branches, size, review decision, latest reviews, requested
  reviewers, merge methods, `mergeQueue` of the default branch, `isInMergeQueue`); Approve and Request changes (a
  MarkdownEditor comment) run `gh pr review`, disabled with a reason on your own or a closed pull request; Merge is
  "Squash and merge" (a method menu when several are allowed) or "Add to merge queue" (`gh pr merge` without a method,
  which queues it) when the base has a queue; each returns the pull request read again and asks the CI loop to look.
  Opened from ⌘K (a pasted `github.com/<o>/<r>/pull/<n>` link, any tail: "Open pull request #n", plus "Add <o>/<r> as
  a project" when no project has the repository: a project of several repositories with it as a service), the task
  modal's Pull request row (eye button) and the task card's menu. Untried against real GitHub: the merge queue path
  (no repository with a queue at hand) and `gh pr merge` on a repository needing admin bypass.
  **Dictation** (`lib/dictation.ts`, `lib/dictationChunks.ts`, `DictationIndicator.tsx`, `stt.rs`): a live waveform
  in the pill while listening (an AnalyserNode on the recording's AudioContext, bars on a canvas in the danger token;
  a still level bar under reduced motion). No time limit (there was none); a recording over 5 minutes is cut at the
  quietest half second of the 20 s before each 5-minute mark and transcribed piece by piece ("part n of m"). When
  whisper.cpp or the chosen model is missing, ⌘⇧D shows "Set up" instead of recording: `stt_setup_whisper` runs `brew
  install whisper-cpp` headless (Homebrew's last line in the pill; "Homebrew is needed" without it), then the model
  downloads with its progress; Settings › Dictation has the same "Set up dictation" row. The preview starts with
  neither installed. Untried in the Tauri app: the real Homebrew install and the waveform in WKWebView.
- Automation templates and prechecks (2026-12-13). **Templates** (`automation_templates.rs`, one Markdown file each
  in `src-tauri/resources/automation-templates/`: a front matter of `key: value` lines, JSON when it reads as JSON,
  then the prompt): Dependency updates (weekly, a session, full access, opens a PR), Issue triage (daily, tasks on the
  board, GitHub left alone unless its step 4 is changed), Flaky tests (nightly, CI failures then repeated runs, a task
  per flaky test), Stale branches and pull requests (weekly, one cleanup task), Daily standup (weekdays, board + git).
  `automation_templates` serves them; a project's "New automation" opens on them (`AutomationDialog` `Templates`
  step, "Start from scratch" last), a pick fills the form, nothing links the automation to its template afterwards.
  The browser demo reads the same files (`import.meta.glob`, `parseTemplate` in `lib/automations.ts`). **Prechecks**
  (`prechecks.rs`, `Automation::precheck`, `#[serde(default)]`): new GitHub issues (`gh issue list`), outdated
  dependencies (pnpm/npm/Cargo/uv from the lockfiles), new CI failures (`gh run list`), new commits (after a fetch),
  activity (commits or board changes), or a command (exit 0 work, 1 skip, its last line the reason; `AVA_SINCE`,
  `AVA_SINCE_MS` in its env). "Since" is the last run of the automation that ended Done; the first run always runs.
  Scheduled and board starts are prechecked in a thread (`automations::fire_checked`); by hand and CI fixes never.
  A check that cannot tell lets the run go ahead. What it found fills `{{precheck}}`. Nothing to do: `runs::skip`
  records a run with status `skipped` (reason in `result`, no transcript, no task activity, no inbox item); skips in a
  row of one automation stay one run with a count (`Run::skips`), so they never push real runs out of the 40 kept.
  Not yet: Home templates, bun/yarn/poetry for the outdated check, a precheck's own timeout setting.
- Pop-out windows and subagents (2026-12-13). **Pop-out** (popout.rs, `lib/popout.ts`, `PopoutWindow.tsx`): a
  session's agent tabs (its terminals and chats) or one terminal or chat tab open in a native window of its own, label
  `popout-session-<hash of folder>` or `popout-tab-<hash>` (so the window plugin remembers its size and place), loading
  `index.html?window=popout&id=<label>` (capability `capabilities/popout.json`). From the session's menu (sidebar), the
  tab's menu, the chat's bar, the session panel's header and ⌘⇧N (`popOutSession`). The processes stay one:
  `terminal_attach` swaps the PTY's output channel (Rust keeps the last 1 MiB to replay; a pane that attaches nudges
  the PTY size so the agent redraws) and `chat_attach` the chat's event channel (its transcript replays). The main
  window shows "Opened in another window" (Show window, Bring back) in place of the pane and does not resize the PTY
  meanwhile; when the window closes (`popout-closed`, emitted on its Destroyed) the main pane attaches again. A
  terminal now waits 15 s for a page to take it back before it counts as abandoned. Pop-outs close with the main
  window; ⌘W closes one. Preview: a browser tab, spec in localStorage, a BroadcastChannel for close. Not tried yet in
  the real Tauri app (only the preview, in WebKit). Not done: a pop-out whose tabs change after it opened (a new agent
  tab in the session stays in the main window); plain shell terminals (no `workspace`) are not part of a session's
  pop-out. (Both done since: "Pop-out windows follow their session" above.)
  **Subagents** (subagents.rs, `lib/subagents.ts`, `SubagentsPanel.tsx`): the newest transcript of a folder (Claude
  Code's `projects/<encoded folder>/*.jsonl` in every account, or Codex's newest rollout with that `cwd`). Claude Code
  2.x writes each subagent to `<session>/subagents/agent-<id>.jsonl` with `agent-<id>.meta.json`; the parent's Agent
  tool results (`completed` with totals, or `async_launched`) and `<task-notification>`s (status, tokens, tool uses,
  duration) say how each ended; older versions' `isSidechain` lines in the parent are read too. Codex: rollouts whose
  `session_meta.source.subagent.thread_spawn.parent_thread_id` is the parent, ended by `task_complete` /
  `turn_aborted`. Running until it ends; silent 10 min without ending is "stopped". Files are read incrementally and
  cached; a notify watcher on `projects/` and `sessions/` emits `subagents-changed`. A collapsible panel over each
  agent tab and in the pop-out (state, type, tokens, tool calls, duration, last steps; a row opens the read-only
  transcript) and a count on the session's list row in the sidebar. Preview data: `lib/sampleSubagents.ts`.
- Sessions: side chats, goals, ports and databases of their own, and an MCP diet (2026-12-13).
  **Isolation** (isolation.rs): each session gets a slot (`Session::slot`, unique across projects) and a block of 20
  ports from 41000: `PORT`, `VITE_PORT`, then every other `*_PORT` of `.env.local`/`.env`/`.env.development`/
  `.env.example` (database and cache ports left alone). A local Postgres/MySQL `DATABASE_URL` (or `*_DATABASE_URL`)
  gets its own database name (`<db>_<session>`), a SQLite file its own file; a database in docker-compose without a URL
  in the env files is found from its image and env. Written to `.env.ava` in the worktree (in `.git/info/exclude`) and
  set in the session's terminals, chats and headless runs (`isolation::env_for`). AVA does not create the database.
  **Goal** (goals.rs, `Session::goal`): with Claude Code that has `/goal` (detected by a string in its binary or
  cli.js, cached by mtime; 2.1.x has it) AVA sends `/goal <condition>` and counts checks; otherwise (Codex, older
  Claude) the first prompt asks to end with GOAL MET and, at each Stop / `agent-turn-complete` event, AVA sends
  "Continue toward the goal: …" until GOAL MET or the cap (8 by default, 50 at most). The prompts reach the agent
  through `lib/agentInput.ts`, where the session's terminal or chat registers. `/goal` and `/btw` are AVA's in a
  session's chat. **Aside** (aside.rs): a question is a read-only run (`Run::aside`, hidden from Automations) with the
  session's task, goal, diff stat, status, commits, events, the agent's last messages and earlier asides; shown in the
  session panel (SessionPanel.tsx, from the chat's bar, the session menu, `/btw`). **Nudge** (SessionNudge.tsx): a
  session working 25 min without input from the user offers Interrupt and re-brief (Escape or Stop, then the brief).
  **MCP diet**: the Resources popover lists each agent's MCP servers (status.rs: processes under the agent whose
  command line matches a `.mcp.json` entry or has `mcp` in it); Skills & MCP › MCP servers warns about N servers × M
  sessions and has "Share between sessions" per stdio server (`Data::mcp_shared`, playwright/browser/shell flagged as
  stateful); the new-session dialog warns from the third session. mcp_share.rs runs a shared server once (in the
  project folder, its `.mcp.json` env and integrations), answers `initialize` from cache for later clients, remaps
  JSON-RPC ids per client, answers the server's own requests (roots, ping). Agents AVA launches get the URL: Claude
  `--mcp-config` plus `disabledMcpjsonServers` in its `--settings`, Codex `-c mcp_servers.<name>.url`. Nothing in the
  user's files changes. Limits: server-to-client notifications (list_changed, progress) are dropped; no SSE stream (JSON
  replies only); servers stop with AVA or when unshared; agents started outside AVA keep their own copies.

- Shared boards lose no unsent change (2026-12-12, sync.rs › "Without a base"). A missing, unreadable or
  other-link mirror, or one set aside because `ava.json` came back from a backup (`Store::restored`,
  `set_mirrors_aside`), makes the next snapshot merge two ways: comments and activity unioned, other differing fields
  kept local as **conflicts** (`Mirror::conflicts`) that are held back and shown in the SharedBanner's details with
  Keep mine / Take the server's (`resolve_shared_conflict`); local-only tasks are sent as new, nothing is deleted.
  `share` writes the first mirror (edits before the first snapshot are edits). Unsent reorders are replayed on the
  server's order after a snapshot or an `order` event (`rebase_order`, moves relative to neighbours). No server change.
  Still open: a teammate's delete wins over unsent local edits of that task; the order PUT replaces the server's
  whole order, so a task added between our pull and push lands last.

- Delegations (board task "delegate_task", learned from T3 Code's software factory; `delegations.rs`,
  `lib/delegations.ts`, `lib/delegationItems.ts`, `team/DelegationsPanel.tsx`). Three tools on the boards' server for
  the lead, orchestrators and the user's agents (not members): `delegate_task` (`agent`: `claude`, `claude:opus`,
  `codex`, `codex:gpt-5.5` or a member; `prompt`; the brief as fields `owns` / `must_not_touch` / `done_means` /
  `returns_to` or as text `brief`, parsed by `parse_brief`; `task_id`, `base`, `mode` headless|interactive, `access`,
  `timeout_minutes`), `list_delegations`, `cancel_delegation`. A delegation (`Data::delegations`, 60 finished kept per
  project, `delegations-changed`) makes a session off the lead's branch (`X-Ava-Branch`, now also set on headless
  runs; `sessions::session_for_delegation`), records its start commit, and runs the child headless through runs.rs
  (`NewRun::delegation_id`/`member_id`/`review`; `runs::carry_out` calls `delegations::run_finished`) or opens a
  terminal through `member-run` (`MemberRun::delegation`, `ProjectView.startChild`; it ends on the agent's `ended`
  event, or "Check its brief now"). At the end AVA lists changed files (`git diff --name-only <start>` + untracked),
  checks them against OWNS / MUST NOT TOUCH (`covers`: path-anchored globs, `*`, `?`, `**`, a pattern covers what is
  under it), runs DONE MEANS (`sh -c`, 20 min, last 40 lines), then, if `team.crossReview` (default on), a read-only
  review by the other family with the diff in its prompt, ending on `VERDICT: approve|changes`; changes → a fix round
  in the same worktree. Caps `team.maxReviewRounds` (2) and `team.maxHandoffs` (3: a delegation 1, a child's child
  +1, a fix round +1) → status `needsYou`, an inbox item (kind `delegation`, Decide "Go on" = `approve_delegation`).
  The result goes to RETURNS TO as a `result` message and a comment on its task. Overlapping OWNS between live
  children are warned in the tool's answer and the UI. A child's question in the inbox says "(via <lead>)".
  `stop_member` cancels the member's children; cancelling cascades to grandchildren. UI: children nest under their
  lead's session in the sidebar (or under a lead row for Home's lead), with their state; Team › Delegations (numbers,
  brief, checks, review); Settings › Sessions › Delegations. Not yet: Home chat's stop cancelling its children, a
  Codex interactive child ending on its own (Codex sends no end event), resuming the child's conversation on a fix
  round (a fresh run with the findings), merging a passed child's branch from AVA.
- The vault is the agents' only memory (2026-12-12). Every launch AVA makes with a vault set turns the CLI's own memory
  off for that launch only (`memory::own_memory_off`, from `terminal::agent_command_as`, so sessions, chats and runs):
  Claude Code gets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` (checked on 2.1.346: `claude -p` in a fresh folder no longer
  sees a `memory/` dir; `--settings '{"autoMemoryEnabled":false}'` does the same), Codex `-c features.memories=false`
  (0.175.0, beats a config.toml `memories = true`). `~/.claude` and `~/.codex` are never written. The rule
  (`memory::OWN_MEMORY_RULE`: project facts go to the vault, only personal preferences in `~/.claude/CLAUDE.md` or
  `~/.codex/AGENTS.md`) is in the memory prompt, the lead's, the members', the vault's AGENTS.md (a REWRITTEN entry
  adds "## Your built-in memory" to existing vaults) and the `ava-memory` skill. **Move from Claude Code**
  (`memory_import.rs`, `ClaudeMemoryImport.tsx`): a project's Memory tab and Home › Memory offer "Move N memories into
  the vault" when `<config dir>/projects/<encoded folder>/memory/*.md` exists for the project's folder, its sessions or
  `~/ava/sessions/<folder>/*` (account homes and `$CLAUDE_CONFIG_DIR` too). Ticked files are copied into
  `projects/<slug>/notes/` (frontmatter kept, `source`/`imported`/`scope` added, names never overwritten, identical
  bodies skipped), listed under "## From Claude Code's memory" in the index, with a line in today's log. "About you"
  memories (`type: user|feedback`) start unticked. "Remove from Claude Code" renames the originals `.moved` and takes
  them out of Claude's MEMORY.md; otherwise they stay. Codex's memories are not imported.

- Usage-limit fallback (2026-12-12). `limits.rs` reads the CLI's own message (Claude: "You've hit your limit / session
  / weekly limit", "Claude usage limit reached"; Codex: "You've hit your usage limit") at the start of a terminal line
  (`limits::Scanner` in the PTY reader, colours stripped, at most once per 10 min) or in a headless run's error, and
  writes a `limited` agent event (events.rs, now with the `account`). The folder stays limited until the next `prompt`
  or `started` there (`lib/limitState.ts`, `useLimitHits`). It shows as "Limit hit" on the session row (with "Continue
  on …" in its menu), a banner over the terminal, a line on the task card and a **Usage limits** inbox item (inbox.rs
  `limits` source; Decide = Continue). `limit_fallbacks` lists the other accounts and agent, same agent first, least
  used (the quota counter), none at 100% or signed out. `limit_handover` builds the prompt: the task, `git status`,
  `git diff --stat HEAD` and Claude's last assistant message from its transcript; the UI opens a new terminal tab on the
  chosen account in the same folder (`lib/limits.ts` queue, drained in ProjectView). Automations have "Fall back to
  another account" (`RunSpec.fallback`): a failed try that reads as a limit goes on at once on the next fallback (up to
  3), a `ava.fallback` line in the transcript, the prompt told what happened (`limits::retry_prompt`). Not done: the
  `StopFailure` hook (older CLIs), Codex's last message (no transcript read), a limit spotted from the quota counter
  alone.

- Hermes removed (2026-12-12; PRODUCT.md › Choices). What it did is the user's own agent now. **Home › Chat**
  (`HomeChat.tsx`, `home_chat.rs`): the lead, Claude Code or Codex picked per conversation with its account and folder
  (the home folder by default), on the projects' chat (`ChatPane` with `home`, `chat_open` with an empty project and an
  `account`); conversations in `Data::home_chats` (agent, account, folder, the agent's conversation id, title), listed
  in the sidebar and resumed (`--resume` / Codex's thread), transcripts in `chats/`. It runs with
  `AVA_MEMBER_ID=lead` (`bots::LEAD`, `Caller::lead`): every board as `board_access.orchestrator` allows, messages to
  the lead (members report to it by default; saved `hermes` ids load as `lead`), start/stop members; its role
  (`workforce::LEAD_ROLE`) and the vault (`memory::lead_memory`: `--add-dir` and the rules) come through
  `terminal::lead_args`. Home's headless runs in the home folder run as the lead too (runs.rs); the vault's (the
  consolidation, `curator`) do not. Dashboard folded into Overview, Hermes jobs and Logs into Automations (its runs and
  transcripts), Configuration into Settings; old saved tab ids fall back (`RENAMED` in HomeView.tsx). Gone: hermes.rs,
  integrations/hermes.rs, the Docker set-up and compose file, Telegram/Discord connectors, Hermes's usage card, the
  bot import from Hermes profiles, its core-memory files' write guard, `host.docker.internal` on the boards server. The
  vault's own files say `curator`/`lead` (REWRITTEN passages update existing vaults). The `ava-hermes` container a user
  installed is left alone: AVA no longer talks to it.

- Headless runs and automations (AVA-458, AVA-459; Hermes's replacement, see PRODUCT.md › Choices). `runs.rs` starts
  the user's own agent without a terminal: Claude Code `-p --output-format stream-json --verbose --permission-mode
  <acceptEdits|bypassPermissions> --allowedTools mcp__ava-boards [--model --effort --max-turns --max-budget-usd]`,
  Codex `exec --skip-git-repo-check --json --sandbox <read-only|workspace-write|danger-full-access> [--model
  -c model_reasoning_effort=…] -`, the prompt on stdin. It goes through `terminal::agent_command_as` (account, boards
  env, memory `--add-dir`, placement rule, the watchdog's queue via `watchdog::wait_turn`), in the project's folder, a
  new session (`sessions::session_for_run`), the vault or home. `runs::billing_env` clears `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY` unless settings.json `runs.useApiKey` (Settings ›
  Sessions › Background runs); `commit::ask` uses the same command line and rule. A run is a record in
  `Data::runs` (40 finished kept per project and for Home), its stream in `<app data>/runs/<id>.jsonl`; events
  `runs-changed`, `automations-changed`; a run on a task logs `run` / `runEnded` on it. Runs a quit left unfinished
  are marked failed at launch. `automations.rs`: `Data::automations` (not in the project: shared boards would start
  them on every Mac), triggers daily/weekly/every N hours (local time, caught up once), a task entering a column,
  getting a PR, created (with a tag), or by hand; `{{task.key}}`-style placeholders. One thread sleeps on
  `Store::wait_change` (a condvar the store wakes after each save) up to the next due time, 5 minutes at most, and
  diffs the boards for events. The first built-in one, "Consolidate the memory" (03:00, in the vault, made once when
  a vault is set: `Data::builtins_made`), runs `resources/consolidation-prompt.md` as `curator`, now the vault's sole
  writer of `shared/` and the indexes (vault templates and `REWRITTEN` passages in memory.rs, `ava-memory` skill);
  UI: Automations in each project's views and on Home, `AutomationDialog`, `RunDialog` (transcript).

- CI loop (AVA-455, `ci.rs`, `lib/ci.ts`, `components/CiStatus.tsx`). Watched: the GitHub pull request of a task in
  progress, testing, review or waiting for merge, and the open pull request of a live session's branch (an agent
  event from its folder in the last day, or its task at work). One `gh pr view --json …statusCheckRollup` per pull
  request (Actions jobs and commit statuses; re-runs keep the latest; `gh` signs in, no token kept). A Rust thread
  polls: pending every 30 s, settled 2 min doubling to 15 while unchanged, no PR on a branch 10 min; while the window
  is not in front only projects with a "When CI fails" automation, at 5 min at least; `ci_refresh` (the task modal)
  looks now. Kept in `Data::ci` (this Mac's), saved only on change, `ci-changed`. Shown: a dot in the card's PR chip
  (coral "CI failing", mint "Ready to merge" in review/waiting for merge; never merges), the list view, the sidebar's
  sessions (dot + `#n` in the list row, "CI failing" when no agent runs), and Checks in the task modal. Red on a new
  head → an inbox item (`ciFailed`, source `ci_failures`) whose Decide is **Fix it**: `ci_fix_plan` reads the failing
  jobs' `gh run view --job … --log-failed`, keeps the last step's last 150 lines (`ci::excerpt`), and the prompt goes
  to the agent's terminal on that branch (`sendToAgentIn`) or, without one, `ci_fix_run`: a headless run (full
  access, to test and push) in the branch's folder (`sessions::folder_on_branch`: its session, the folder, a worktree,
  else a new session fetched from origin; `NewRun::folder`). Automations: trigger `ciFailed`, `{{ci.prompt}}`,
  `{{ci.log}}`, `{{ci.checks}}`…, guard 3 runs per head commit and 5 until the checks pass (`Data::ci` `fixes`).
  Not yet: GitLab pipelines, review comments sent back, re-running a flaky job.
- "Needs you" inbox (AVA-456): Home › Inbox (⇧⌘I, palette "Open the inbox"), `InboxView.tsx`. `inbox.rs` derives
  the items, never stores them: sources (`SOURCES`, one function each) read the agents' events (a folder whose last
  event is `waiting`: a question; `ended` on a task still in progress: stopped or failed), the tasks (in review; a pull
  request an agent attached), the team's messages (blockers to anyone, anything to `you`) and comments naming `@you`
  or the GitHub login. Headless runs plug in as one more source. Only `Data::inbox` persists (snoozes, dismissed ids,
  pruned when their item is gone). The chats' permission prompts join in the UI (`lib/inboxItems.ts`
  `chatQuestions`). Actions: Decide (Answer/Resume open the session; Accept moves the task on; Resolved tells the bot;
  Done dismisses), Defer (later today, tomorrow, next week, a time), Redirect (`sendToAgentIn` its terminal, a message
  to its member, or a task comment); j/k, d/f/r, Enter. `useInboxAlerts` in `App.tsx`: the Dock count
  (`set_badge_count`) and a macOS notification (`tauri-plugin-notification`, from Rust) for new items while AVA is
  behind; settings.json `inbox.notifications`, `inbox.dockBadge`. Coral count on Home in the sidebar and rail.
- Code tab, "Switch from VS Code" tier 3: a debugger (DAP). `dap.rs` is the client: an adapter over stdio (CodeLLDB,
  debugpy) or TCP (js-debug's `dapDebugServer`, a free port), `Content-Length` framing (`lsp::read_message`), requests
  waiting for their response, events and sessions sent to the UI through the Channel of `dap_start`
  (`loadedSource`/`module` dropped). The handshake runs in Rust (initialize, launch/attach sent, breakpoints and
  default exception filters once `initialized`, configurationDone, then the launch's answer: debugpy answers late,
  others early). Reverse requests: `runInTerminal` (run here, output to the console) and `startDebugging` (js-debug's
  child, a new connection to the same port; a parent ends with its last child). Adapters run in their own process
  group, killed on stop. `dap_config.rs`: launch.json (JSONC, compounds and other types noted), VS Code's variables
  (`${workspaceFolder}`, `${file}` and its family, `${env:X}`, `${userHome}`; `${command:…}`/`${input:…}` refused with
  a sentence), generated configs without one (Node / Python current file, `cargo metadata` bins and libs), CodeLLDB's
  `cargo` built here with `--message-format=json` (`cargo_program`, `filter`), a `preLaunchTask` run only when the Run
  view knows it (`npm: x` or a tasks.json label, `scripts::scripts`), else skipped with a console line; per-adapter
  defaults (`pwa-node`, `internalConsole`, CodeLLDB `terminal: console` and `_adapterSettings.consoleMode: evaluate`,
  the project's `.venv` python). Breakpoints: `Data::breakpoints` by project (path, line, condition, hitCondition,
  logMessage, enabled), sent to live sessions on change. `dap_adapters.rs`: js-debug's tarball and CodeLLDB's vsix
  from their latest GitHub release (sha256 `digest` checked; `lsp_servers::latest_release`), debugpy by pip in
  `servers/debugpy` (a venv). UI: `lib/debug.ts` (state: sessions, threads, frames, focus, scopes, variables cache,
  watches in localStorage, console; `inDebugMode`/`debugState` context keys via `setGlobalContext`),
  `lib/debugEditor.ts` (breakpoint gutter left of the numbers: click toggles, right-click opens an inline editor
  for condition / hit count / log message; markers: dot, barred dot, diamond, grey off, hollow unbound; the stopped
  line amber; hover evaluates when paused; lines moved by edits saved after 600 ms), `components/DebugPanel.tsx` (the
  explorer's Debug view: config picker, Install for a missing adapter, toolbar, Variables with set value on
  double-click, Watch, Call stack, Breakpoints), `components/DebugConsole.tsx` (under the editor, ⇧⌘Y; evaluate with
  history). Keys: F5 start/continue, ⇧F5 stop, ⇧⌘F5 restart, F10/F11/⇧F11, F6 pause, F9 breakpoint; VS Code's ids
  mapped. Verified for real on this Mac (ignored tests, `AVA_DAP_SERVERS=<servers dir> cargo test dap:: --
  --include-ignored`): js-debug 1.151 with node 26 (child session, stop, variables, evaluate, output, end) and CodeLLDB
  1.12.3 on a `rustc -g` binary. Browser demo: `lib/sampleDebug.ts` (Halden's "Checkout: replay a payment", paused
  in pay.ts). Not done then: see the next entry for what followed; function and data breakpoints remain.
- Debugger, second pass. **Exception breakpoints**: the adapter's `exceptionBreakpointFilters` as checkboxes above the
  breakpoint list (`lib/debugExceptions.ts`; before a session, the list `dap_adapters` gives per adapter), chosen per
  project in `Data::exception_breakpoints` (adapter id → filters; none saved = the adapter's defaults), sent to live
  sessions (`debug_set_exception_filters`). A stop on an exception asks `exceptionInfo`: type and message under the line
  (`lib/debugExceptionWidget.ts`) and atop the panel. **Attach** (`dap_attach.rs`): `${command:pickProcess}` and
  `pickNodeProcess` open a picker of the user's processes (`components/ProcessPicker.tsx`, `lib/debugAttach.ts`,
  `debug_processes`: `ps`); Node by `processId` gets its inspector opened with SIGUSR1 (only for a Node process) and
  is attached by port; CodeLLDB by `pid` or `program`; debugpy by `connect`/`host`+`port` talks to the listening debugpy
  directly (it is an adapter already). An attach session stops by detaching (`terminateDebuggee` only if the
  config says so); "Attach to Node process" is generated. **Debug a test** (`test_debug.rs`, `lib/testDebug.ts`): a bug
  button beside Run in the Tests view and the gutter, ⌘; ⌘C at the cursor; Vitest/Jest through js-debug
  (`outputCapture: std`, endless timeouts, `-t` exact name), pytest as `-m pytest <node id>` under debugpy, cargo
  test as CodeLLDB's `cargo` (`test --no-run --message-format=json-render-diagnostics`, then the test binary with
  `<name> --exact --test-threads=1 --nocapture`). **Frames outside the project** open read-only (`debug_source`: the
  `source` request for a `sourceReference`, else the file if a stack named it). **Compounds** (`request: compound`,
  `stopAll`) start their members together (`lib/debug.ts`: `launch`, `membersOf`). **Background preLaunchTask**
  (`dap_task.rs`): tasks.json `isBackground`, ready when its `endsPattern` (or `$tsc-watch`, `$esbuild-watch`)
  matches or after 1.5 s of quiet, stopped with the session. Fixed on the way: debugpy's child processes
  (`startDebugging` with `connect`; the parent no longer ends with its last child, a js-debug rule), CodeLLDB gets
  `sourceLanguages` through `--settings` as its extension does (Rust "on panic"). Real-adapter tests in `dap_real.rs`
  (ignored; `AVA_DAP_SERVERS=<dir> cargo test dap::real -- --include-ignored --test-threads=1`, `real_install` fills the
  dir). Not tried for real: a compound and a background preLaunchTask with real adapters (unit-tested only), debugpy
  attach by `processId`, the UI against real adapters (browser demo only: `lib/sampleDebug.ts`).
- Code tab, "Switch from VS Code" tier 1, git (second share). **Gutter** (`lib/gitGutter.ts`, `lib/hunks.ts`): change
  bars against the index; a click opens a peek under the change (old and new lines, Stage, Revert, previous/next,
  Escape), ⌥F5 / ⇧⌥F5 move between changes (the peek too; a diff tab's chunks otherwise). Staging part of a file:
  `scm_hunks.rs` builds a patch from line ranges (`LineChange`, found by @codemirror/merge's `Chunk.build` in the UI,
  narrowed to a selection as VS Code does) and runs `git apply --cached`; CRLF files keep their `\r`, missing final
  line breaks are marked, untracked files get `git add -N` first (tests apply real patches in a temp repository).
  Source control's diff tab has Stage + Revert (or Unstage) on each change and "Stage/Unstage selected lines"
  (palette: "Git: stage the selected lines"). **History** (`scm_history.rs`, cached per HEAD; the graph per HEAD and
  refs): the explorer's Timeline section (the open file's commits, renames followed, a click opens that commit's diff
  of the file: `commit:` tabs, `kind: 'changes'` with `commit`), blame of the whole file once per HEAD and saved
  version (inline at the cursor's line, settings.json `git.blame.inline`, VS Code's key still read; "Git: who changed
  this line" shows a card with "Show the commit's changes"; "Git: show or hide inline blame"), and Source control's
  Graph section (lanes in `lib/graph.ts`, refs as chips, a commit unfolds its files). **Merge editor**
  (`GitViews.tsx` `MergeBody`, `lib/mergeEditor.ts`, `scm_merge_sides`: index stages 1–3): current | result (the
  file's buffer, with the inline conflict actions) | incoming, "Accept current →" / "← Accept incoming" on each side's
  block, Accept all, Mark resolved (saves, stages; asks when markers are left). Opened from a conflict's "Open in merge
  editor", Source control's conflicted rows, or the palette. Demo data in `lib/sampleGit.ts`. The explorer also has
  an **Outline** section (`Outline.tsx`: the open file's symbols, from `documentSymbols`, refreshed as it changes).
  Left: sticky scroll, minimap toggle, peek definition (⌥F12); blame for an unsaved buffer; a merge editor for rebases that
  names the sides better than "HEAD"/the commit.
- Code tab, "Switch from VS Code" tier 2 (keymap, themes, tests). **Keymap**: every editor command is in
  `lib/commands.ts` now (`editor.*`, group Editing, `scope: 'editor'`, a default `when`); CodeMirror keeps only its
  leftover defaults (typing, arrows…), each wrapped by `yielding()` (`lib/editorCommands.ts`) so a user binding on that
  key wins, and the window's resolver runs everything else (sequences `mod+; a` with a 900 ms wait, `when` through
  `lib/when.ts`: `!`, `&&`, `||`, `==`/`!=`, `=~`, `in`, context keys editorTextFocus, editorFocus,
  editorHasSelection, editorLangId, resourceExtname, terminalFocus, inputFocus…). keybindings.json takes VS Code's
  format (`key`, `command`, `when`, `-command`, `args`) and its command ids (`lib/vscodeKeymap.ts`, ~150 mapped; the
  last entry wins, as in VS Code). Settings › Keyboard (`KeyboardSettings.tsx`): search, Changed/Conflicts filters,
  click a key to record another (two-chord too; writes `-command` for a replaced default, `save_keybindings` in
  user_settings.rs refuses to overwrite a file that does not parse), Import from VS Code, Cursor or Windsurf
  (`editor_keybindings`), listing the commands AVA has no equivalent of. **Themes**: `themes.rs` lists the colour
  themes VS Code, Cursor and Windsurf have (their extensions and the apps' built-ins, nls labels) and imports one (or a
  .json) into `themes/<slug>.json` beside settings.json, `include`s merged. `lib/vscodeTheme.ts` maps workbench colours
  to `--ava-*` tokens and TextMate scopes to `--ava-syntax-*` (TextMate's specificity: longest prefix, then the latest
  rule), set as inline CSS variables over `github-dark`/`github-light`; `settings.json` names it `vscode:<id>`, cached
  in localStorage for the first paint. CodeEditor reads finer tokens (tag, attribute, constant, operator, regexp…) and
  the editor's selection, line, gutter and cursor with fallbacks. No theme bundled: the 20 bundled already cover the
  popular MIT ones. **Tests**: `testing.rs` finds the runners (Vitest/Jest by package.json, pytest by its config,
  cargo by Cargo.toml, three levels down) and their tests: `vitest list --filesOnly --json` / `jest --listTests --json`
  then the files' `describe`/`it` by indentation, `pytest --collect-only -q` (else the sources), cargo statically
  (`cargo metadata` + the module tree: `cargo test -- --list` compiles everything). Cached per project until refresh.
  `test_run` streams output through a Channel and kills the process group on Stop; reports: Vitest/Jest JSON to a temp
  file, pytest `-rA`, libtest's plain output (`lib/testResults.ts` parses them). Explorer › Tests (`TestPanel.tsx`),
  ▶/status marks in the gutter (`lib/testGutter.ts`), commands Run all (⌘; A), Re-run failed (⌘; E), file (⌘; F), at
  the cursor (⌘; C). Not done: debugging tests, coverage, watch mode, pytest-json-report (`-rA` is enough so far),
  Go/PHPUnit runners, a theme's semantic token colours.
- Code tab, "Switch from VS Code" tier 1 (first share). **Language servers**: `lsp_servers.rs` knows TypeScript/JS,
  Rust, Python, Go, HTML, CSS/SCSS/Less, JSON (SchemaStore's catalog as `json.schemas`, cached a week in `servers/`),
  YAML (its schema store), PHP (intelephense), C/C++ (clangd, the Command Line Tools' one first), Java (jdtls) and C#
  (csharp-ls). Order: the project's `node_modules/.bin`, the PATH, then AVA's `servers/` in the app data. A missing one
  shows a quiet line over the file and in the status bar; Install puts it in `servers/` (npm packages with the Mac's
  npm, rust-analyzer and clangd from their GitHub releases checked against GitHub's sha256 `digest`, jdtls's tarball
  against Eclipse's `.sha256`, `go install` / `dotnet tool install` when those exist), `ava://lsp-install` follows it and
  the open files join the server without reopening. `"languageServers.<language>": false` in settings.json turns one
  off. `lib/lsp.ts` answers the server requests CodeMirror's client refuses (`workspace/configuration`, `applyEdit`,
  folders, registrations). **Code actions** (`lib/codeActions.ts`): a lightbulb on the cursor's line, ⌘. for the menu
  (arrows, Enter, Escape), "Quick fix…" in a problem's hover, Organize imports (⌥⇧O) and Fix all in the palette;
  resolve and `executeCommand` round trips. `lib/workspaceEdit.ts` applies an edit: files in a view change there, open
  tabs in their buffer, the rest on disk (`lsp_apply_edit`, inside the project only, deletes to the Trash).
  Completions make the server's `additionalTextEdits` (auto-imports), resolved on accept (`lib/completion.ts`).
  **Merge conflicts** (`lib/conflicts.ts`, `lib/conflictView.ts`): each side tinted, Accept current · incoming · both
  (· base for diff3) · Compare above each conflict, ⌥F7 / ⌥⇧F7 to move between them, "Accept all current/incoming"
  in the palette, a count in the status bar; Source control's "Mark resolved" warns when markers are still saved.
  Left for a next pass: F2 rename through `applyWorkspaceEdit` (CodeMirror's still applies to open files only), an
  editor view for server-pushed `window/showMessageRequest` choices.
- Agents keep the projects folder clean: `agent_command` (terminal.rs, so terminals and chats) tells every Claude Code
  and Codex AVA starts, through `sessions::placement_rule`, to make worktrees only in `~/ava/sessions/<folder>/<name>`
  and put screenshots and scratch files in `~/ava/var/<folder>/` (the ava-board skill says it too). Worktrees already
  made elsewhere show in the sessions list as "N worktrees outside ~/ava": `move_worktrees_into_ava` moves them with
  `git worktree move` (locked ones and ones a terminal is open in stay, with why) and the sessions and tabs follow.
- Linux (x86_64, for a tester on Ubuntu 24.04). Releases and branch builds have a `build-linux` job (ubuntu-22.04,
  `--bundles deb,appimage`, same signing key); the publish job adds `linux-x86_64` (AppImage), `-appimage` and `-deb`
  to latest.json. `tauri.linux.conf.json` holds the Linux bundle. macOS-only calls are gated with `cfg(target_os)`:
  `xdg-open`, `x-terminal-emulator` (then gnome-terminal, konsole…), `gio trash`, `zenity`/`kdialog` for the folder
  picker, `fc-list` for fonts, `systemd-inhibit` to keep awake, /proc for memory and agents' folders, ~/.config for
  Cursor. No menu bar on Linux, solid glass (`reduce_transparency` is true). UI: `lib/platform.ts` (`isMac`,
  `keyLabel` writes ⌘ as Ctrl, `FILE_MANAGER`); no traffic-light padding; macOS permissions, App icon and
  Translucency hidden; in terminals Ctrl+Shift+C/V/F copy, paste and find. Still macOS-only:
  whisper.cpp install, Dock icon, iOS simulators. Checked in an arm64 ubuntu:24.04 container (clippy, tests, bundle).

- Workforce (epic "orchestrator & multi-agent workforce", design in the vault:
  `projects/ava-code/notes/multi-agent-workforce-design.md`). **Bots** are identities independent of their runtime
  (`bots.rs`: global in `Data::workforce.bots`, or private in `Project::team.bots`); a project's **team** has
  **members** (a bot in that project: runtime, model, instructions, autonomy, enabled). A member starts from the Team
  tab in an agent terminal (`launch.rs`: identity via `--append-system-prompt` / Codex `developer_instructions`, its
  vault folders via `--add-dir` / `writable_roots`, `AVA_MEMBER_ID` → the `X-AVA-Member` header), on a task in a new
  session worktree. Memory: `agents/<bot>/` (global bots), `projects/<slug>/agents/<bot>/` (the member),
  `projects/<slug>/` (the project). Agents report through Claude Code hooks and Codex `notify` to `/events`
  (`events.rs`, a JSONL per day in the app data dir), never by reading terminals; states are derived from events.
  `workforce.rs` adds 11 tools to `ava-boards`, few and general on purpose (see the vault note on harness design):
  `whoami`, `list_team`, `claim_task`, `send_message` (its `kind` does reviews, handoffs, blockers, results),
  `get_messages`, and for the lead, orchestrators and the user's agents only `list_bots`, `save_bot`, `add_to_team`,
  `update_member`, `start_member`, `stop_member`; giving a task is `create_task`/`update_task` `assignee`, which tells
  the member. Starting or stopping is the UI's (terminals are tabs): the backend emits `member-run`, `App.tsx` mounts
  the project's view in the background if needed and queues it (`lib/memberRuns.ts`), `ProjectView` starts the member
  on its task in its own session without switching the user's. A task given by the lead or the orchestrator starts the
  member too, unless it already has a tab open. Each project with a folder has an **orchestrator** session: a
  terminal on main, `AVA_MEMBER_ID=orchestrator` (`Caller::orchestrator`, `bots::ORCHESTRATOR`), Claude in
  `bypassPermissions` or Codex `--full-auto`, told its role (`workforce::ORCHESTRATOR_ROLE`); it no longer opens by itself with the project (removed
  2026-12-12: it left agents to resume in projects the user never opened) and is not resumed after a restart, reads
  the messages to it and to the lead in its project, and writes to other boards as the links ("who writes where") allow.
  A card shows a member **stopped before finishing** when its session ended while its task is still in progress. A member cannot move a task to done
  unless the project allows it. Messages persist in `Data::workforce.messages`. The lead (Home's chat)
  says `X-AVA-Member: lead`; the vault skill `skills/team-lead` describes its job. UI: Home › Team (`WorkforceView`: blocked,
  at work, bots, activity), the project's Team tab (`TeamView`), a task's Member. Not yet: AVA starting agents on its
  own (headless runs, retries, timeouts), the pixel office, a dedicated dashboard.
- Profile: the avatar at the bottom of the rail opens the user's page (`ProfileView`, ⇧⌘U); Settings moved to the gear
  above it. A header from GitHub (avatar, name, status, "Open to work", bio, company, location, website, followers),
  each field overridable, then a grid of blocks in the spirit of Bento and Linktree: GitHub numbers, contributions
  heatmap, pinned repositories, "Working on" (commits per repository), languages, organizations, a repository card,
  link tiles with the site's icon (`link_icon`), Linktree-like link lists, social accounts (brand logos from
  simple-icons), notes in Markdown, section titles, images, location and local time, a QR code (`uqr`), the AVA
  projects and the time spent in AVA. "Customize" opens a side panel: drag blocks to move them, five sizes (or width
  and height steppers), hide, remove, add from a gallery; layout (side or centred), columns, card style, accent and
  cover. Stored in `Settings::profile` (`blocks: null` = the default layout); GitHub's part is read through `gh` and
  cached for instant paint. Not yet: a public page or link to share it, click analytics, embeds (the CSP blocks
  frames).
- Tasks: board or ClickUp-like list (`TaskList.tsx`), grouped by status, priority, version or service; filters of every
  kind (`lib/tasks.ts` `matches`) and saved views (`Project::views`, `save_task_view`). A task has a version (offered
  from the services' GitHub releases and tags, `project_versions`) and a due date; edited in a Linear-like modal
  (`TaskModal.tsx`). The list edits ticked tasks in bulk. Also: T-shirt sizes (`size`, XS to XL, summed as points
  per column and group), task keys (`Project::key`, `Task::number`, never reused; `board::task_id` resolves a key, a number or an id
  for agents), a checklist read from the description's `- [ ]` list (`tasks::checklist` and `lib/tasks.ts`), WIP limits
  per column (`Project::settings["board.wipLimits"]`), filter and group by tag or member, swimlanes on the board (the
  Group button; a drop in a lane sets its priority, version or member) and board multi-select and keys (⌘/⇧-click,
  arrows or hjkl, `x`, `s`/`p`/`e`/`m`, ⌘C copies the key; the `?` button lists them).
- Code tab: editor groups (`lib/useEditor.ts`): split right or down, up to four; drag a tab between groups, drag the
  line between them to resize; the layout and sizes come back per project. Claude Code's `openDiff` opens a diff tab
  (`@codemirror/merge`) to accept or reject.
- Per-project settings (`Project::settings`) over the user's, through the `ProjectSettings` context in
  `lib/appearance.ts`; Settings → Project.
- Dictation (`stt.rs`, `lib/dictation.ts`): ⌘⇧D toggles, holding it talks; a mic on agent terminals. whisper.cpp runs
  locally, the model is picked in Settings → Dictation.
- Settings → Patch notes: AVA's GitHub releases. Release channels: experimental pre-releases (`vX.Y.Z-exp.N`) on the
  `experimental` branch, stable from `main`.
- Tasks: eight columns (backlog → done), a priority, a pull request and an issue link, and the sessions working on
  them. Agents drive the boards through the MCP server in `board.rs` (Settings → Agents adds it to Claude Code or
  Codex); the board follows live through the `project-changed` event.
- Code tab: ghost text and Ctrl+K from the AI provider of Settings → AI (`ai.rs`, `cursor.rs`, `copilot.rs`,
  `lib/ai.ts`; Cursor by default, GitHub Copilot through its official language server, Claude Code, Codex, Ollama).
  Ctrl+K streams, previews a diff, applies on accept as one undo step. See `docs/AI_PROVIDERS.md`. Claude Code in AVA's terminals
  connects to AVA as its IDE (`ide.rs`, env `CLAUDE_CODE_SSE_PORT`): it sees the open file and the selected lines.
- Commits: CommitBox above the changes, messages written by an agent from the gitmoji skill (`TheoBIET/skills/gitmoji`,
  bundled copy in `resources/`); Settings → Commits documents every gitmoji.
- Memory tab: an Obsidian vault (`memory.vault`) with a folder per project; backed up to a private GitHub repository
  and synced in one click; Claude Code launched in the project gets `--add-dir` on its folder.
- Integrations (`IntegrationsSettings.tsx`, catalog `src-tauri/src/integrations/catalog.json`, `integrations/`): a
  connection to a service by its API key, never an MCP server by itself. Connected for every project (Settings →
  Integrations → Services, `Data.integrations`) or for one (Settings → project → Integrations, `Project.integrations`).
  A project inherits every global one and can override it with keys of its own (badges Inherited, Overrides global,
  Project; inherited keys are read-only; Override, Revert to global). Keys go to `~/.ava/config.json` (0600, `integrations`: `*:<VARIABLE>` global, `<project id>:<VARIABLE>` for a
  project; keys an older version left in the login keychain, service `AVA Code integrations`, move there when first
  read, since the keychain asked for the password in every terminal), `ava.json` keeps only their names; Show and Copy go through `integration_reveal` (LocalAuthentication: Touch ID or the password),
  shown for 30 s. The terminals get the keys as variables. The settings pages never talk of MCP.
- A project's MCP tab has "From your integrations" (`IntegrationServers.tsx`, `servers.rs`): the servers of the
  integrations that apply, added to `.mcp.json` with `${VARIABLE}` placeholders (Add, Added, "Already in this project
  as …" → Use the integration replaces that entry). Codex reads no `.mcp.json`: `terminal.rs` passes the added ones as
  `-c mcp_servers.<id>.…`. A tracked `.mcp.json` changes in the folder only (commit it for sessions); an untracked one
  is copied into new sessions. When `.mcp.json` runs a catalog service that is not connected, the MCP view (in More)
  gets a dot and a banner (Connect, or dismiss: `Project.dismissed_integrations`). Disconnecting takes AVA's entries
  out of the projects it stops applying to; Revert keeps them.
- Railway's key also feeds the Railway tab. Integration logos from Simple Icons, else the site's icon.
- Settings has a project picker: any project's settings, integrations and history, not only the open one's.
- Crash protection: running agents are journaled; after a crash AVA offers to resume them with a prompt
  (`sessions.resume.*`).
- Skeletons and a stale-while-revalidate cache (`lib/cache.ts`) on every slow view.

### Earlier

Projects and services persisted in `ava.json` (app data dir). A service links a GitHub or GitLab repository by URL.
Settings link a GitHub account through the GitHub CLI only: Ava detects `gh` (PATH, then Homebrew and system
folders), checks it is signed in, and stores only the account (login, name, avatar) in `ava.json`. No token is
stored: each GitHub call takes one from `gh auth token`, so signing out of `gh` cuts Ava off. The project page's
"From GitHub" picker lists the account's repositories (`/user/repos`, most recently pushed first, up to 1000) and adds
one service per picked repository, named after it. Live API check: `cargo test --workspace -- --ignored`.

Project descriptions are Markdown, edited in place with `MarkdownEditor` (Tiptap 3 + `@tiptap/markdown`) and saved on
blur.

Each project has two tabs. Overview holds the description and services. Tasks is a kanban: tasks live in
`Project::tasks` (`tasks.rs`); their order in that list is the board order, and dragging a card calls `move_task`
(native HTML5 drag and drop, so the window has `dragDropEnabled: false`). A sub-task is a task with a `parentId`, two
levels deep at most (`tasks::MAX_DEPTH`, mirrored as `MAX_TASK_DEPTH`); it shows in its parent's side panel, not on the
board. Removing a service unlinks its tasks; deleting a task deletes its sub-tasks.

The app is named AVA Code; its icon is AVA, the character, in 3D: the kit in `src/assets/ava-icon-3d` (aligned WebP
layers on one 1024 canvas: backgrounds, bodies, eyes, accessories by category with colour variants, presets), synced
from the kit's PNGs with `node apps/desktop/scripts/sync-ava-3d.mjs <kit>`. The bundle icons come from the kit's
`app-icon-1024.png` on the macOS grid (`pnpm tauri icon`); the Home button stacks the chosen AVA's layers without its
ground; Discord shows the chosen preset's picture from `brand/presence/` (the original AVA for one of your own). The
designer's 2D drawings stay in `brand/` as sources only. There is no other logo. A preset is saved as `3d:<id>`; the
flat kit's old values load as the 3D AVA. The bundle identifier stays `dev.theobiet.ava` so the data folder does not move.

A project's website is set on its overview; `website.rs` fetches the favicon (the largest touch icon or icon link,
else `/favicon.ico`) once and stores it as a `data:` URL in `Project::icon`. The banner (`ProjectBanner`) is drawn from
the project id: contour rings on a flat tint mixed into the panel colour. No stored banner yet: customisation is next.

The Agents screen ports Orca's (MIT) agent logic:

- Detection: the login shell's PATH (read once), then the usual install folders; `--version` for the version.
- Accounts: an account is a folder, `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. The default account is `~/.claude` or
  `~/.codex`; added ones live in `<app data>/agent-accounts/` and symlink settings, skills and plugins to the
  default. Sign-in and "Open in Terminal" run the CLI in Terminal through a throwaway `.command` script. Removing a
  Claude account also deletes its macOS keychain item (`Claude Code-credentials-<sha256(dir)[..8]>`).
- Quota: Codex logs its limits in its session files. Claude Code hands them to its status line command, so "Track
  quota" puts a script in `~/.claude/settings.json` `statusLine` that saves the payload to
  `<app data>/claude-quota/limits/` and then runs the previous status line unchanged; "Turn off" restores it (a
  backup is kept as `settings.json.ava-backup`). On this Mac the slot holds Orca's status line, which keeps working.
- Usage: `usage.rs` parses `projects/**/*.jsonl` (Claude Code) and `sessions/**/*.jsonl` (Codex) of every account,
  deduplicates requests, and prices each one with `pricing.rs` (API list prices, long-context tiers). Files are
  cached in memory by size and mtime: the first scan of 6 GB takes about 3 s, later ones a fraction of a second.
  Dev builds are optimised (`[profile.dev]` in the root `Cargo.toml`) because unoptimised parsing is far slower.

The status bar (`components/statusbar/`, `status.rs`): quotas of each agent's active account (Claude's tap is on by
default now; turning it off is remembered in `Settings::claude_quota_off`), keep awake (`caffeinate -i -w <pid>`,
always or while a `claude`/`codex` process runs, checked every 15 s), CLI updates (npm registry `latest`, the update
runs the CLI's own `update` in Terminal), resources (`ps` trees of AVA and of each agent, cwd from `lsof`, grouped by
project) and listening ports (`lsof -iTCP -sTCP:LISTEN`, grouped by project, the rest under "Other ports").

Services read their GitHub repository (`manifest.rs`, through the GitHub API with `gh`'s token): the root manifest
(`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`) gives name, version, description and a few framework
labels; a monorepo (pnpm/npm/Lerna/Cargo/Go workspaces, or several manifests under `apps/`, `packages/`, …) lists
its packages, which "Split into sub-services" adds as services with `parent_id` and `path`. A repository is read
once, when the project view first shows the service; the row's refresh button reads it again. GitLab is not read yet.

A project has a folder on this Mac (`Project::path`), like Orca: at launch, a project without one gets the folder
below `~/Development` (and the usual code folders) whose git `origin` is one of its services' repositories, else the
one named like its website's host, else like the project. The overview shows it; its menu changes or forgets it
(AppleScript `choose folder`, no plugin). The status bar groups processes and ports by it first.

The Skills tab reads `skills-lock.json` in that folder (or, without a folder, on the first GitHub repository, read
only), shows each skill's security report from skills.sh (`/api/v1/skills/audit/<source>/<skill>`: Gen, Socket,
Snyk…; worst result wins: Clean, Review, Flagged, Not scanned), and searches skills.sh (`/api/search`; there is no
public leaderboard). Adding and removing open Terminal on `npx skills add|remove` in the folder, so the CLI asks
which agents; the list reloads when AVA comes back to the front.

A monorepo split into sub-services is replaced by them in the list: the parent stays in the data, hidden, and shows
again if every sub-service is removed. Covers: `Project::banner` (`cover.rs`), images searched on Openverse (no key;
Unsplash needs an API key, which AVA would have to store).

A file explorer sits on the right of a project with a folder (`files.rs`, `FileExplorer.tsx`): lazy tree, git
colours from `git status --porcelain`, filter, resizable, context menu (editor, default app, Terminal, Finder, paths).
The editor is the first of Cursor, VS Code, Zed, Sublime Text, IntelliJ IDEA found. Two tabs, like Orca: Files (the
tree) and Changes (the changed files, conflicts first, a click opens the file; no staging or diff yet).

The MCP tab (`mcp.rs`, `McpView.tsx`) works like Skills on the folder's `.mcp.json`: each server gets local checks
(literal secrets, unpinned `npx`/`uvx`/`docker` packages, privileged containers, `sh -c`, plain HTTP), and the MCP
Registry (`registry.modelcontextprotocol.io/v0/servers`) is searched to add one; secrets are written as `${VAR}`.

A project is linked to its folder, the folder to its `origin` repository, the repository to its services
(`folders::link_repo`, run once per project when it opens): a new project creates `~/Development/<slug>` with
`git init`; "Open an existing folder…" adds or reopens a project from a folder. The window keeps its size and place
(`tauri-plugin-window-state`). `Cargo.toml` sets `incremental = false` in the dev profile: incremental builds at
opt-level 1 sometimes failed to link and killed `tauri dev`.

The window has one light title bar (`TitleBar.tsx`): logo and "AVA", then each view's tabs and actions, put there with
`TitleBarSlot`. Tabs (`Tabs.tsx`) have a sliding pill with a slight overshoot; motion tokens (`animate-enter`, `-pop`,
`-fade`, `-slide-in`) live in `styles.css` and respect reduced motion.

The overview reads the project's GitHub repository (`repo_overview.rs`, `RepoOverview.tsx`; a selector when there
are several): description, topics, stars, forks, issues, license, then the README (sanitised, relative links and
images pointed at GitHub; it replaces the project description, which shows only without a README), and a side column
with weekly activity, releases or tags, languages, contributors and recent commits. Cached for the session, read again
after ten minutes or with the sync button. GitHub computes the activity on first request: it is asked again after 4s.

Settings are a modal over nearly the whole window, Discord-like (`SettingsModal`): the GitHub account and a search
over the sections on the left (Connected accounts, Agents, Usage and costs, Keep awake, Editor, About); agents and
usage moved there from the rail. The rail's settings button shows
the gh account's avatar. The usage-limit segments of the status bar are one popup for both agents.

Sessions (`sessions.rs`, `SessionsView.tsx`) are Orca's workspaces: a git worktree on a new branch in
`~/ava/sessions/<folder>/<name>`, made with `git worktree add --no-track -b`. Git lists them (worktrees made elsewhere
show too); `Project::sessions` keeps only the name, base, task and agent. A session can start from a task, whose title
and description become the agent's first prompt. Removing one deletes the worktree, and the branch if asked.

Agents: Claude Code, Codex, Cursor (`cursor-agent`, one account) and Antigravity (`agy`, accounts through
`ANTIGRAVITY_APP_DATA_DIR`). Usage, costs and limits are read for Claude Code and Codex only.

The rail starts with a home button (the AVA logo) above a rule: the home page (`HomeView.tsx`) shows the agents
running now and where, the tasks in progress across projects, and the projects. The title bar has no name anymore;
the traffic lights sit at (20, 22) in a 44px bar.

## Next ideas (unordered, to try)

- Design view, after v2 phase 1 is tried: phase 2, the inbox (typed asks: the agent asks the user to pick and review
  there); phase 3, visual edit write-back (a change made on the canvas goes into the source).
- Read repository metadata (default branch, last pipeline, open PRs/MRs) with the linked account.
- Link a GitLab account too, with the same picker.
- Service kinds (web, API, worker, DB) and environments.
- Project overview page: health of every service at a glance.

## Code tab, palette, appearance (December 2026)

- **Code tab**: CodeMirror 6, VS Code-like tabs (a preview tab in italics until edited or double-clicked), ⌘S, ⌘W,
  ⌃Tab. Problems from the project's linters (`lint.rs`) underline the code; the status bar counts them.
- **Explorer**: Files, Changes and Search (⇧⌘F, git grep with case, word and regex toggles). Material Icon Theme
  icons, with custom mappings in settings.json (`icons.files.associations`, `icons.folders.associations`,
  `icons.theme: "minimal"`). Context menu in Orca's manner: new file or folder, copy, cut, paste, duplicate, paths, open
  in, reveal, rename (Enter), delete to the Trash (⌘⌫).
- **⌘K palette** (⌘P files, ⇧⌘P commands), Matepedia-style. All shortcuts in `lib/commands.ts`; the macOS menu has no
  Close Window, so ⌘W closes the file.
- **Appearance**: 18 themes (`packages/theme/themes.css`), bundled fonts (Schibsted Grotesk and Fira Code by default),
  a font picker listing the Mac's fonts, text and code sizes, ligatures, zoom (⌘= ⌘- ⌘0).
- **settings.json** in the app data dir holds the settings; AVA reads it again every 2 s while in front, comments
  allowed. Keep-awake and agent settings still live in `ava.json`.
- The window saves its size and place as it moves (a `tauri dev` rebuild kills the app); the open page is remembered.
- Next: internal browser and HTML preview server, Discord rich presence (vscord-like), the global task-board MCP.
