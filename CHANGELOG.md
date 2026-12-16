# Changelog

AVA Code follows [semantic versioning](https://semver.org): each version is a git tag `vMAJOR.MINOR.PATCH`.

- **Major**: a breaking change. Data or settings from before no longer load as they were, a feature goes away, or
  something now needs to be done differently. Its notes start with a **Breaking** section saying what to do.
- **Minor**: new features, nothing breaks.
- **Patch**: fixes only.

Each release's notes are its entry below, shown on GitHub and in the app after it updates. Sections, in this order and
only when they have something: **Breaking**, **New**, **Improved**, **Fixed**. Write for the person using the app: what
they can do now, not how it was built.

To release: `pnpm bump x.y.z`, add the entry here, commit `🔖 release x.y.z`, tag `vx.y.z`, push the tag.

Two channels, picked in Settings → About → Updates:

- **Stable**: `vx.y.z` tags on `main`. Every installed copy gets them.
- **Experimental**: `vx.y.z-exp.n` tags on the `experimental` branch, published as GitHub pre-releases. Only copies on
  the experimental channel get them (and the stable versions newer than theirs). `main` takes `experimental` once it
  has been tried.

## 0.7.1-exp.5 (2026-12-16)

### Fixed

- **Importing a dashboard from Grafana 13**: Export › Export as JSON now gives a file AVA imports as it is. Grafana 13's
  default export (its newer dashboard format) was refused with "This is not a Grafana dashboard: it has no panels";
  its rows, tabs and auto grids, panels mixing data sources, transformations and variables now come in as from the
  classic export.
- **The demo's Archive dashboard** shows believable answers: its stats read their real value, months, missions and
  chains read as names, start times as times.

## 0.7.1-exp.4 (2026-12-16)

### Improved

- **GitLab's own words**: the inbox's "CI could not run" item says merge requests on a GitLab project ("CI could not
  run on 2 merge requests", "No runner on !7, !9"), and "1 pull request and 1 merge request" for a project with both. A
  multi-repo session shows a merge request as `!n`; the Services block, automation variables and the agents' board
  tools say "pull or merge request".
- **Home without an account**: "Connect an account" opens Settings › GitHub & GitLab.

### Fixed

- **Backing up the memory vault on a self-hosted GitLab** works, a GitLab on a port included: the private project is
  made, the vault is pushed with your glab sign-in, and when glab uses SSH without a key on your account it goes on
  over HTTPS. A second Back up reuses the same project, and Sync pushes your new notes.

## 0.7.1-exp.3 (2026-12-16)

### Fixed

- 0.7.1-exp.2 did not build for Windows: Windows gets its changes (OpenCode's and Kilo's usage, going on with them at a
  usage limit, chats reopened on their last model and mode) with this one.

## 0.7.1-exp.2 (2026-12-16)

### New

- **Usage and costs** show OpenCode's and Kilo's tokens and cost, at the cost each of them recorded.
- **Go on with OpenCode or Kilo** when a usage limit stops you: turn them on in Settings → Agents → Usage limits (off by
  default). They are offered after your Claude Code and Codex accounts, on the default model you set for that runtime.

### Improved

- A chat you open again goes on with the model, effort and mode it last used, even when you set a default permission
  mode in Settings.
- Open OpenCode or Kilo from Sessions starts it in Terminal with AVA's board tools, the project's rules, its environment
  and the session's ports.
- The model pickers of a project, its members and its automations list the providers of the project's own `kilo.json`
  or `opencode.json`, and its sessions get those files too. Kilo skips a project `kilo.json` that uses `{env:…}`: the
  model field says so.
- While OpenCode or Kilo waits on you in a terminal, the session's badge says what for (for example "bash: touch …"), and
  goes back to working once you answer.
- The texts about headless runs, automations and delegations name every agent, not only Claude Code and Codex.

### Fixed

- The script that opens OpenCode in Terminal holds your integrations' keys: it is now private from the moment it is
  written and removed if Terminal never ran it.
- With OpenCode or Kilo installed but never used, AVA no longer starts them every minute to read their usage.

## 0.7.0 (2026-12-16)

### Breaking

- **Hermes is gone.** Its pages are now your own Claude Code or Codex: Home › Chat talks to the agent you pick and keeps
  its conversations; that agent is the team's lead. Hermes jobs and Logs are Automations and their runs, Configuration
  is in Settings, and the Telegram and Discord connectors went with it. Stop the old container with
  `docker stop ava-hermes`. The memory's writer is now `curator` and the lead `lead`.
- **Design is now a canvas of your real app**: the mock-up editor (`design/*.design.json`) is gone. Old files stay in
  your repository but no longer open.

### New

- **Inbox**: everything waiting on you across your projects (⇧⌘I), and an Inbox per project. Decide, Defer or Redirect
  with the keyboard; "Needs you" on top, "FYI" folded below. Agents ask you their questions there, with options and the
  one they recommend, and your answer reaches them where they wait.
- **Automations and workflow rules**: AVA starts your own Claude Code or Codex headless, on your subscription, on a
  schedule or a board event, from templates, and skips a run when there is nothing to do. Rules can move a task, tag,
  assign or comment when the code ships: a pull request or merge request merged, a tag, a pipeline, a deployment.
- **More agents**: OpenCode, Kilo, Cursor and Antigravity in chats, with their own models and modes; OpenCode and Kilo
  run sessions, team members, delegations and automations too, and a Team runtime picks what members run on.
- **Agents delegate** to a child agent in its own worktree with a brief AVA checks, then reviews with the other model
  family. **Usage limits don't stop the work**: continue on another account or agent, or resume when the limit resets.
- **Sessions**: a goal per session, `/btw` side questions, their own ports and database, pop-out windows, live
  subagents, and one session over several repositories with libraries linked in.
- **GitLab, like GitHub**: accounts through the GitLab CLI (gitlab.com or your own instance), projects, groups,
  overviews, clones, merge requests with approvals, pipelines and merge trains, a primary account, and vault backups.
- **Review a pull request or merge request in AVA**: files, threads, commits, pipelines, merge options; CI checks on
  task cards, and failing CI handed back to the agent with Fix it.
- **Boards**: your own columns, sub-tasks on the board, sprints with burndown and velocity, your own properties on
  tasks and services, and a Team page drawn as an org chart.
- **Overview pages**: tabs with templates and blocks, stored in `.ava/pages/`, with monitoring from Prometheus,
  PostgreSQL or Grafana, page variables, and Grafana dashboards imported.
- **Add-ons**: core views for every project, the rest picked from a gallery.
- **Design**: live frames of your app from its dev server, sections with three variants, comments on any element,
  before and after proofs, installed-app (PWA) frames, and elements changed by hand (text, size, spacing, colours,
  resize by dragging), written back into your code as Tailwind classes.
- **Code tab**: a debugger (Node, Rust, C/C++, Python), language servers installed for you, quick fixes, merge
  conflicts and a merge editor, git in the gutter, Timeline, blame and a commit graph, tests, VS Code keybindings,
  themes and snippets, Emmet, side-by-side diffs, Problems, sticky scroll, minimap, breadcrumbs and peek.
- **A folder of many repositories opens as one project**, each clone a service.
- **AVA Code on Windows (preview)**: a self-updating installer; the work runs in WSL through AVA's own server there,
  with your choice of distro.

### Improved

- **Settings**: every page uses the wide dialog, including Usage and costs, Gitmoji, Services, Updates and GitHub.
- **Every usage limit at a glance**: one ring per limit window at the foot of the sidebar.
- **New icons** throughout the app, tidier sidebar grids, sessions sorted by activity, and thin scrollbars.
- **Less memory**: projects and browser tabs out of sight unload what they can, and idle helpers stop.
- **Shared boards never drop your edits**: a conflicting field asks Keep mine or Take the server's.
- **The website and README** show the 3D AVA and the agents AVA supports.

### Fixed

- Tooltips, menus and dialogs stay inside the window and above the built-in browser.
- Closing a chat stops everything its agent started.
- Clones on a self-hosted GitLab fall back to HTTPS with your glab login, and a failed clone explains what was tried.
- No token is stored in AVA's data, even from a remote URL that carries one.
- Windows: no frozen window, no firewall prompt, faster terminals.

## 0.7.0-exp.36 (2026-12-16)

### New

- **Several data sources per project for your Overview pages: Prometheus, PostgreSQL and Grafana.** Add, edit, test and remove them in Settings › the project › Data sources, or from a page's Sources button. Your existing Prometheus source moves into the list and keeps its token. Passwords and tokens stay in your Mac's keychain.
- **Monitoring blocks on PostgreSQL.** Write SQL with Grafana's `$__timeFilter`-style macros and see time series, stats, gauges and tables. AVA only runs statements that read (SELECT, WITH, VALUES, TABLE, SHOW, EXPLAIN), in a read-only transaction with a time limit, and Test warns you when a source signs in as a superuser so you can switch to a read-only role.
- **Grafana as a source.** A Grafana source runs your panels' queries through Grafana itself, so any database Grafana reaches works, MySQL included. A token with only the Viewer role is enough.
- **Page variables.** Pickers at the top of a page (single, multiple or All, or a text box) fill `$var` and `${var:sqlstring}`-style placeholders in every block's query, with a page-wide time range and refresh.

### Improved

- **Importing a Grafana dashboard keeps much more of it**: variables, rows, units, thresholds and per-field overrides. You map each of the dashboard's data sources to one of your project's sources once, and importing the same dashboard again updates its page instead of making a new one.
- Pages use the full width with tighter margins, and monitoring tiles have less padding.
- A stat that shows a time now reads "12 minutes ago" when its unit says so, instead of a full date.

## 0.7.0-exp.35 (2026-12-16)

### Improved

- **Windows: AVA now has its own server inside WSL, as VS Code does.** It installs itself in your distro the first time and then runs your programs, git and agents there. Starting a separate `wsl.exe` for each command is gone, so AVA is much faster and stays responsive.
- **Windows: terminals run in a real Linux terminal** inside WSL rather than through the Windows console. Output appears at once, and keys and redraws behave as they do on Linux.

### Fixed

- **Windows: no more firewall prompt, and agents reach AVA even where the firewall blocks it.** Agents in WSL now reach AVA at `127.0.0.1` through AVA's server, over a connection AVA opens itself. AVA no longer listens on WSL's network, so there is no Windows Firewall rule to allow and no admin rights to ask for.

## 0.7.0-exp.34 (2026-12-16)

### New

- **Chat with any agent you have installed.** Home's New conversation and a project's chats now offer OpenCode, Kilo, Cursor and Antigravity next to Claude Code and Codex. Their replies and thinking stream in, their tool calls show, and they ask before acting with their own choices (allow once, always, reject). You can stop a reply and reopen an earlier conversation.
- **Your agent's own models and modes in the composer.** The pickers under the message box list what the agent itself offers, including the providers you declared yourself: with OpenCode, an internal LLM from your `opencode.json` can be picked and used for the conversation. A search box appears when there are many models.
- AVA's tools (the boards, memory, your MCP servers) and its rules reach every one of these agents in the chat.
- The website and the README now list OpenCode and Kilo among the supported agents.

### Improved

- When your agents' interface is set to Chat, OpenCode, Kilo, Cursor and Antigravity sessions now open as chats too, not as terminals. Only Claude Code and Codex can switch a conversation between chat and terminal.

### Fixed

- **Closing a chat stops everything its agent started.** Kilo's and Cursor's background processes used to keep running after their chat was closed; Claude Code's helper processes are cleaned up too.

## 0.7.0-exp.33 (2026-12-16)

### Fixed

- **Clone on a self-hosted GitLab**: when your machine has no SSH key that the server accepts, AVA now clones over HTTPS with your GitLab CLI login instead of failing. The login is used for that clone only, never saved in the repository. Servers on another port, under a sub-path, or named differently in glab's settings (with or without `gitlab.`, a port, an API host) are recognised too.
- **Clone errors you can read**: a failed Clone (or "Clone N missing") opens a window with everything that was tried, what git answered and what to do next (sign in, an SSH key, a certificate, the network), with Copy and Retry.
- On Linux, the GitHub and GitLab CLIs are found when AVA is started from the desktop launcher too.

## 0.7.0-exp.32 (2026-12-16)

### Fixed

- **Windows: the window no longer freezes.** AVA ran much of its work on the thread that draws the window, and on Windows every git or agent command goes through WSL, so the window went white and "Not responding". That work now runs in the background, and short commands share a few WSL shells kept open instead of starting a new one each time, which is many times faster.
- **Windows over Remote Desktop**: panes are solid and nothing is blurred when you are connected through Remote Desktop or Windows' transparency effects are off, and animations follow Windows' animation effects again (Settings → Appearance → Motion can turn them back on). Drawing everything without a graphics card was what made it crawl.
- **Windows terminals open faster**: AVA answers the question the Windows console asks a terminal on start, which it otherwise waited up to 3 seconds for.

### Improved

- **AVA uses less memory on every system**:
  - A project you are not looking at keeps only its terminals and agents running; its other views reload when you come back. After 10 minutes out of sight, its open files close in the editor (their text and unsaved changes are kept) so their language servers stop.
  - A built-in browser tab hidden for 10 minutes unloads its page and reloads it when shown.
  - The desktop companion's window closes when you turn it off, and GitHub Copilot's server stops after 15 minutes without use.
  - A local Ollama model is freed 5 minutes after the last completion instead of 30.
  - New terminals keep 5,000 lines of history by default.

## 0.7.0-exp.30 (2026-12-16)

### New

- **OpenCode and Kilo as runtimes**: OpenCode joins the agents AVA detects, and both OpenCode and Kilo can open in sessions (Settings → Agents → Default agent), run team members, delegations, automations, `/btw` side questions and commit messages. AVA's board tools reach them, and your own `opencode.json` stays yours: its providers, internal models included, keep working.
- **Team runtime**: Settings → Agents → Team runtime picks the agent every member runs on (Claude Code, Codex, OpenCode or Kilo), and a project can choose its own. Each runtime has a default model, picked from the list `opencode models` gives or typed as `provider/model`.
- Delegate to `opencode:<provider/model>` to hand a task to a model of your own.

### Improved

- Members show the runtime they actually run on, the default one included, in the Team view, the org chart and on task cards.

### Fixed

- Side questions and reviews on OpenCode or Kilo are truly read-only: they can no longer run shell commands or edit files.
- Work done by OpenCode or Kilo is reviewed by the same agent and model, so a change made with an internal model is never sent to another provider.
- OpenCode and Kilo sessions no longer approve everything because Codex is set to never ask.

## 0.7.0-exp.29 (2026-12-16)

### New

- **GitHub and GitLab side by side**: with only GitLab connected, the sidebar's foot shows your GitLab account (avatar, @login, the GitLab mark, and the host for a self-hosted GitLab) instead of "offline". "You" on the boards, Home and the Profile page use the same account, and with no account at all the foot offers to connect GitHub or GitLab.
- **A primary account**: with GitHub and GitLab both connected, Settings → GitHub & GitLab lists your accounts with a "Make primary" button. The primary one is the one shown in the sidebar, on Home and the Profile page, and its repositories come first in the repository picker.
- **Back up the vault to GitLab**: Memory's backup creates a private project on your GitLab and pushes to it, over SSH or HTTPS as glab is set up.

### Improved

- **The words follow the forge**: a GitLab project says merge request and group, a GitHub one pull request and organization. New project offers "A group" on GitLab, the project overview has a "From GitLab" button, merge requests show as `!17` on Home and in the overview, and the Services health block, automation triggers and inbox headlines use each project's own word.
- **Profile's Repository block** suggests your GitLab repositories too and shows a GitLab repository's card.

### Fixed

- **"From GitHub" no longer lists your GitLab repositories** when only GitLab is connected: it asks you to connect GitHub first.

## 0.7.0-exp.28 (2026-12-16)

### Improved

- **AVA on Windows looks as it does on a Mac**: the sidebar, menus and sheets are glass again, the window has no Windows title bar (AVA draws its own minimize, maximize and close buttons, and its top still drags and snaps the window), and pop-out windows get the same treatment.
- **Animations on Windows**: they played nowhere when Windows' animation effects were off, as they often are in a virtual machine or a remote session. A new Motion setting in Settings → Appearance chooses: Automatic (AVA's animations on Windows, macOS's Reduce motion on a Mac), Full or Reduced. It is VS Code's `workbench.reduceMotion` in settings.json.

## 0.7.0-exp.27 (2026-12-16)

### New

- **Workflow rules**: an automation can now move a task to a column, add or remove a tag, assign someone or comment, with or without an agent run. Besides board events and CI failing, it can start "When the code ships": a task's pull request or merge request merged or closed, the first tag or release that holds the merge, the merge's pipeline passing or failing, or a deployment to a named environment. New automation → Workflow rules offers templates for your board's own columns, such as Merged → Waiting for tag or Released → Done. GitHub is read through the GitHub CLI; GitLab when its account is connected in Settings. A rule only acts on what happens after it is made or turned back on.
- **Monitoring on a project's pages**: set a Prometheus-compatible metrics source in Settings › the project › Metrics source (no sign-in, a bearer token or a user and password; the secret stays in the keychain and goes only to that server). Add time series, stat, gauge and table blocks from the gallery's Monitoring group, each with its PromQL queries, unit, thresholds and time range.
- **Import a Grafana dashboard**: from the Overview's "+" menu, paste its JSON or pick its file, check the preview, and it becomes a page. Panels AVA can't draw become notes saying what they were. The page's "…" menu exports its monitoring blocks as YAML.
- **Sub-tasks on the board**: the toolbar's Sub-tasks button hides them, shows them as their own cards with their parent's name, or nests them in their parent's card, where each one can be opened or dragged to another column. The list has the same three choices. Focus the board on one or several parents from a card's menu or Filter → Parent; views remember the focus, and with one parent focused, a new task starts as its sub-task.

## 0.7.0-exp.26 (2026-12-16)

### New

- **Sprints**: turn them on for a project in Settings → Project → Sprints. A sprint has a name, dates and a goal; start it to record what the team committed to, close it to keep its numbers and move what is left to the next one. Plan tasks from a card's menu, the list, the task's Sprint field or through agents. The Sprint view shows committed vs completed, each person's capacity, a burndown and velocity, and the board gets a Current sprint toggle and a Sprint filter. On a shared board, your capacity stays yours.
- **Pages on a project's Overview**: the Overview has tabs. Add a page from a template (Weekly, Sprint planning, Sprint review, Services health or Blank) and arrange its blocks with Customize or ⌘E: task lists, charts, counts, services with their checks, notes, links and Home's widgets. A project with a folder keeps its pages in `.ava/pages/`, versioned with the code, and agents can read and write them.
- **Review a pull request or a merge request in AVA**: the dialog has Files, Commits and Pipelines (Checks on GitHub) tabs. Read each file's diff, start, answer and resolve threads, send a thread to the agent working on the branch, open a job's log, retry or cancel a pipeline or a job. Merge opens a panel to pick the method, edit the message and delete the branch. Ready for review, Back to draft and Cancel auto-merge are in the header.
- **AVA's servers for agents**: the agents AVA starts get AVA's tools as separate servers (board, orchestrator, ask, memory, design, pages), only the ones their project's add-ons need. With the Memory add-on, agents can list, search, read and write the vault's notes. Settings → Agents shows which servers a project's agents get and why. Claude Code may ask once more to allow each of AVA's tools, now named by server.

### Improved

- **Inbox**: "Needs you" on top, "FYI" folded below (CI failed, agent stopped, usage limit). The counts and notifications follow "Needs you" only, unless you count FYI too. Filter chips by kind, remembered per project, and in Settings › Sessions › Inbox each kind can be Needs you, FYI or Hidden.
- **CI that could not run**: a pull request red only because of billing, a locked account, no runner or a cancelled run shows as one "CI couldn't run" item per project, with the cause. It no longer gets "CI failed", Fix it or a "When CI fails" run.
- **Sessions in the sidebar**: sessions with an agent at work come first, then recent ones; merged and idle ones fold into "Inactive". Sessions started for an agent carry a small robot, and a Mine / Agents' / All filter appears once a project has some.

## 0.7.0-exp.25 (2026-12-16)

### New

- **Your own properties on tasks and services**: in Settings → Project → Properties, give a project its own single or multi-selects (a market, a tier…), each with coloured options. A task shows its values as fields you edit, and below them, read-only, the values of its services ("Market (via services)"). Each service on the Overview has a chip per property. The board filters and groups by a property or by its services' values, saved views keep them, and dropping a card in a property's lane sets it. Agents read and set them by name, and shared boards carry them.
- **Add-ons**: every project has its core views (Overview, Inbox, Tasks, Code, Team). The rest (Releases, Memory, Automations, Skills & MCP, Design, Railway, Cloudflare and a new Docker view) are add-ons you pick from the gallery behind the Views header's +. Removing one hides it and keeps its data. New projects start with the core views; your projects keep the views they show. On Home, Team, Automations and Memory are add-ons too.
- **Libraries linked in multi-repo sessions**: when a session holds a library and a repository that uses it, AVA links the library in while the session lives (Node's `node_modules`, or an editable install in Python's `.venv`), so the app runs against your branch of the library, without changing a tracked file. The tile shows what is linked, the agent is told, and everything is put back when the library leaves the session.
- **GitLab merge requests**: a task's pull request field takes a merge request link. Cards, the palette and session tiles show !N, and the dialog shows its approvals and pipeline jobs, with Approve, Request changes, Merge, the merge train and Merge when the pipeline succeeds. The CI loop watches merge request pipelines and hands failing jobs' logs to the fix. Your Profile fills from a GitLab account, and a sync server can sign you in with GitLab.

### Fixed

- **Shared boards**: a task holding a value a teammate's change removed can be edited again, and updating AVA no longer sends every task of a shared board again.
- **Switching projects**: with an add-on open that the next project doesn't have, you land on its Overview instead of an empty view.
- **GitLab tokens**: a merge request link on a shared board can no longer get your GitLab token sent to an unknown host.

## 0.7.0-exp.24 (2026-12-16)

### New

- **Design: resize an element by dragging it**: select an element in a page and drag its right edge, bottom or corner. It takes that size at once, and AVA writes it in its code like any change of the panel.
- **Design: margins**: the panel changes an element's margins too, each side or both sides at once, below zero as well.
- **Design: change one button or all of them**: when an element comes from a shared component (a `Button`, a card), AVA asks whether to change the component, for every use, or only this one. A component whose classes are built elsewhere (`cva`) can now be changed on this use.

### Improved

- **Design: changes on a desktop frame keep the phone's version**: in an app written mobile first (`md:` for the larger sizes), a change made on a desktop frame is written from `md` up, so phones stay as they were.

## 0.7.0-exp.23 (2026-12-16)

### New

- **Snippets and Emmet in the Code tab**: your VS Code snippets (your own `snippets/` folder and the project's
  `.vscode/*.code-snippets`) show among the completions, with tab stops, choices and variables. Import them from VS Code,
  Cursor or Windsurf in Settings → Editor → Snippets. Emmet abbreviations expand in HTML, CSS and JSX (`emmet.enabled`).
- **Side-by-side diffs**: Git's diffs show side by side as in VS Code, inline when the pane is narrow
  (`diffEditor.renderSideBySide`). Stage or revert each change from the middle, and edit the right side and save it.
- **Compare two files**: "Select for compare" then "Compare with…" in the explorer, or "Compare the open file with…" in
  the palette.
- **Problems** (⇧⌘M): every problem the project's linters and type checker find across the folder, by file, with
  filters, refreshed after saves.
- **Sticky scroll, minimap, breadcrumbs and peek**: the Code tab pins the enclosing function or class while you scroll,
  can show a minimap (Settings → Editor), shows symbol breadcrumbs with menus, and peeks definitions (⌥F12) and
  references inline.
- **Debugger**: break on exceptions, attach to a running process, debug a single test (Vitest, Jest, pytest, cargo),
  Python through debugpy, step into code outside the project (read-only), compound configurations and background
  `preLaunchTask`s.
- **Resume when a usage limit resets**: on a limit's banner, the session's menu, the inbox or a card, pick "Resume when
  it resets" and AVA sends the agent a line to carry on two minutes after the reset, in the same terminal or chat.
  Cancel it any time; `limits.resumeAutomatically` does it for every limit.

### Improved

- **Large files**: files up to 50 MB open; over 4 MB they open as plain text so typing stays quick.
- **Pop-out windows follow their session**: a session's pop-out shows the same tabs as in the main window.

## 0.7.0-exp.22 (2026-12-16)

### New

- **Design: a page's elements in the layers**: open a frame with its arrow to see what is in its page, by component name, then by text or tag. Point at a row to outline the element in the page, click to select it. Select something in the page and its row shows too.
- **Design: see your page as an installed app**: pick "Installed app (PWA)" under "Shown as" and the frame shows the page as it opens from a phone's home screen, with the status bar, the home indicator and what your app only shows once installed. "App (PWA)" under Twins adds it beside the browser's versions, so you compare both at once. Agents can do it too.
- **Design: change an element by hand**: select an element in a page and the right panel changes its text, size, layout, padding, colours and corners. It shows in the page at once and AVA writes it in your component's own code, in Tailwind classes, without touching the rest of the file. On a phone's frame only phones change. ⌘Z takes it back. AVA tells you when the component is used in several places, and when it can't find the code it leaves the change to an agent.

### Improved

- **Design: a new twin gets its own place**: the frames it would have covered move right.
- **Design: no more white pages while they load**: a frame shows its last capture, or the outline of a page the first time, in your canvas's colour, and your page fades in once it has something to show. If it takes long, the frame says why. When the dev server isn't running, the frame says so, with Start.

### Fixed

- **Design: pages stay sharp when you zoom in**: fixed bars, scrolling areas and everything in them were stretched past 100 % instead of being drawn again (macOS).
- **Design: no more white frames on a large canvas**: pages load at any zoom (below 10 % none did, so a tall canvas opened all white), and frames that are not live show a capture of their page instead of a blank card.
- **Design: captures show the page as you see it**: a page that reads its data once open is captured after it shows it, not on its loading skeleton. Images from other sites (a CDN, avatars) are in the capture, each Next.js image is its own, and transparent logos stay transparent.
- **Design: long pages are captured whole**: a full home page no longer fails with "The page could not be drawn".

## 0.7.0-exp.21 (2026-12-16)

### Improved

- **The last Settings pages use the wide dialog**: Usage and costs shows its figures as tiles and its charts side by
  side; Gitmoji is a grid of cards; Services (and a project's Integrations) show connected services and the catalog as
  cards; Updates shows the newest version's notes beside your version; GitHub shows your repositories, stars and
  organizations beside the account.
- **The website and README show the 3D AVA**: it breathes, blinks, hops with a happy face on hover and cheers when a
  demo agent finishes, in the hero, the board, the stack and the download section; a new FAQ answers "What are the
  AVAs?".

## 0.7.0-exp.20 (2026-12-16)

### New

- **A folder of many repositories opens as one project**: "Open an existing folder…" on a folder that holds several
  clones makes one project with a service for each, found up to 4 folders down, on any host or with no remote at all. A
  `.code-workspace` in the folder is read too. Each service remembers its place in the folder, so a missing clone is
  cloned back right where it was.
- **The Team page is an org chart**: you, the Orchestrator, your bots and your people are nodes on a canvas you arrange.
  Frame them in coloured departments, drag a line from a manager to its reports, and click a node for its model, current
  task, session and every setting. Agents see their own reports first, and a delegation outside their line comes with a
  note.
- **Your own board columns**: each project can name, colour, hide and limit its columns, and give each a kind (backlog,
  todo, started, review, done), in Settings → Project → Board columns or from a column's menu. Deleting a column asks
  where its tasks go. Agents and shared boards follow; a teammate on an older AVA sees those tasks in the matching default
  column. A project that keeps the default columns sees no change.
- **An Inbox for each project**: a project's Inbox view shows only its items from Home's inbox, grouped by kind, with the
  same Decide, Defer and Redirect actions and keys.
- **GitLab, like GitHub**: connect GitLab accounts (gitlab.com or your company's instance) through the GitLab CLI in
  Settings → Connected accounts, add projects with "From GitLab", follow a GitLab group, and see a GitLab repository's
  README, languages, releases, contributors and activity in the overview. Private GitLab repositories clone with your
  glab login. A self-hosted GitHub Enterprise is recognised as GitHub.
- **One session over several repositories**: New session can pick several repositories; each gets its worktree on the
  same branch, in one folder where the agent, terminals and chats start. The sidebar shows one tile with each
  repository's changes, pull request and CI under it, Source control switches between them, and you can add or drop a
  repository later. A task can hold one pull request per repository.

- **Design: change an element by hand**: select an element in a page and the right panel changes its text, size, layout, padding, colours and corners. It shows in the page at once and AVA writes it in your component's own code, in Tailwind classes, without touching the rest of the file. On a phone's frame only phones change. ⌘Z takes it back. AVA tells you when the component is used in several places, and when it can't find the code it leaves the change to an agent.

### Improved

- **Tidier sidebar grids**: projects and sessions sit five to a row, and views can show four to a row as icons with
  their counts. Views have a header like the sessions' (list or grid, a ⋯ menu, a +), can be dragged into order, and
  hidden ones wait in a folded "Hidden" section.

### Fixed

- **No token in AVA's data**: a clone whose remote carries a user and token (`https://user:token@host/…`) is stored
  without them.

## 0.7.0-exp.19 (2026-12-16)

### Improved

- **Every usage limit at a glance**: the quota ring at the foot of the sidebar now shows each limit window of the
  agent's account as its own ring, the shortest on the outside: Claude's 5-hour and weekly limits, Codex's, and
  Cursor's three. Each ring turns amber from 80% and coral from 90%. Hover for every window's use and reset; the limits
  panel lists them shortest first. The folded sidebar shows the same rings.
- **Home's sidebar**: no more New project button on Home; the + next to Projects adds one.

## 0.7.0-exp.16 (2026-12-15)

### Fixed

- **Scrollbars are thin again**: a quiet rounded bar that shows while the pointer is over the pane, instead of the thick grey bar always there. The terminal's bar matches.

## 0.7.0-exp.14 (2026-12-15)

### New

- **Windows: choose your WSL distro**: Settings → General → WSL lists the installed distros and lets you pick the one
  AVA runs terminals and agents in (WSL's default otherwise). A project keeps running in the distro it lives in.

### Improved

- **Windows: no need for mirrored networking anymore**: in WSL's default networking, agents in WSL now reach AVA's
  boards, its editor and the shared MCP servers. Windows Firewall may ask once to let AVA Code listen on WSL's network.

### Fixed

- **Windows: terminals opened in the background start right away**, instead of waiting for you to look at them.

## 0.7.0-exp.13 (2026-12-15)

### New

- **AVA Code on Windows (preview)**: a Windows installer (`-setup.exe`) that updates itself. AVA runs on Windows and
  does the work in WSL, as Orca does: terminals, agents, git and gh run in your default WSL distro, and projects open
  from `\\wsl.localhost\<distro>\`. Install WSL first (`wsl --install`). Settings → General → WSL shows the distro
  AVA found, and whether mirrored networking is on: agents in WSL need it to reach AVA's boards and editor.

## 0.7.0-exp.12 (2026-12-13)

### New

- **Agents ask you in the inbox**: when an agent needs a decision, it asks through AVA instead of the chat. Its questions show in the inbox with their options, the one it recommends, your own answer with "Other…", and a note. Answer in a few clicks and send with ⌘↵, or skip it to let the agent decide. A Redirect on a question skips it with your note, which the agent follows.
- **Answers reach the agent where it waits**: an agent still waiting gets your answer at once. One that ended its turn gets it typed into its own terminal as soon as it is idle and you have not typed there, or reads it when it asks AVA. Works for Claude Code and Codex, in AVA's terminals, the chat and outside AVA.
- **Design: review an agent's variants**: when an agent asks for a review, "Open review" takes you to the Design view on its sections. A bar at the top shows what it asks, your star per section and your comments; add a note and send the review. A section removed since says so before you send.
- **The `ava-design` skill asks for reviews**: agents now ask you to pick between the three variants through the inbox, and follow your answer, your comments and your note.

### Improved

- **Codex keeps your own `notify`**: AVA's terminals now run your `notify` command from Codex's settings alongside AVA's own.

## 0.7.0-exp.11 (2026-12-13)

### Breaking

- **Design is now a canvas of your real app**: the mock-up editor (`design/*.design.json`, drawn shapes, tokens and code export) is gone. Old `.design.json` files stay in your repository but no longer open. The Design view now shows live pages of the session's own app, so what you review is the code itself.

### New

- **Design: live frames of your app**: start the session's dev server from the Design view (its terminal opens as a tab) and place frames of any page, at Desktop 1440 × 900 with a Phone 390 × 844 twin by default, or any preset or size. Hot reload keeps them live; frames off screen show their last capture.
- **Design: sections and variants**: group frames into sections, label them A, B and C, and star the one you pick. Agents write three variants of each screen as real pages on the session's branch, never merged.
- **Design: comment on any element**: hover and click inside a frame to select an element (its component, size, classes and layout), press C to comment on it with a capture, reply and resolve. Pins follow the element as the page scrolls.
- **Design: before and after**: capture an element before and after a change, side by side at the same scale, and attach the proof to a board task.
- **Design: the canvas works like Figma**: drag and drop or paste images, copy and paste frames, rename layers in place, nudge with the arrows, smart guides, a bottom toolbar with tooltips and keys, a shortcut sheet (?), an interact mode to click through the real page, PNG export at 1× and 2×, and a canvas background of your choice (light grey, dark grey or any colour) to judge dark designs.
- **Design: agents at work**: agents place frames, capture them to check their work, read your comments and picks, reply, and attach proofs through the `design_*` tools; their name and an outline show on what they touch. The `ava-design` skill teaches them the three-variants workflow.

## 0.7.0-exp.10 (2026-12-13)

### New

- **A debugger in the Code tab**: breakpoints in the gutter (with conditions, hit counts and logpoints), a Debug view with `.vscode/launch.json` or ready-made configurations, stepping (F5, F10, F11, ⇧F11), the call stack, variables, watch expressions, a debug console and values on hover. Node (js-debug), Rust, C and C++ (CodeLLDB) and Python (debugpy), each installed the first time you need it.

## 0.7.0-exp.9 (2026-12-13)

### New

- **Pop-out windows**: a session (its agents' terminals and chats) or a single terminal or chat opens in a window of its own (⌘⇧N, or the menus), on the same running process; the main window says where it went and can bring it back.
- **Subagents**: a panel over each agent tab lists the subagents a Claude Code or Codex session launched, live: what they do, their state, tokens, duration and last steps, with their full transcript a click away; the session's row shows how many there are.
- **Add to chat** (⌥⌘L, or the editor's new right-click menu): the selected lines go to the agent you used last, as a chip in a chat or an `@`-mention in Claude Code's terminal.
- **Pull requests in AVA**: approve, request changes and merge (or add to the merge queue) from the pull request's header; paste a pull request link into ⌘K to open it.
- **Automation templates**: dependency updates, issue triage, flaky tests, stale branches and a daily standup, ready to start from.
- **Automations skip when there's nothing to do**: a cheap check before each scheduled run (new issues, outdated dependencies, CI failures, new commits, or your own command); a skipped run spends no tokens and says why.
- **Dictation**: a live waveform, recordings of any length, and one-click setup of whisper.cpp and its model.

## 0.7.0-exp.8 (2026-12-13)

### Improved

- **New icons**: AVA now draws with the N*thing icon set (Phosphor, bold), throughout the app, in the project and service icon pickers and on the Design canvas, which gets 1,500 icons to choose from. Icons picked before keep showing; the few N*thing doesn't have yet (regex and whole-word search toggles, replace, config and shell files, slash commands) stay as they were.
- Open panels show it: the sidebar and sessions toggles are filled while their panel is open.

### Fixed

- Tooltips, menus and popovers stay inside the window: near an edge they flip to the other side or slide along it.
- Toasts, menus, dialogs and the command palette no longer hide behind the built-in browser: while one covers it, the page stands still as a picture, and toasts go to a corner the browser leaves free.

## 0.7.0-exp.7 (2026-12-13)

### New

- **Ask aside (`/btw`)**: a question about a session, in a side panel, while its agent keeps working: the answer comes from a read-only run that knows the task, the goal, the diff and the agent's last messages.
- **A goal per session**: the agent keeps going across turns until the goal is met (Claude Code's own `/goal` when it has it; otherwise AVA asks it to go on, up to a cap); the session shows the goal and its progress.
- **Sessions don't collide**: each session gets its own ports (`PORT`, `VITE_PORT` and the project's other `*_PORT`) and its own local database, in a `.env.ava` kept out of git and in its terminals, chats and runs.
- **Re-brief**: after 25 minutes of work without you, a session offers to interrupt and re-brief its agent.
- **Fewer MCP processes**: the Resources panel shows each agent's MCP servers and their memory; Skills & MCP says how many processes your sessions make and can share a server between sessions (one process, by URL), for those that keep no state per agent.

## 0.7.0-exp.6 (2026-12-13)

### New

- **Design**: a Design view per project (turn it on in Customize views) to prototype app screens as real HTML and CSS, in `design/*.design.json` in the repo. Draw frames, text, shapes, icons and images; move, resize and reorder by hand; layers, properties, tokens, code (React + Tailwind or HTML) and history panels; light and dark. An existing app's theme is read from its CSS.
- **Design: agents draw live**: agents draw and change screens through the `design_*` tools of AVA's MCP server, with an outline and their name on what they touch, a dot on the session drawing, and screenshots to check their work. The `ava-design` skill teaches them how. The design follows the selected session.

## 0.7.0-exp.5 (2026-12-13)

### New

- **Agents delegate**: a lead (Home's chat, or any agent through the boards' `delegate_task`) hands work to a child agent, Claude Code or Codex, in a worktree of its own, with a brief: what it owns, what it must not touch, the command that says it is done. When the child stops, AVA checks its changes stay inside the brief and runs that command itself, then has the other model family review the diff. Children sit under their lead in the sidebar; Team › Delegations shows each one with its checks and review, and the done rate. Caps (review rounds, handoffs) send a delegation to your inbox; Settings › Sessions › Delegations.
- **Usage limits don't stop the work**: when an agent hits its limit, the session, its task card and the inbox offer **Continue on…** another account or the other agent, in the same folder, with a prompt that hands over the task and what was done. Automations can fall back on their own.

### Improved

- **One memory**: with a vault set, Claude Code's and Codex's own memories are off in what AVA launches, and agents are told the vault is their memory. The Memory view offers to move what Claude Code had kept for a project into its vault folder.

## 0.7.0-exp.4 (2026-12-12)

### New

- **Code: your VS Code keys**: `keybindings.json` takes VS Code's format (`key`, `command`, `when`, `-command`), with 156 of its commands understood, and every key inside the editor can be changed. Settings › Keyboard: search, changed keys, conflicts, record a key, and Import from VS Code, Cursor or Windsurf (with what AVA has no equivalent for).
- **Code: VS Code themes**: import one installed in VS Code, Cursor or Windsurf, or a theme's JSON; its colours and syntax highlighting carry over.
- **Code: tests**: Vitest, Jest, pytest and cargo test are found and listed in the explorer's Tests section; run all, a file or one test (▶ in the gutter), re-run the failed ones, see a failure's message and jump to its line.

### Improved

- **Shared boards never drop your edits**: when the local sync state is missing or out of date (a restored backup, a project joined elsewhere), a field that differs keeps your value and asks: Keep mine or Take the server's; a task the server doesn't have is sent, never deleted. A reorder made offline survives the reconnection.

## 0.7.0-exp.3 (2026-12-12)

### New

- **CI on the board**: the checks of an agent's pull request show on its task card (a dot on the PR chip: running, passing, failing; "Ready to merge" once it passes in review), in the task (each check, with its link) and on the session in the sidebar. AVA asks GitHub through `gh`, more often while checks run, rarely once settled, and barely while AVA is behind.
- **Failures go back to the agent**: a failing pull request lands in the inbox with **Fix it**, which sends the failing step's log to the agent's terminal, or starts it headless on the PR's branch. An automation "When CI fails on a task's pull request" does it on its own, at most 3 times per commit.
- **Code: git in the gutter**: change bars where the file differs; click one for its diff with Stage and Revert, ⌥F5 to the next change. Source control's diff stages or reverts a change, or selected lines.
- **Code: history**: the open file's Timeline, who changed the line at the end of the cursor's line (`git.blame.inline`), and a commit graph in Source control.
- **Code: merge editor**: current, result and incoming side by side, an arrow per block, Mark resolved.
- **Code: Outline** of the open file's symbols in the explorer.

## 0.7.0-exp.2 (2026-12-12)

### Breaking

- **Hermes is gone.** Its pages are now your own Claude Code or Codex: Home › Chat talks to the agent you pick (account, folder, model), keeps its conversations and resumes them; that agent is the team's lead, with every project's board and the memory, and starts and stops team members. Dashboard joined Overview; Hermes jobs and Logs are Automations and their runs; Configuration is in Settings. The Telegram and Discord connectors went with it. The `ava-hermes` Docker container is no longer used: stop it with `docker stop ava-hermes`.
- The memory's consolidation is AVA's nightly automation; the vault's writer is now `curator`, and the lead is `lead` (old notes and messages addressed to `hermes` still load).

## 0.7.0-exp.1 (2026-12-12)

### New

- **Inbox**: everything waiting on you across your projects in one list on Home (⇧⌘I): an agent asking a permission or a question, one that stopped or failed, work to review, a blocker, a mention. Decide, Defer (later today, tomorrow, next week, a time) or Redirect (re-brief the agent), with j/k and d/f/r. A macOS notification when something new arrives while AVA is behind, and the count on the Dock icon (both can be turned off in Settings › Sessions).
- **Automations**: AVA starts your own Claude Code or Codex on its own, headless, on your subscription (API keys are left out unless you say so): every day, on some days, every few hours, or when a task enters a column, gets a pull request or is created. In each project and on Home, with each run's status, cost and transcript.
- **The memory consolidates itself**: a built-in nightly automation has your agent sort the vault's inbox and fill each project's MEMORY.md, the job Hermes did.
- **Code: language servers installed for you**: open an HTML, CSS, JSON, YAML, PHP, C/C++, Java or C# file (and TypeScript, Python, Rust, Go) and AVA offers to install its language server, in its own folder. JSON files get their schemas.
- **Code: quick fixes**: a lightbulb on the line, ⌘. for the list, "Quick fix…" on a problem, auto-imports when a completion is accepted, Organize imports (⌥⇧O) and Fix all in ⌘K.
- **Code: merge conflicts**: each side tinted, Accept current, incoming, both or base above it, Compare, ⌥F7 to the next one, a count in the status bar; Source control lists conflicted files with Mark resolved.

## 0.6.0 (2026-12-12)

AVA comes alive: the app's icon, your companion and every agent are now AVA, in 3D. Everything tried on the
experimental channel since 0.5.0.

### Breaking

- **Shared boards: sign in to the sync server once.** AVA no longer sends your GitHub token to the server: a shared
  board asks you to sign in with GitHub (a code to enter on github.com), and the server keeps its own session.
- **Agents outside AVA**: AVA's boards and editor tools now need a local key. AVA adds it to Claude Code's and Codex's
  settings at launch; restart a Claude Code or Codex session that was already open. Another MCP client copies the
  header from Settings › Agents.
- **Hermes is gone** from AVA; the shared memory vault stays.

### New

- **AVA in 3D, everywhere**: the "A" logo and the flat icons are gone. AVA is the app icon (Dock, Finder), the Home
  button, About, the console and Discord's rich presence, which shows the AVA you picked.
- **Customize AVA**: 56 bodies, 16 eyes, 20 backgrounds and 105 accessories (hats, headphones, AirPods, hoodies, shirts,
  glasses, a laptop, a book…), 48 ready-made AVAs, colour variants as swatches, and a builder with a large live preview,
  categories, search and Randomize.
- **AVA pets**: every agent has its own AVA, dressed in its Team page (or an uploaded image); one not dressed yet gets a
  look of its own. Each AVA follows what its agent does, in 16 states (coding with a laptop, reading a book, thinking,
  needs you, review, failed, sleeping, celebrating…), in Team, on the board, in chat, on Home and in the Room. The Codex
  pets, Petdex and the Face and Emoji avatars are gone.
- **The companion is AVA**: yours walks along the bottom, sits, naps, can be picked up and dropped, and asks for you
  only while an agent really does. The launch screen shows AVA alive, without a white background.
- **Views your way**: drag a project's or Home's views to reorder them, hide the ones a project does not need
  (right-click › Hide, or Customize views). ⌃1…⌃9 open them in the order listed.
- **New task opens the task dialog** with every field, and "Create another" to add several in a row.
- **Task sizes**: estimates are T-shirt sizes, XS to XL; a parent adds up its sub-tasks' sizes, shown in the column
  headers. Sub-task and checklist progress is a thin bar along the card's edge.
- **Agents keep your projects folder clean**: they are told to put worktrees in `~/ava/sessions/<project>/` and scratch
  files in `~/ava/var/<project>/`; a project's sessions offer to move worktrees left beside the repository into
  `~/ava`.

### Improved

- **Settings, wider**: pages use the larger dialog, sections side by side when there is room; Appearance was laid
  out again.
- **Your data is safer**: a daily backup (a week of them), a damaged file comes back from the latest backup, and two
  AVAs open at once no longer overwrite each other's changes.
- **A part that breaks stays in its corner**: an error in one view shows "Try again" there instead of a blank window;
  errors are written to `~/Library/Logs/dev.theobiet.ava/ava.log`.
- **Quieter in the background**: live readings pause while AVA is not in front.
- **No orchestrator opening by itself** when a project opens.

### Fixed

- Agents to resume after a restart are only the ones you left: AVA no longer offers agents of projects you had not
  opened, at every launch.
- The companion no longer shows "Needs you" all the time.
- Memory notes are no longer rewritten when opened; tables show in every Markdown field.

## 0.6.0-exp.10 (2026-12-12)

- **Code tab fixed**: since 0.6.0-exp.6 the editor showed its line numbers stacked and no text in the app (the launch screen's styles made the app refuse the editor's own). It is back, and so are the styles other parts add as they load.
- AVA's log writes out what a failed background call said, instead of "[object Object]".

## 0.6.0-exp.9 (2026-12-12)

- **The companion lets go**: it showed "Needs you" all the time, kept there by an agent's question from long ago, a blocked member, or a member no agent runs any more. It now asks for you only while a chat asks something or a running agent has just asked, and it naps after twenty quiet minutes.

## 0.6.0-exp.8 (2026-12-12)

- **A cleaner AVA kit**: hoodies reshaped, headphone bands fitted to the head, the astronaut helmet clears the tail, the overalls' straps reach the body; new AirPods Pro and a sage button-down shirt, with their colour swatches in the builder.
- **Agents keep your projects folder clean**: every agent AVA starts (Claude Code, Codex) is told to put its worktrees in `~/ava/sessions/<project>/` and its screenshots and scratch files in `~/ava/var/<project>/`, never next to the repository.
- **Move a worktree into ~/ava**: a project's sessions offer to move worktrees left beside the repository into `~/ava/sessions/<project>/` (`git worktree move`); sessions and tabs follow. One locked or open in a terminal stays, and says why. Orca's and Claude Code's own worktrees are left alone.

## 0.6.0-exp.7 (2026-12-12)

### Breaking

- **Shared boards: sign in to the sync server once.** AVA no longer sends your GitHub token to the server: a shared board asks you to sign in with GitHub (a code to enter on github.com), and the server keeps its own session. Servers updated with this version refuse older AVAs (0.5 and earlier 0.6 pre-releases).
- **Agents outside AVA**: AVA's boards and editor tools now need a local key. AVA adds it to Claude Code's and Codex's settings at launch; restart a Claude Code or Codex session that was already open. Another MCP client copies the header from Settings › Agents.

### New

- **Task sizes**: estimates are T-shirt sizes, XS to XL, instead of hours; a parent adds up its sub-tasks' sizes as points, shown in the column headers. Existing estimates became sizes.
- **Progress on the card's edge**: sub-tasks and checklist progress is a thin bar along the bottom of cards and list rows (the numbers on hover).
- **Agents fill in tasks**: they are told what a task is missing (size, tags, assignees…), take the tasks they start, and sub-tasks get their parent's tags.

### Improved

- **Your data is safer**: AVA keeps a backup of its data every day (a week of them); a damaged file comes back from the latest backup; two AVAs open at once (the app and a dev build) no longer overwrite each other's changes; fields from a newer AVA are kept.
- **A part that breaks stays in its corner**: an error in one view or tab shows a "Try again" there instead of a blank window.
- **A log for when things go wrong**: `~/Library/Logs/dev.theobiet.ava/ava.log`, with errors that used to vanish; a few failures you trigger (opening a link, Simulator, Finder) now say so.
- **Quieter in the background**: status bar readings, Docker, usage and other live views pause while AVA is not in front; shared boards stay idle while nothing changes.
- **Shared boards** keep the changes the server refused, and everything they need, across a restart.
- Markdown view, the list's columns and the Simulator's device are now settings (settings.json), kept with your other preferences.

## 0.6.0-exp.6 (2026-12-12)

- **AVA pets**: every agent has its own AVA, dressed from the 3D kit in its Team page (an AVA tab with Customize and Another, or an uploaded image). One not dressed yet gets a look of its own that stays. The Codex pets, Petdex and the Face and Emoji avatars are gone.
- **16 states**: idle, walking, jumping, waving, happy, sad, crying, coding (laptop), reading (book), thinking, needs you, review, failed, sleeping, celebrating; each AVA follows what its agent does, in Team, on the board, in chat, on Home and in the Room (coding at the desks, reading in the library, sleeping in the dormitory).
- **The companion is AVA**: your app icon's AVA (or one of its own in Settings › Companion) walks along the bottom, sits, naps, can be picked up and dropped, and follows your agents' mood. Settings › Companion shows every state and each agent's AVA.
- **Launch screen**: AVA alive, without the white background.

## 0.6.0-exp.5 (2026-12-12)

- **Settings use their width**: every page fills the wider dialog, its sections side by side when there is room (General, Sessions, Editor, AI completion, Terminal, Git, Browser, Simulator, Dictation, Discord…), one column when the window is small.
- **The views fill the sidebar again**: since exp.4 the rows of a project's views had shrunk to their text.
- **No orchestrator opening by itself**: opening a project no longer starts an orchestrator session on main (the setting is gone).
- **Agents to resume are the ones you left**: AVA kept offering agents of projects you had not opened since, at every launch, even after you dismissed them. The list is read once at launch now.

## 0.6.0-exp.4 (2026-12-12)

- **Views your way**: drag a project's or Home's views to reorder them (full sidebar or folded rail), hide the ones a project does not need (right-click › Hide, or Customize views: a checkbox and a handle per view, Reset to default). New projects show Railway and Cloudflare once connected. A hidden view still opens from ⌘K.
- **^1…^9 follow the sidebar**: they open the 1st…9th view as listed, in a project and on Home; each row shows its shortcut; next / previous tab follow the same order.
- **New task opens the dialog**: the toolbar button, C, a column's or group's + and ⌘K › New task open a creation dialog with every field (title, description, status, type, assignees, priority, estimate, parent, tags, service). "Create another" (remembered) keeps it open, clears the title and description and keeps the rest, with a "Created STO-22" link.

## 0.6.0-exp.3 (2026-12-12)

- **Settings, wider**: the Settings dialog uses up to 1280 × 860 px.
- **Appearance, laid out**: Theme (mode cards, then a compact grid of editor themes), Interface (accent, project light, translucency, density), Fonts and size, and App icon: your current icon with Customize, the presets (Show all 48), the Gallery and your own backgrounds, each in its own section.
- **Customize AVA, redone**: a dialog of its own with a large live preview, Randomize and Reset; Background, Body, Eyes and Accessories with tiles that show the part itself (the face for eyes, the head for a hat…); accessories by category with counts, a search, what AVA wears as removable chips, colours as swatches; Cancel and Use this icon; arrows, Enter and Esc.

## 0.6.0-exp.2 (2026-12-12)

- **AVA in 3D, everywhere**: the old flat AVA icons and the Flat / 3D switch are gone. The app icon (Dock, Finder), the Home button, the favicon and the sync console are the 3D AVA; a flat icon you had chosen loads as the 3D AVA.
- **A much bigger AVA kit**: Settings › Appearance › App icon › Customize has 56 bodies (colours, gradients, patterns, materials), 16 eyes, 20 backgrounds and 103 accessories in seven groups (head, face, ears, neck, torso, in hand, around), colour variants as swatches, and 48 ready-made icons.
- **Discord shows your AVA**: the rich presence picture is the icon you picked (the original AVA for one you built yourself).
- **Sidebar**: no more New session button in a project (start one from the sessions' +).

## 0.6.0-exp.1 (2026-12-12)

- **No more "A" logo**: AVA, the character, is the app's icon (Dock, Finder, every size), the Home button, About, update notices, the console, Discord and the demo. Settings › Appearance › App icon drops the Classic "A" icons; the Gallery pictures and your own backgrounds now carry AVA on top. A saved "A" icon loads as its AVA equivalent.
- **AVA in 3D**: App icon starts with a Flat / 3D switch. 3D has its own ready-made icons and a builder (background, body, eyes, accessories by category with colour swatches); the Home button follows the AVA you pick.

## 0.5.1-exp.1 (2026-12-12)

### Fixed

- **Hermes's nightly memory consolidation** now processes the inbox. Its file tools could not write in the vault, and
  it was told to re-read sources that only exist on your computer (a Claude Code session, for example), so no proposal
  was ever promoted. Existing installs are updated the next time AVA sees Hermes running, without a restart; what you
  or your agents changed in the vault's skill stays.
- **Memory notes**: opening a note no longer rewrites it. Its YAML properties stay as they are and its tables are kept
  when you edit it; before, a click in a note and out again could break the first and delete the second.
- **Tables** show in every Markdown field (tasks, notes, messages).

## 0.5.0 (2026-12-12)

AVA Code is now the collaborative agentic OS: any agent, one board, one memory. Everything tried on the experimental
channel since 0.4.0. New website: https://meetava.dev.

### New

- **Orchestrators**: each project with a folder gets an Orchestrator session on main that leads its board and team:
  it creates and gives tasks, and starts, stops and restarts members, each in a session of its own on its task. Agents
  start members themselves (`start_member`, `stop_member` on the boards' MCP server); a task the orchestrator or
  Hermes gives starts its member at once.
- **Annotate the page for your agent**: in the built-in browser, Select (⇧⌘C), click elements, type what should
  change; the Notes panel shows each element and, on React, Vue or Svelte dev builds, its component and file:line.
  Send pastes them all in one message into the session's agent.
- **Resource watchdog**: when CPU or memory is critical, new agents wait in line ("Waiting for resources", Start
  anyway, Cancel) and start one by one when there is room again. The status bar shows the state and the queue;
  Settings › Sessions › Resource watchdog sets the limits.
- **Railway as a canvas**: services, databases and volumes with their references, environments, deployments with
  failures in red, Build and Deploy logs that follow live, "Copy for an agent", Redeploy, Restart and Roll back,
  metrics; failing services on the Overview.
- **Cloudflare tab**: the project's zone (overview, traffic, SSL/TLS, Always use HTTPS, Development mode, cache purge),
  DNS records, R2 buckets and files, Workers & Pages deployments.
- **AVA, the mascot**: it breathes, blinks and follows your pointer on Home, sleeps in an empty Code tab and thinks
  while an icon is drawn. Settings › Appearance › App icon has 30 AVA icons and a builder (background, body, eyes,
  accessories) for the Dock.
- **Code tab, full height**: the tab strip is the top row, + follows the last tab, and an empty pane offers Go to file,
  Search in files, a terminal, the browser, the simulator and every installed agent.
- **Sync server console**: the sync server's page is a full console for its owner and admins (overview, projects,
  people, costs, activity, settings). When a server collects it, AVA reports what your agents spend in its shared
  projects (tokens and estimated cost per day, never what they write).

### Changed

- **Integrations' keys** live in `~/.ava/config.json`, readable by you only, instead of the macOS keychain: no more
  password in every terminal. Keys saved before move there when first read. They now work on Linux too.
- **Team**: a member the orchestrator starts works in its own session; started without a task, it reads its messages
  and gets to work.
- **Chat**: a conversation moved from the terminal to the chat shows everything said in the terminal; its side panel's
  Terminal opens again, and files outside the project open read-only.
- **Sessions**: opening a session clears its bell; in a project of several repositories, each session shows its
  repository.
- **Linux**: texts say "this computer" and "the system" where macOS says Mac.

### Fixed

- Resuming many agents after a restart: the list scrolls and its buttons stay in reach (Choose all / none, Esc).

### Removed

- The Open in Cursor button in the project's title bar.

## 0.5.0-exp.11 (2026-12-11)

- **Resuming many agents**: when AVA restarts with a long list of agents at work, the list scrolls and Not now / Resume stay in reach; Choose all / none, and Esc for Not now.
- **Demo**: the browser demo's agents now take board tasks, work in their own session, open a pull request and move the card to review; the orchestrator starts members; Hermes answers across projects. They play the website's new end-to-end clips.
- **Website and README**: AVA Code, the collaborative agentic OS, at meetava.dev: a live board demo, end-to-end clips and AVA in the hero.

## 0.5.0-exp.10 (2026-12-11)

- **Sync server console**: the sync server's page is now a full console, in AVA's look, for the server's owner and admins. **Overview**: shared projects, people, open tasks, agents working now and the agents' cost over 30 days, with what is happening, live. **Projects**: each project's members, board by status, who works on what, activity and cost. **People**: everyone on the server, their projects, last activity and cost, and who may use the server. **Costs**: tokens and estimated cost by project, person, agent, model and period. **Activity**: every move on the boards and every access change, filterable. **Settings**: whether the server collects agents' usage, and its admins.
- **Sharing: agents' usage**: when a sync server collects it, AVA sends it what your agents spend in its shared projects, every hour: tokens and estimated cost per day, never what they write. Settings › Sharing says so.

## 0.5.0-exp.9 (2026-12-11)

- **Annotate the page for your agent**: in the built-in browser, Select (⇧⌘C) outlines the element under the pointer; click it, type what should change, and a numbered marker stays. The Notes panel lists every note with the element and, on React, Vue or Svelte dev builds, its component and file:line. Send to Claude (or Codex…) pastes them all in one message into the session's agent.
- **Resource watchdog**: AVA watches CPU, memory pressure and swap. When the machine is critical, new agents wait in line ("Waiting for resources", why, their place, Start anyway, Cancel) and start one by one when there is room again; sessions, the board, orchestrators and Hermes all go through it. The status bar turns amber or coral, its panel shows CPU, memory, swap, the agents' share and the queue. Settings › Sessions › Resource watchdog: on/off, most agents at once, thresholds.

## 0.5.0-exp.8 (2026-12-11)

- **AVA comes alive**: the mascot breathes, blinks and follows your pointer next to the Home greeting; it sleeps in the Code tab when nothing is open, looks around when no task matches the filters, and thinks while Codex draws an icon background. Five Lottie animations (idle, look, happy, thinking, sleep), still under reduced motion.

## 0.5.0-exp.7 (2026-12-11)

- **AVA app icons**: Settings › Appearance › App icon has AVA, the mascot, in 30 ready-made icons (Pearl, Night shift, Hacker, Royal, Star cadet…) and a builder: pick the background, the body (colours, gradients, holographic, glass, chrome, galaxy, pixel…), the eyes, and accessories (t-shirt, hoodie, cap, beanie, crown, headphones, glasses, scarf, laptop…), with a live preview and Randomize. The Dock icon changes at once and stays at the next launch.

## 0.5.0-exp.6 (2026-12-11)

- **Team**: a member the orchestrator starts works in its own session, on its task: it no longer ran on main, where its state showed as needing you. Started without a task, it reads its messages and gets to work instead of waiting at an empty prompt. The orchestrator always opens on main, whichever session is on screen.
- **Chat**: a Claude Code conversation moved from the terminal to the chat shows everything said in the terminal.

## 0.5.0-exp.5 (2026-12-11)

- **Code: the full height**: no more "Project > Code" bar; the tab strip is the top row, level with the sidebar, and the right-panel toggle and ⋯ menu sit at its end. The window still drags from the strip's empty part.
- **Code: + after the last tab**, and it stays visible when the tabs overflow.
- **Code: a launcher when nothing is open**: Go to file, Search in files, new terminal, browser, simulator and each installed agent (Claude Code, Codex, Cursor…), from the same list as the + menu, with their shortcuts.

## 0.5.0-exp.4 (2026-12-11)

- **Cloudflare tab**: the project's zone (matched from its website, or picked): plan, name servers, registration, traffic over 24 hours or 7 days, SSL/TLS mode, Always use HTTPS, Development mode, cache purge; DNS records (add, edit, delete, proxied); R2 buckets and their files (create, upload by drag and drop, download, delete, public URL); Workers & Pages deployments. Uses the Cloudflare integration's API token.
- **Railway: the environment as a canvas**: a node per service, database and volume with the references between them, an environment switcher, pan, zoom and Tidy. A service's panel lists its deployments (failures in red), Build and Deploy logs with search that follow the build live, "Copy for an agent" to hand a failure to Claude or Codex, Redeploy, Restart and Roll back, variable names, domains, volume and 24-hour metrics. The tab header and the Overview show failing services and open the last failure's logs.

## 0.5.0-exp.3 (2026-12-11)

- **Orchestrator**: each project with a folder gets an Orchestrator session on main, opened with the project and back when you close it. It leads the board and the team with every permission: it creates and gives tasks, and starts, stops and restarts members. Its writes to other projects' boards follow Settings › Integrations (who writes where).
- **Team**: agents start members themselves (`start_member`, `stop_member` on the boards' MCP server), in a session of their own on their task, without taking you away from where you are. A task the orchestrator or Hermes gives starts its member at once.
- **Tasks**: a card shows when a member stopped before finishing: its session ended while its task is still in progress.

## 0.5.0-exp.2 (2026-12-11)

- **Integrations: no more password in every terminal**: the keys live in `~/.ava/config.json`, readable by you only, instead of the macOS keychain; keys saved before move there the first time they are read (the keychain asks one last time). Integration keys now work on Linux too.
- **README and website**: new screenshots and clips of 0.4.0.

## 0.5.0-exp.1 (2026-12-11)

- **Sessions**: opening a session clears its bell (a question still waits for its answer); in a project of several repositories, each session shows which repository it is on.
- **Chat side panel**: its Terminal opens again (it refused every project's folder), and a file the agent changed outside the project's folder opens read-only, labelled with its full path; anything else outside says to add its repository to the project.
- **Linux**: texts say "this computer" and "the system" where macOS says Mac.
- **Removed**: the Open in Cursor button in the project's title bar.

## 0.4.0 (2026-12-11)

Everything tried on the experimental channel since 0.3.0.

### New

- **A new look**: one floating layer of glass over a calm canvas, lit by the project you are in, with Geist type, an
  iris accent and short motion. Settings › Appearance adds Accent, Project light, Translucency (Glass, Subtle, Solid)
  and Density, plus a gallery of new app icons.
- **A new sidebar**: Home is a button of its own, and the selected project is filled with its own colour. Every view of
  a project is always listed (Overview, Tasks, Code, Releases, Memory, Team, Skills & MCP, Railway). Sessions show as
  a list or a grid, and the Claude, Codex and Cursor limits are coloured rings with each provider's logo. Fold it
  (⌥⌘B) to an icon rail that shows only your current project; click it to unfold the others. Red ?, bell and spinner
  badges tell you which session or project has a question, needs you or is working.
- **Home as a dashboard**: a greeting with what's up next, today against your goal, streak, level and badges, shipped
  tasks, agents at work, what needs you, projects in flight, activity, usage and cost, and a heatmap. Customize moves,
  resizes, adds and removes widgets. The profile page is edited the same way and has more widgets (Map, Music,
  Video, Post, Booking, stacks you build yourself).
- **Project Overview**: the cover with motion, a Notion-like icon picker for projects and services, rename by clicking
  the name, and a Releases tab listing every version with its release notes and the tasks that ship in it.
- **Projects of several repositories, or a whole GitHub organization**: pick one repository, several or an
  organization when you create a project, or turn an existing project into one. New repositories of an organization
  are suggested, missing clones are one click away, and the Overview and Releases can show one repository or all.
- **Sessions of their own**: each session keeps its own tabs and splits, and shows when its branch is merged or
  stale. A tab group's + opens your coding agents too (Claude Code, Codex, Cursor, Antigravity, Kilo), and a file
  dropped on a terminal types its path.
- **Chat or terminal for agents**: Claude Code and Codex can open as a chat (streamed replies, folded tool calls,
  permission cards, an Orca-like composer, a side panel with activity, changes and terminal) instead of the CLI.
- **Bots, Team, Room and pets**: make bots once (a Developer, a Reviewer…) and add them to a project's Team, where
  each member runs as itself on a task. Agents say what they do, talk to each other and ask for your review; every bot
  has a face. A 3D Room shows each agent's pet at work, and a petdex.dev companion follows your agents' mood.
- **Tasks board**: assignees among people and bots, task types, estimates that add up, task keys (`STO-12`), tasks that
  block others, WIP limits, swimlanes, keyboard navigation, cards that show the agents working on them, and columns
  that fold. A project's History lists who changed what.
- **Shared boards**: share a project's board from Settings › Sharing on a sync server. Teammates join with a link and
  see the same tasks live, agents claim a task before working on it, and the board is read-only when offline or as a
  viewer. A server can be private, with an admin page, and is set up from its own page with GitHub.
- **Integrations**: connect Railway, Supabase, Linear, Notion, Stripe and more once with an API key, for all projects or
  one. Agents get the keys and the services' MCP servers, and Hermes too. A Railway tab shows deployments and cost.
- **Hermes**: its own tabs in Home (Chat, Dashboard, Automations, Logs, Memory, Configuration), a one-click set-up as
  the orchestrator of your projects, a first meeting, a live console, providers and integrations.
- **Code**: Cursor or GitHub Copilot, on your own plan, write ghost text and answer Ctrl+K, which shows its answer as a
  diff before changing anything. Claude's proposed edits are accepted or rejected under each change.
- **Usage and settings**: a usage ring in the title bar for every agent, with today's estimated cost; Terminal and
  Browser settings; a macOS permissions page; a task manager with charts; a Simulator tab for iOS and Android.
- **Memory like Obsidian**: a folder tree, graph, backlinks, `[[wikilinks]]` and a quick switcher (⌘O).
- **AVA Code on Linux (Ubuntu)**: an `.AppImage` and a `.deb` that update themselves.
- **Right-click menus** almost everywhere, and Discord presence on par with vscord.

### Changed

- Changes in Settings, chat, memory, team, the profile and the task window show at once and roll back with a toast if
  saving fails.
- Scrollbars are thin and quiet; experimental builds are for Apple silicon only.

### Fixed

- Shared boards no longer refuse comments from GitHub, Hermes or bots, and say why when a change is refused.
- Hermes's dashboard opens and signs itself in, and installing Hermes no longer fails on Docker's credential helper.
- A split stays a split when you come back to a session.
- External links open in your browser, and the profile no longer blanks the app after an update.

## 0.4.0-exp.42 (2026-12-11)

- **Multi-repo projects: one repository or all of them**: the Overview's header has a repository menu (each repository, or All repositories). On All, the header sums the open pull requests and shows the last push, the side column adds up stars, forks, issues and languages and lists each repository's latest release, and the README is the organization's profile README (`.github/profile/README.md`). Releases opens on All repositories: every repository's releases by date, each labelled with its repository.

## 0.4.0-exp.41 (2026-12-11)

- **Projects of several repositories, or a whole GitHub organization**: New project starts with a choice (a repository, several, an organization). An organization's repositories come in at once (archived ones and forks left out unless you tick them), and the ones it creates later are suggested on the Overview. Repositories from anywhere can join any project; missing clones are one click away (Clone, Clone N missing).
- **Turn a project into a multi-repo one**: Add repositories… and Follow a GitHub organization… in the project's menu and Settings › Project; nothing moves on disk, and unfollowing keeps the repositories.
- **One repository at a time where it matters**: New session asks which repository, Source control, the status bar and Releases follow a repository switcher. One-repo projects look as before.

## 0.4.0-exp.40 (2026-12-11)

- **Shared boards: no more refused changes**: comments and activity written by GitHub (people from a pull request), Hermes or a bot now reach the sync server under your account (`you/github`, `you/hermes`, `you/code-reviewer`); the history refused so far is sent again on launch. If the server ever refuses a change, the board's banner has Details: which task, which field, and why.

## 0.4.0-exp.39 (2026-12-11)

- **AVA Code on Linux (Ubuntu, x86_64)**: every release now ships an `.AppImage` and a `.deb`, and Linux copies update themselves. Shortcuts show Ctrl, files open with the system's apps and terminal, the window is opaque instead of glass. Not on Linux yet: dictation (unless `whisper-cli` is installed), integration keys (macOS keychain), iOS simulators; the folder picker needs `zenity`.

## 0.4.0-exp.38 (2026-12-11)

- **Nicer scrollbars**: thin and rounded, with no grey track, quiet until you hover them; a side column that sticks while you scroll (Overview, Hermes, profile) shows no second bar.

## 0.4.0-exp.37 (2026-12-11)

- **Sidebar marks back to 28 px**: project logos, sessions, rings and your avatar are one size again, a little larger, in the open sidebar as in the rail; a shared project's badge is readable.

## 0.4.0-exp.36 (2026-12-11)

- **Every view of a project in the sidebar**: Overview, Tasks, Code, Releases, Memory, Team, Skills & MCP and Railway are always listed; the More menu is gone.

## 0.4.0-exp.35 (2026-12-11)

- **The sidebar keeps one size everywhere**: full or folded is a single choice (⌥⌘B), remembered; the Code tab no longer folds it on its own.

## 0.4.0-exp.34 (2026-12-11)

- **One size in the sidebar**: project logos, session marks, the usage rings, Home, the + and ⌘K buttons and your avatar share one smaller scale: 24 px in the open sidebar, 28 px in the rail.
- **The folded rail shows only your current project** (Home on Home). Click it, or press Enter or ↓, and the other projects, folders and New project unfold below like a shutter; it folds back when you pick one, click elsewhere, press Escape or leave it for 4 seconds. A dot on the logo tells you when a hidden project has a question or needs you.

## 0.4.0-exp.33 (2026-12-10)

- **A sync server you set up from its page**: a new server prints a setup code in its logs; open its address, enter the code and sign in with GitHub to become its owner. No secret or variable to configure.
- **Its address says what it is**: the server's home page explains how to connect AVA Code to it, or how to finish its setup, instead of an error.
- **Admins**: the owner adds and removes the people who manage who may use the server, from the admin page.

## 0.4.0-exp.32 (2026-12-10)

- **Home is a dashboard**: full width, built from the profile's widgets: a greeting with what's up next, today's ring against your goal, streak, level and the next badge, shipped tasks, agents at work, what needs you, projects in flight with sparklines, activity, usage and cost, heatmap. Customize moves, resizes, adds and removes widgets; the layout is saved (and Hermes will be able to arrange it).
- **Agents show their provider's logo** (Claude, Codex, Cursor, Kilo, Antigravity…) with a state dot; faces are for bots, with a provider badge. Agents at work lists real sessions only, in plain words.
- **Activity badges** on sessions and projects: a red ? when an agent asks, a bell when one needs you, a spinner with a count while they work. The folded rail shows project logos at Discord's scale and view icons at VS Code's.
- **Project Overview**: the cover is back, with motion that draws the cards in; a Notion-like icon picker (emoji, icon and colour, your image) changes a project's or a service's icon; rename a project by clicking its name or "Rename…" in its menu. Side columns stick while you scroll on the Overview, Hermes and the profile.
- **Board**: each column scrolls on its own; a task moved to In progress gets an assignee (you, or the bot that moved it).
- **App icons**: a gallery of new icons in Settings › Appearance, laid out across the page.
- **Fixes**: external links (VirusTotal in a release…) open in your browser; the Hermes dashboard has rounded corners; Docker, Discord, Railway, Ollama and Copilot show their logos; the chat side panel caps the tool calls list with its own scrollbar.

## 0.4.0-exp.31 (2026-12-10)

- **Sidebar**: Home is a button of its own showing your app icon (generated ones too) and lists its views (Overview, Team, Chat, Dashboard…); the selected project is filled with its own colour; the limits are coloured rings with each provider's logo; folding leaves an icon rail; sessions show as a list or a grid; Settings › Editor › Explorer side puts the file explorer left or right on every tab.
- **Fewer tabs**: Team holds the Room, Skills and MCP share one tab, the Sessions tab is gone (New session, Bring in worktrees and Remove merged live in the sidebar, its menus and ⌘K).
- **Chat**: the side panel is open by default; an Orca-like composer (attach files and images, permission mode, model and effort, context ring, dictation, send/stop; machine, folder and branch underneath). Hermes' chat uses the same thread, composer and panel, its conversations listed in the sidebar.
- **Bots**: every bot has a face (old ones too); the avatar picker keeps each choice; a bigger two-column dialog with Advanced open; "Generate with Codex" draws an avatar. The Room explains itself and shows who each creature is and what it does.
- **Board and sessions**: empty columns start folded; sub-tasks' assignees roll up to the parent; a renamed session keeps its name; the pet can be dragged anywhere in the window.

## 0.4.0-exp.30 (2026-12-10)

- **Integrations are connections**: a service is connected with its API key, for all projects or for one. A project inherits those for all projects (badge "Inherited") and can use keys of its own ("Overrides global", "Revert to global"). Keys stay masked; Show and Copy ask for Touch ID or your password.
- **MCP servers from your integrations**: a project's MCP view lists the servers of the services it is connected to, to add to its `.mcp.json` in a click (Codex gets them too). When `.mcp.json` already runs a service that is not connected in AVA, the MCP view shows a dot and offers to connect it.
- **Hermes**: Home › Configuration › Integrations gives Hermes a service connected for all projects: its MCP server, its key in Hermes's terminal for the service's CLI, or both.
- **Railway**: the project list shows the projects of every workspace, not only your personal ones.

## 0.4.0-exp.28 (2026-12-10)

- **A new look across the app**: one floating layer of glass over a calm canvas, lit by the project you are in. Geist type, an iris accent, plates for content, short motion. Settings › Appearance adds Accent, Project light, Translucency (Glass, Subtle, Solid; solid when macOS reduces transparency) and Density.
- **The sidebar**: your projects as a row of squircles on top, New session, ⌘K, the project's views, its sessions as creatures (their eyes say working, waiting for you, done or idle), and the Claude, Codex and today counters at its foot. In a code session it folds into a narrow rail.
- **Home**: one stat strip, the agents at work, what needs you, your projects, then the activity.
- **Overview**: no banner (bring it back from "Cover and colour"), in flight, services and README, with time, release and team on the side.
- **Board**: quiet cards with the agent working on them at their foot, columns that fold (Done starts folded), the tools in the title bar.
- **Chat**: one centred column, tool calls folded into a line, a glass composer, a side panel with Activity, Changes and Terminal.
- **Code**: explorer on the left, editors and terminal on plates; Claude's proposed edits can be accepted or rejected right under each change.

## 0.4.0-exp.27 (2026-12-10)

- **Right-click menus** on sessions, projects, board cards and list rows, code and terminal tabs, files, services, memory notes, team members, bots, profile widgets and chat messages; Shift+F10 opens them from the keyboard. Sessions can be renamed.
- **Instant changes** in Settings, chat, memory, team, the profile and the task window: they show at once and roll back with a toast and Retry if saving fails.
- **A GitHub star nudge**, rarely: after a few days of use, once; "Later" waits three weeks.
- **Room:** leaving it no longer throws; local images load.

## 0.4.0-exp.26 (2026-12-10)

- **Board cards:** a clearer layout; choose the fields a card shows (Display › Card fields, saved with the view); sub-task progress is a thin bar along the card's bottom edge; a card shows the agents working on it (spinner, provider icon, +N), whatever its column, and clicking lists them.
- **Companion:** the pet stays in AVA's window by default; "Roam the desktop" in Companion settings lets it out. No tooltip on hover.
- **Tasks:** switched-off bots are no longer offered as assignees; list rows have a right-click menu.

## 0.4.0-exp.25 (2026-12-10)

- **Shared projects:** a sync server can be private. Its admins sign in with GitHub at `/admin`, choose who may use it (GitHub accounts, or everyone in an organisation) and read what happened: sign-ins refused, projects created, people joining, roles changed. Someone the server does not let in sees why, and their shared projects wait offline instead of disappearing.

## 0.4.0-exp.24 (2026-12-10)

### New

- **Integrations for all your projects.** Settings › Integrations › Services: connect Railway, Linear, Notion, Stripe…
  once for every project. Every terminal gets the keys, Claude Code gets the MCP server in all projects, and Hermes gets
  them too. A project can still use a key of its own (Settings › your project › Integrations), which wins there.
- **Any project's settings.** The Project section of Settings has a picker: switch between your projects' settings,
  integrations and history without leaving Settings.

## 0.4.0-exp.23 (2026-12-10)

- **Profile:** the page no longer blanks the app when it was cached by an older version; a widget that fails now says so in its tile while the rest stays usable.

## 0.4.0-exp.22 (2026-12-10)

- **Usage:** Cursor's real limits (Cursor Models, Other Models, plan) get a ring in the title bar, and each provider has a switch in the usage panel to show or hide it there.
- **Chat:** tables and every Markdown construct read well; `/` commands and `@` files complete in the composer; a side panel lists the tool calls, the agent's processes and a terminal.
- **Settings:** clear categories, plain wording ("Tab completion"), wide pages where needed, agent cards with logos, terminal vs chat previews, a Simulator page, Railway linking easy to find, a Companion gallery.
- **Memory:** an Obsidian-like graph around the open note, and the note tree folds and sits on the right like the Code explorer; wikilinks work in a project's memory.
- **Companion:** the pet draws its real sprite and lives on the desktop, bottom right of the screen.
- **Room:** cleaner furniture, a built-in bookcase and a cushion bed per pet.
- **Bots:** a simple creation dialog with an avatar; global bots are on in every project, with a per-project switch; import the bots of an old Hermes setup.
- **Board:** assignees picked among people and bots, task types (Epic, Feature, Bug, Improvement, Chore), estimates in hours that roll up to parent tasks.
- **Profile:** stacks you build yourself, Map, Music, Video, Post and Booking widgets, a sticky identity column.
- **Everywhere:** changes show at once and roll back with a toast (and Retry) when saving fails.

## 0.4.0-exp.21 (2026-12-10)

### New

- **Integrations, connected once.** Settings › your project › Integrations: Railway, Supabase, Neon, Sentry, Linear,
  Notion, Stripe and twenty more, by category, with their logos. Paste a key once: the project's agents get it in their
  terminals and the service's MCP server in `.mcp.json`, Hermes gets the same for this project, and AVA uses it where
  it can (Railway's key opens the Railway tab without the CLI's login). Keys stay in your Mac's keychain.

### Improved

- **The Home's Integrations tab is gone**: integrations moved to Settings. The global "Integrations" settings page is
  now "Boards and skills".

## 0.4.0-exp.20 (2026-12-10)

- **Shared projects (first version).** Share a project's board with your team from Settings › Sharing. It lives on a sync server you pick, and everyone who joins sees the same tasks live. Teammates join with the link (⌘K › Join a shared project). Owners approve each request as a member or a viewer, or let anyone who can push to the repository in at once. Agents claim a task before working on it, so two agents never take the same one. The card shows who holds it, and an owner can take over. Offline or as a viewer, the board is read-only. Your edits are kept and sent once it reconnects.

## 0.4.0-exp.19 (2026-12-09)

- **Discord presence on par with vscord**: its placeholders (git owner, repository and branch, relative path, line and column, problem counts, language case variants), ignored repositories, a toggle per line, and an option to restart the elapsed time after idle. Settings › Discord lists every placeholder.

## 0.4.0-exp.18 (2026-12-09)

- **A Simulator tab**: iOS simulators and Android emulators from the + menu of a tab group (once Xcode or the Android SDK is there): list, boot and shut down devices, see their screen, open an address in the device's browser.
- **Folders dropped from Finder** onto the file explorer are copied in, and undo puts them in the Trash.
- **Skeletons instead of loading text** for the branches list, the petdex.dev catalogue and a service's repository badges.

## 0.4.0-exp.17 (2026-12-09)

### New

- **Hermes's integrations.** A new Integrations tab in Home: Hermes's MCP servers, to share with a project's agents in
  a click, and your projects' servers to give to Hermes; and the apps Hermes reaches through Nous Portal (Gmail,
  Linear, Notion…), to connect or disconnect.
- **Hermes starting.** While Hermes starts, its tabs wait, greyed out, and show it getting ready; they open as soon as
  it answers. Stopped, a button starts it. Without a Hermes, its tabs are hidden.

### Fixes

- Hermes's dashboard fills its tab, with no bar, and signs itself in.
- Hermes can use the GitHub CLI with your account, private repositories included.
- Installing Hermes no longer fails on Docker's credential helper, and a stopped Docker (Docker Desktop, OrbStack)
  says so instead of offering to install Hermes again.

## 0.4.0-exp.16 (2026-12-09)

- **A companion**: a petdex.dev pet in the corner of the window whose mood follows your agents (Settings › Companion: browse petdex.dev, install and star pets, pick yours). Each agent and session gets a pet of its own from your favourites, and Home shows the time spent together.
- **A 3D room per project**: the Room tab shows an office where the agents' pets move with their work: desks while editing, the library while reading, the lab while testing, the launch pad while deploying, the dormitory when idle.
- **The board, Trello and Jira style**: estimates in points with column sums, task keys (`STO-12`), filter and group by tag and member, checklist progress from the description, WIP limits per column, swimlanes, and keyboard navigation with multi-select (press `?` on the board).
- **The profile page, edited in place**: Edit (⌘E) shows the grid; drag blocks, resize them, remove them; add widgets from a gallery: a carousel, level and streak, now working on, rings and a quote.
- **A usage ring for every agent**: Cursor, Antigravity and Kilo get one too, with Kilo's credit balance.

## 0.4.0-exp.15 (2026-12-09)

- **Chat or terminal for agents**: Claude Code and Codex can open as a chat tab (streamed replies, folded tool calls, permission cards, cost) instead of the CLI. Settings › Sessions › Interface, for every agent or per agent; the terminal stays the default.
- **Railway**: link a project to Railway in its settings (through the Railway CLI's login, nothing stored) and a Railway tab shows its environments, services, deployments, usage and estimated cost.
- **Memory pages like Obsidian**: a folder tree with counts and a filter, a graph of the notes' links, backlinks, clickable `[[wikilinks]]`, a quick switcher (⌘O) and tags.
- **Less memory used**: closed terminals are reaped even when a dev server still runs in them, idle language servers stop after two minutes, hidden browser panes stop polling, and the usage cache forgets deleted logs.

## 0.4.0-exp.14 (2026-12-09)

- **Kilo shows signed in** in Settings › Coding agents once you log in with `kilo auth login` (AVA reads the provider names in Kilo's `auth.json`, never its tokens), and Kilo's mark now shows in dark mode.
- **A done task takes its stable version**: `0.4.0-exp.3` becomes `0.4.0` when the task is done, so the Releases tab only lists versions that stay on GitHub. Done tasks already on the board are fixed at launch.

## 0.4.0-exp.13 (2026-12-09)

### New

- **Hermes has its own tabs in Home.** Chat, Dashboard, Automations, Logs, Memory and Configuration sit directly in Home's tabs, instead of one Hermes tab with everything inside.
- **Chat with Hermes.** Its own chat, right in AVA, with your past conversations beside it to pick one up again.
- **Automations.** What Hermes does on a schedule: pause, resume, run now, remove, or add one (when, what, and where the result goes).

### Fixes

- **Hermes's dashboard opens.** Its browser stayed empty; the Dashboard tab now shows the Webapp full page.

## 0.4.0-exp.12 (2026-12-09)

### Features

- **Kilo Code as a coding agent.** AVA detects the Kilo CLI: it shows in Settings > Coding agents and in the + menu of a tab group, and its updates count in the bottom bar's CLI updates (updated with `kilo upgrade`).

### Fixes

- The changelog's 0.4.0-exp.10 entry no longer shows leftover merge markers.

## 0.4.0-exp.11 (2026-12-09)

Not published: tagged by mistake, without the change its notes announced.

## 0.4.0-exp.10 (2026-12-09)

### New

- **Hermes, set up for AVA in one click.** Home › Hermes › "Set up for AVA" makes Hermes the orchestrator of your projects: a persona of its own (only if it still has Hermes's stock one, never over yours), its unrelated skills, plugins and kanban turned off, and the GitHub CLI with this Mac's account. A new install is set up the same way.
- **A first meeting with Hermes.** The first time you talk to it after the set-up, Hermes asks who you are, what your projects are and how you like it to work, remembers your answers, then moves on.
- **Hermes's Webapp, full screen.** Hermes replaced its web dashboard with the Webapp: the set-up moves your container to it, and the Webapp opens full screen in AVA, with its sign-in one click away.
- **Hermes's console, live.** A Console view follows Hermes's logs as they are written.
- **Providers.** See which providers Hermes has credentials for, switch it to any provider and model, and give it an API key, kept in Hermes's own store.

## 0.4.0-exp.9 (2026-12-09)

### Features

- **Usage limits in the title bar.** Each coding agent's usage limit is now a ring in its colour at the top right, with the percent and today's estimated API cost (midnight to midnight). A click opens the limits of every account, as the bottom bar did.
- **Terminal and Browser settings.** Two new pages in Settings: the terminal's font, line height, cursor, scrollback, copy on select, Option as Meta, bell and shell; the browser's home page, search engine and where links clicked in a terminal open (in AVA or your default browser).
- **Sessions show where their branch stands.** In the Sessions rail and tab, a session merged into the default branch shows a merge icon in green, one with no commit for 14 days is dimmed, with a tooltip saying which. The Sessions tab can remove the merged sessions at once, skipping those with uncommitted changes.
- **A macOS permissions page.** Settings > macOS permissions lists what AVA's features need (Accessibility, Screen Recording, Microphone, Full Disk Access, Automation), whether each is granted, read without any macOS prompt, and opens the right pane of System Settings.
- **Drop a file on a terminal.** Dropping a file from Finder on a terminal types its path, quoted, without pressing Enter: drop an image on Claude Code to attach it. The path is that of a copy in a temporary folder.
- **A task manager with charts.** The memory figure in the bottom bar opens a panel in the Docker view's style: memory and CPU over the last minutes, then AVA Code and each agent with its own chart, sorted by memory or CPU.

### Changes

- Experimental builds are now for Apple silicon only, and come out in about half the time.

## 0.4.0-exp.8 (2026-12-09)

### New

- **A team of agents for each project.** Make bots once in Home › Team (a Developer, a Reviewer, a QA engineer… from a template or from scratch), each with its personality, instructions and the agents that may run it: Claude Code, Codex, Cursor, Antigravity. Add them to a project's new Team tab, or make one only that project has. Each member has its own runtime, instructions, autonomy and memory there.
- **Start a member on a task.** From the Team tab, a member starts as itself in a session of its own: it knows who it is, its team and its memory folders in the vault, and takes the task. A task's window says which member it is for, and the card shows its face.
- **See who is working, waiting or blocked.** Agents started from AVA say what they do as they go, without AVA reading their terminals. Home › Team shows who is at work in every project, who is blocked and why, and the latest activity.
- **Agents that talk to each other.** Members, Hermes and you write to each other in the team's messages: reviews asked, handoffs, blockers, results. Agents get a few general tools for it on the boards' server, and Hermes leads the teams with its new team-lead skill. A member can't move a task to done unless the project lets it: its result goes to your review.

## 0.4.0-exp.7 (2026-12-09)

### New

- **AI providers in the Code tab: Cursor and GitHub Copilot, on your own plan.** Settings → AI picks who writes ghost
  text and answers Ctrl+K: Cursor by default (through its official CLI), GitHub Copilot (through GitHub's official
  language server, Free included), Claude Code, Codex, or a local Ollama model for ghost text. Sign in to Cursor and
  Copilot right there; AVA Code stores no token. Each provider shows what it can do and what it sends.
- **Copilot ghost text.** Suggestions in grey as you type, several lines at once; Tab takes one, Escape drops it, ⌥]
  and ⌥[ go through several, ⌥\ asks. Typing what it suggests keeps it. Cursor has no public API for its Tab
  completions, so with Cursor as the provider pick Copilot under "Comes from" (or turn on the fallback).
- **Ctrl+K shows its answer before it changes anything.** The code streams in as it is written, then shows as a diff:
  ↵ or Tab accepts it (one ⌘Z undoes it), ⌘↵ writes it again, Esc rejects it.

## 0.4.0-exp.6 (2026-12-09)

### Features

- **A Releases tab in each project.** Every version the project names, from its services' GitHub releases and its tasks' Version field: versions not released yet first, then the releases, newest first. A version shows its release notes (one per service, as published on GitHub) and the tasks that ship in it, to open in a click.
- **The + of a tab group opens your coding agents too.** Besides a terminal and a browser tab, it lists the agents installed on this Mac (Claude Code, Codex, Cursor, Antigravity) and opens the one you pick in a new terminal tab of that group, with the project's agent settings.
- **Changes by an agent say which one.** In a task's activity and in History, an agent AVA started shows as Claude Code or Codex instead of "An agent". For Claude Code, update the boards connection once in Settings > Integrations (it shows as outdated); agents started before this version still show as "An agent".

### Fixes

- A lint warning in Settings > History's filter.

## 0.4.0-exp.5 (2026-12-09)

### Fixes

- **A split stays a split when you come back to a session.** Two tabs side by side in a session were merged into one group after switching to another session and back.

## 0.4.0-exp.4 (2026-12-09)

### Features

- **A project's history: who changed what, and when.** Settings > History (under the project) lists every change, newest first and by day: its tasks' activity, by you or an agent, and changes to the project itself (name, description, services, its own settings). Filter by who, and by tasks or project.

## 0.4.0-exp.3 (2026-12-09)

### Features

- **Each session has its own tabs, as in Orca.** Choosing another session shows its own tabs and split groups, as you left them; the session you leave keeps its terminals, agents and pages running, hidden, until you come back. A new terminal opens in the session on screen.
- **Tasks that block others.** In a task's window, Dependencies lists what it is blocked by and what it blocks, and Add dependency links another task (a loop is refused). A card waiting on an unfinished task says by which one. Agents see it too: `list_tasks` gives `waitingOn`, and `update_task` takes `blocked_by`.

## 0.4.0-exp.2 (2026-12-09)

0.4.0-exp.1 never reached anyone: GitHub had no Mac free to build it. This is the same version.

### Features

- **Home: a gamified overview, WakaTime style.** Today against a daily goal you pick, your streak, a level that grows with the hours and the tasks you ship, this week against the last. Then time per day by project (7 or 30 days), languages, time of day, the last 12 months as a heatmap, agents' cost, tasks shipped and twelve achievements to earn.
- Tracked time is now also kept by hour of the day, for the time-of-day chart.

### Changes

- **The Sessions tab is back.** The rail lists the open project's sessions again, instead of every project's.

## 0.4.0-exp.1 (2026-12-09)

### Features

- **Home: a gamified overview, WakaTime style.** Today against a daily goal you pick, your streak, a level that grows with the hours and the tasks you ship, this week against the last. Then time per day by project (7 or 30 days), languages, time of day, the last 12 months as a heatmap, agents' cost, tasks shipped and twelve achievements to earn.
- Tracked time is now also kept by hour of the day, for the time-of-day chart.

### Changes

- **The Sessions tab is back.** The rail lists the open project's sessions again, instead of every project's.

## 0.3.0 (2026-12-09)

Everything tried on the experimental channel since 0.2.0.

### New

- **Code, as in VS Code and Zed**: language servers (types on hover, go to definition, references, rename,
  completion, problems as you type) for TypeScript, Rust, Python and Go; go to a symbol (⇧⌘O, ⌘T), back and forward,
  recent files first in ⌘P; brackets that close themselves, word wrap, rulers, indent guides and `.editorconfig`;
  Format Document with the project's own formatter; change bars and the last change's author in the gutter; drag
  files and tabs between groups, pinned tabs, ⇧⌘T, image previews; search and replace across the project.
- **Never lose a change**: closing or quitting asks about unsaved files, unsaved text comes back after a crash or an
  update, files keep their line endings and encoding, auto save, and files an agent writes show at once.
- **Source control**: staged and unstaged changes apart, editable diffs with a Revert on each change, commit, amend,
  push, branches and sync, also from the status bar and the palette.
- **Explorer and terminals**: drag and drop, several files at once, ⌘Z, imports that follow moved files; a terminal
  panel under the editor (⌃\`), find in a terminal, ⌘-click on `file:line`; a Run view for scripts and tasks.
- **Agents see the editor**: Claude Code and Codex get the selection, the open files and their problems; ⌥⌘K sends
  the selection to Claude Code. Cursor can write commit messages and answer Ctrl+K. Opening a project starts its
  agent.
- **Tasks**: tags, Markdown comments (agents comment too) and an activity log of who changed what; the list's columns
  can be chosen and sorted; a task shows the people of its sub-tasks.
- **Memory and Hermes**: one Obsidian vault shared by every agent, owned by Hermes, consolidated every night; Hermes
  answers on Telegram and Discord.
- **Your time** by language, file and branch; **Discord** presence on par with vscord (language icons, images per
  situation, hidden files and organizations).
- **Skills**: skills.sh's leaderboards without searching; GitLab services get their manifests and stack tags, and
  about a hundred more frameworks are recognized.
- **Settings**: keyboard shortcuts in `keybindings.json`; keep awake, quotas and accounts in `settings.json`; your own
  app icon background drawn by Codex; four update channels (stable, release candidate, experimental, develop).

### Improved

- Buttons and fields read better; Patch notes shows stable and experimental releases apart.

## 0.3.0-exp.35 (2026-12-09)

### New

- Your own app icon background, drawn by Codex: in Settings → Appearance, describe a background and Codex generates it
  with its image generation (your Codex account, about a minute); AVA's mark goes on top and it shows in the Dock.
  The last twelve are kept, a cross deletes one.

## 0.3.0-exp.34 (2026-12-09)

### New

- Four update channels in Settings → Updates:
  - Stable, the tested versions.
  - Release candidate (`-rc.N`), the next stable a few days ahead.
  - Experimental, as before.
  - Develop: the build of one branch, to try a feature before it is merged.
- Develop channel details:
  - Pick the branch among those built, or type its name before its first build.
  - Each new build installs, even an older version.
  - The maintainers build a branch from the repository's Actions tab ("Branch build").

## 0.3.0-exp.33 (2026-12-09)

### New

- Discord presence on par with vscord:
  - The language's icon as the big image while editing or reading a file, AVA Code's logo small over it, and an
    "Away" image when idle; a toggle swaps the two.
  - Images and their texts per situation in settings.json (`discord.largeImage.editing`, `discord.smallImage.idle`…).
  - Hidden for chosen files (`.env*`, `secrets/**`), git hosts and organizations, in Settings → Discord.
  - New placeholders: `{total_lines}`, `{file_size}`, `{lang}`, `{language_icon}`.

## 0.3.0-exp.32 (2026-12-09)

### New

- Your time breaks down by language, file and branch: the project's "Your time" card shows where the week's editing
  went, with the top five of each and their share. Time counts toward the file on screen in the Code tab and the branch
  you are on (the last 90 days are kept).

## 0.3.0-exp.31 (2026-12-09)

### New

- Tasks have tags, comments and an activity log, as in ava-dispatch:
  - Tags in the task's properties (Enter or a comma adds one, the project's tags are offered), on the cards and as a
    list column.
  - Comments in Markdown under the task (⌘↵ sends); agents comment too, through the boards (`add_comment`).
  - The activity log: who created the task, moved it, changed its priority, version, due date, links or tags, archived
    it, you or an agent, and when.

## 0.3.0-exp.30 (2026-12-09)

### New

- Browse skills.sh without searching: the panel shows its leaderboards, All time, Trending (24 hours) and Hot (with
  the installs gained since yesterday), ranked, with official skills marked, 50 at a time.

### Fixed

- The "AVA skills" card no longer squeezes its buttons over the text when the skills.sh panel is open: it follows the
  room it has, not the window's width.

## 0.3.0-exp.29 (2026-12-09)

### New

- Codex sees AVA's editor too: launched from AVA, it gets an `ava-ide` MCP server with the selection, the open files,
  the problems in them and a way to open a file, as Claude Code does. Nothing to install. Any other MCP client can use
  `http://127.0.0.1:9130/ide`.

## 0.3.0-exp.28 (2026-12-09)

### New

- Claude Code sees the editor's problems: its `getDiagnostics` tool now returns what the linters and language servers
  found in the open files (it returned nothing), and Claude is told when they change.
- ⌥⌘K sends the selected lines to Claude Code as an @-mention (or the whole file with no selection), as in VS Code.
  Also in the palette: "Send selection to Claude Code".

## 0.3.0-exp.27 (2026-12-09)

### New

- Imports follow moved and renamed files, as in VS Code: rename or move a JavaScript or TypeScript file (or a folder) in
  the explorer and AVA offers to update the imports that point to it, and the moved file's own. Relative paths and
  tsconfig aliases (`@/…`) are kept in their style. `js/ts.updateImportsOnFileMove.enabled` in settings.json:
  `prompt` (the default), `always` or `never`. ⌘Z puts them back with the files.

### Fixed

- A confirmation opened by Enter (renaming a file, say) no longer closes at once on that same key.

## 0.3.0-exp.26 (2026-12-09)

### New

- Home has four tabs: Overview, Conversations, Memory and Hermes. Conversations lists what Hermes was asked, wherever
  it was asked; Hermes holds its configuration.
- The agents' memory: one Obsidian vault that Hermes owns and every agent shares, laid out as a shared memory (an
  index of facts true for every project, decisions, conventions), a folder per project (its index, notes and daily
  log), team journals and an inbox of proposals. Home, Memory shows all of it, edits it and syncs it with GitHub.
- Give the vault to Hermes (Home, Memory): AVA mounts it in Hermes's container, links Hermes's own memory into it,
  loads its skills and schedules a consolidation every night at 03:00.
- A project gets its folder in the vault as soon as it is added.
- Hermes answers on Telegram and Discord: set the bot up from Home, Hermes, Connectors. The token goes straight to
  Hermes; AVA keeps none.

### Changed

- The vault's old `Projects/<name>/` folders move into the new layout the first time Memory opens.
- Claude Code, started from AVA, gets the whole vault and its rules, and no longer asks to trust the vault's folder at
  every launch.

## 0.3.0-exp.25 (2026-12-09)

### New

- The task list has an Assignees column, and its columns sort: click a heading for ascending, again for descending,
  a third time for the board's order. Empty values stay at the bottom.
- Choose the list's columns from the heading's menu (hover it, or right-click it); AVA remembers them and the sort.

## 0.3.0-exp.24 (2026-12-09)

### Changed

- Settings → Patch notes shows stable and experimental releases apart, in two tabs with their counts; the one you
  update on opens first.

## 0.3.0-exp.23 (2026-12-09)

### Changed

- A task shows the people of its sub-tasks too: whoever worked on a sub-task's pull request appears on the parent
  task's card and in its window, each person once.

## 0.3.0-exp.22 (2026-12-09)

### Changed

- Keep awake, Claude quota tracking and the agent accounts are in `settings.json` now (`system.keepAwake`,
  `agents.claudeQuotaTracking`, `agents.accounts`, `agents.active`): moved there from AVA's data at the first launch,
  editable by hand, and followed as you save.

## 0.3.0-exp.21 (2026-12-09)

### New

- Keyboard shortcuts can be changed in `keybindings.json`, beside settings.json (Settings → Appearance, or "Open keyboard
  shortcuts" in the palette): `{ "key": "mod+shift+t", "command": "reopenClosedEditor" }` gives a command a key, and
  `"-command"` takes one away. AVA follows the file as you save it.

## 0.3.0-exp.20 (2026-12-09)

### Changed

- Buttons and fields across AVA read better: medium weight labels, a pressed state, a visible keyboard focus in the
  accent colour, fields that show their edge on hover and turn red when invalid.
- The Home tabs (Overview, Hermes) are icons, like a project's: the label shows on the active one, a tooltip on the
  others.

## 0.3.0-exp.19 (2026-12-09)

### New

- Opening a project starts its default agent session by itself, on main (or the session it was left on), as in Orca:
  the agent is ready in the Code tab without leaving the view you are on. Settings → Sessions turns it off
  (`sessions.openOnProjectOpen`). Not when agents of that project were cut off and may be resumed.

## 0.3.0-exp.18 (2026-12-09)

### New

- Replace in the search view (⇧⌘F): the matches show what replaces them, then replace one match, a file, or all of them
  (⌥⌘↩, after confirming). Files with unsaved changes are left alone.
- Files to exclude, and `search.exclude` / `files.exclude` from settings; search only in open editors.

### Fixed

- Regular expressions in the search now work as in the editor (`\d`, lookarounds): the search uses Perl-compatible
  expressions instead of POSIX ones.

## 0.3.0-exp.17 (2026-12-09)

### New

- GitLab services get their manifest, stack tags and monorepo packages too: read from the project's folder on this Mac
  when it holds that repository, else through GitLab's API for a public repository.

## 0.3.0-exp.16 (2026-12-09)

### New

- Service tags recognize about a hundred more frameworks and libraries (databases, UI kits, state, auth, payments, AI
  and data libraries, testing and build tools), with their logos. A tag without a logo shows a default icon.

## 0.3.0-exp.15 (2026-12-09)

### New

- Cursor can write commit messages and answer Ctrl+K in the editor (Settings → Commits → Written by: Cursor), through
  its `cursor-agent` CLI. It answers from an empty folder, so it never changes the project's files.

## 0.3.0-exp.14 (2026-12-09)

### New

- A Run view in the explorer (and "Run a script or task" in the palette): the project's package.json scripts (in every
  package, with pnpm, yarn, bun or npm), Cargo commands, Makefile and justfile targets, Deno tasks and
  `.vscode/tasks.json`. A click runs one in a terminal tab, in its folder; "Run again" repeats the last one.

## 0.3.0-exp.13 (2026-12-09)

### New

- Drag files and folders onto a folder in the explorer to move them (hold ⌥ to copy). Files dropped from Finder are
  copied in.
- Pick several rows with ⌘-click and ⇧-click (⌘A for all): copy, cut, delete and drag act on all of them.
- ⌘Z in the explorer takes back the last move, rename, new file or copy.
- The file shown in the editor is revealed in the tree (`explorer.autoReveal`).
- `files.exclude` hides files from the tree; `explorer.sortOrder`: default, mixed, filesFirst, type.

## 0.3.0-exp.12 (2026-12-09)

### New

- A terminal panel under the editor: ⌃\` shows and hides it (from any view), with its own tabs (double-click to
  rename) and a resizable height. Its terminals keep running while it is hidden. ⌃⇧\` still opens a terminal as a tab.
- Find in a terminal with ⌘F.
- ⌘-click on `src/pay.ts:12:3` in a terminal opens the file at that line.
- A terminal's right-click menu: copy, paste, select all, find, clear. "Terminal: clear" in the palette.
- Pasting several lines asks first (`terminal.enableMultiLinePasteWarning`: auto, always, never).
- `terminal.fontSize`, `terminal.fontFamily`, `terminal.lineHeight` and `terminal.copyOnSelection`, applied live.

## 0.3.0-exp.11 (2026-12-09)

### New

- The status bar shows the project's branch (a click switches it) and what to pull and push (a click syncs).
- Git in the palette: fetch, pull, push, sync, commit, switch or create a branch.
- The editor's footer shows the file's indentation ("Spaces: 2", "Tab size: 4").
- A folder's `.vscode/settings.json` counts as the project's settings (the project's own settings in AVA win).

### Fixed

- Some tooltips showed a command's name ("NEWTERMINAL", "SPLITRIGHT") instead of its shortcut.

## 0.3.0-exp.10 (2026-12-09)

### New

- Change bars in the editor's gutter: green for added lines, blue for changed ones, red where lines were deleted,
  against the staged text. A click opens the file's changes.
- The cursor's line shows who changed it last, when, and the commit's message (`git.blame.editorDecoration.enabled`
  turns it off).
- "Open the file's changes" in the palette.

## 0.3.0-exp.9 (2026-12-09)

### New

- ⇧⌘O goes to a symbol of the file, ⌘T to a symbol of the workspace, from the language server (without one, the
  file's declarations are found by their keywords).
- ⌃- and ⌃⇧- go back and forward between the files you looked at, to the line you were on.
- ⌘P lists the files opened last first, also in ⌘K before you type; `name:42` opens the file at line 42.
- "Reveal the file in the explorer" in the palette.

### Changed

- A new browser tab is ⌥⌘O now: ⇧⌘O goes to a symbol, as in VS Code.

## 0.3.0-exp.8 (2026-12-09)

### New

- ⇧⌘T reopens the tab closed last. A tab's menu closes the tabs to its right, the saved ones or all of them.
- Pinned tabs: first in their group, with a pin instead of the close button, kept by every bulk close.
- Images open in a preview with their size, instead of a "binary file" message.

### Fixed

- "Close others" closed the tabs of the focused group instead of the group right-clicked.

## 0.3.0-exp.7 (2026-12-09)

### New

- Brackets and quotes close themselves; a completion list as you type, from the language and its server.
- Word wrap with ⌥Z, rulers (`editor.rulers`), indent guides, visible whitespace (`editor.renderWhitespace`), and
  VS Code's other editor settings: line numbers, cursor style and blinking.
- The indentation of each file comes from `.editorconfig`, else from the file itself, else `editor.tabSize` and
  `editor.insertSpaces`. `.editorconfig` also decides the final newline and trailing spaces on save.

## 0.3.0-exp.6 (2026-12-09)

### New

- Language servers in the Code tab, as in Zed: types on hover, F12 to go to the definition (in another file too),
  ⇧F12 for references, F2 to rename, completion and signature help from the language, and problems while you type.
  TypeScript and JavaScript (typescript-language-server), Rust (rust-analyzer), Python (Pyright) and Go (gopls).
- The status bar names the file's language server, or offers to install the missing one in a terminal.

## 0.3.0-exp.5 (2026-12-09)

### New

- Source control as in VS Code: conflicts, staged changes and changes in their own sections, with stage, unstage
  and discard on each file (or all of them), and a click that opens the file's diff.
- The diff of a file's changes is editable, with a Revert on each change; ⌘S saves the file.
- Commit takes the staged files only, and asks before committing everything when nothing is staged. Its menu commits
  and pushes, or amends the last commit.
- The branch picker switches to a branch (a remote's too) or creates one; the sync button shows what to pull and
  push, and publishes a branch without an upstream. Fetch, pull and push in the ⋯ menu.

## 0.3.0-exp.4 (2026-12-09)

### New

- Drag a file from the explorer into the editor: onto a group to open it there, onto an edge to open it beside.
- Drag a tab onto any of a group's four edges, reorder tabs within a group, and split a group's only file in two.

### Fixed

- The same file open in two groups: typing in one no longer moves the other's cursor, and ⌘Z undoes only what was
  typed in that group.
- ⇧⌘\ splits the editor down even when the editor has focus.

## 0.3.0-exp.3 (2026-12-09)

### New

- Format the document with the project's own formatter (oxfmt, Biome, Prettier, rustfmt, Ruff or gofmt): ⌥⇧F, or on
  every save with `editor.formatOnSave`. `files.trimTrailingWhitespace` and `files.insertFinalNewline` tidy on save.

## 0.3.0-exp.2 (2026-12-09)

### New

- Open files, the explorer and git status follow the disk: what an agent writes shows at once, without leaving AVA.
  A file you are editing that changes on disk asks, when you save it, which version to keep; a deleted file's tab is
  struck through.

## 0.3.0-exp.1 (2026-12-09)

### New

- Save all (⌥⌘S), Revert the file, and saving on its own: `files.autoSave` in settings.json, `afterDelay` or
  `onFocusChange`.
- The status bar shows the file's encoding and line endings (LF, CRLF); pick others there, applied at the next save.

### Fixed

- Unsaved changes are never lost. Closing a modified file or group, or quitting AVA, asks to Save, Don't save or
  Cancel; unsaved text comes back after a crash or an update, and when you return to a session.
- Saving keeps a file's line endings and encoding: CRLF files stay CRLF, and files that are not UTF-8 are no longer
  damaged.

## 0.2.0 (2026-12-09)

Everything tried on the experimental channel since 0.1.1.

### New

- **Tasks**: eight columns from backlog to done, priorities, versions offered from your services' releases, due dates,
  links to the pull request and the issue, sub-tasks, several services per task, and its pull request's contributors
  as assignees. Filters, a search, saved views and a list grouped by status, priority, version or service; change many
  tasks at once; archive the ones you are done with. A task opens in a large window.
- **Agents on your boards**: an MCP server lets Claude Code and Codex read and move tasks. An agent started in a
  project writes to its board, and to the boards you link in Settings, Integrations. AVA's own skills (`/draft`,
  `ava-board`, `ava-memory`) are installed for them from Settings or the Skills tab.
- **Sessions**: every project's sessions in the list on the left, each with what its agent is doing and a sound when
  one has news. Terminals and their agents keep running when you open another project. After a crash or an update,
  each agent resumes its own conversation.
- **Code**: split the editor into groups, Claude Code's proposed edits as a diff to accept or reject, Ctrl+K to
  rewrite a selection with an agent, autocomplete from a local Ollama model, and Claude Code sees the open file.
- **Commits**: a commit box with messages written by an agent in the gitmoji convention.
- **Projects**: arrange the rail by drag and drop and group projects in folders; each project can have its own
  settings; the MCP tab shows the project's servers as cards with their logos.
- **Memory**: an Obsidian vault with a folder per project, backed up to GitHub and read by Claude Code.
- **Hermes**: an optional Hermes Agent in Docker, with its persona, memory, conversations and model, and AVA's boards
  to see every project's tasks.
- **Your page**: your avatar opens a page filled from GitHub, which you arrange like Bento or Linktree.
- **Dictation**: hold ⌘⇧D to talk; Whisper runs on your Mac.
- **Appearance**: pick AVA's Dock icon, and a light and a dark theme for System to follow.
- Settings → Patch notes, and AVA's website: https://theobiet.github.io/AVA-Code/.

### Improved

- Settings in short pages with a search; pages show their shape while they load and open from what was read last.

### Fixed

- A terminal's last line no longer hides under the status bar; the overview scrolls once; menus open above a task's
  window; the title bar shows the current project's tabs only.

## 0.2.0-exp.14 (2026-12-09)

### Fixed

- The title bar showed the tabs of every project opened since launch side by side; it shows the current one's only.

### Improved

- The commit message is written in the same editor as every other text, and committed as the plain text it shows.

## 0.2.0-exp.13 (2026-12-09)

### New

- The System theme follows macOS between the themes you prefer: pick one for light and one for dark in Settings,
  Appearance (`theme.light` and `theme.dark` in settings.json), as VS Code's preferred color themes.

### Improved

- Skeletons instead of loading text in the repository and font pickers, code tabs, search and skill reports.

## 0.2.0-exp.12 (2026-12-09)

### Fixed

- After a crash or an update, each agent resumes its own conversation. Before, AVA resumed the folder's latest one,
  which could belong to another agent working in the same folder. Agents started before this version start a new
  conversation instead.

## 0.2.0-exp.11 (2026-12-09)

### New

- Pick AVA's icon in Settings › Appearance › App icon, as in Discord: eight takes on the mark (Paper, Indigo,
  Midnight, Mint, Ember, Sunrise, Graphite). The Dock shows it while AVA is open.

## 0.2.0-exp.10 (2026-12-09)

### New

- A task can be about several services of its project: tick them in the task's window. Cards show the first and how
  many more, the list groups the task under each, and agents set them through the boards MCP.
- Who worked on a task's linked GitHub pull request shows as its assignees: stacked squircle avatars at the bottom
  right of the card, as on Trello, and an Assignees property in the task's window.

### Fixed

- Menus opened from a task's window show above it.

## 0.2.0-exp.9 (2026-12-09)

### New

- Hermes can see and move every project's tasks: connect AVA's boards from the Hermes tab, then ask it where things
  stand or to plan the work. It writes as agents started outside AVA may (Settings, Integrations).

## 0.2.0-exp.8 (2026-12-09)

### New

- AVA's own skills for agents: `/draft` turns a raw idea into a draft task on the board (rewritten by Haiku),
  `ava-board` keeps the board in step with the work, `ava-memory` keeps the project's memory. Install them for Claude
  Code and Codex from Settings, Integrations, or the Skills tab; AVA updates them when it updates.
- The boards MCP knows which project an agent works in: an agent started in a project writes to its board, and to
  the boards you link in Settings, Integrations, drawn as a graph of projects. Agents started elsewhere follow one
  setting. Click Update for Claude Code there once.
- The MCP tab shows the project's servers as cards with their logos, each with a page: how it starts, what it needs,
  the check, the configuration.
- An update no longer looks like a crash: the resume prompt and the agents are told AVA updated, and installing asks
  first when agents are at work.

## 0.2.0-exp.7 (2026-12-09)

### New

- Archive a task from its menu, its window or a selection in the list: it leaves the board, the lists and the counts
  with its sub-tasks. The filter's Archived tasks shows them again, to restore one.
- Agents can archive and delete tasks through AVA's boards MCP server (`archive_task`, `delete_task`); `list_tasks`
  leaves archived tasks out unless asked.
- AVA Code has a website: https://theobiet.github.io/AVA-Code/.

## 0.2.0-exp.6 (2026-12-09)

### New

- The sessions list on the left shows every project's sessions: the open project first, the others fold. Choosing a
  session of another project opens it there. The Sessions tab is gone: new sessions and their menu live in the list.
- Arrange the projects rail by drag and drop, and group projects into folders as in Discord: drop a project onto
  another. Folders fold, take a name and ungroup.
- The overview opens the repository's GitHub Pages site and website in AVA's browser.

### Fixed

- The overview scrolls once: its side column follows the page and sticks, and is no longer cut on the right.

## 0.2.0-exp.5 (2026-12-09)

### New

- Your avatar at the bottom of the bar opens your own page, filled from GitHub: status, bio, contributions, pinned
  repositories, what you work on, languages, organizations, and your projects and time in AVA. Settings sit under the
  gear just above it (⇧⌘U opens the page too).
- "Customize" makes the page yours, like Bento or Linktree: drag blocks around, resize, hide or remove them, and add
  links, link lists, social accounts, notes, section titles, images, your location and local time, or a QR code.
  Pick a side or centred layout, the number of columns, the card style, an accent colour and a cover.

## 0.2.0-exp.4 (2026-12-09)

### New

- Split the editor by dragging a tab to the right or bottom edge of a group; a hint shows where it lands.
- The MCP tab opens on AVA's task boards: whether Claude Code and Codex have them, and adding them in one click.

### Fixed

- Terminals and the agents in them no longer close when you open another project or go Home.
- Whether Claude Code and Codex have the task boards is no longer forgotten each time.
- The Markdown preview shows the project's images.
- Each skill scanner links to its own report on skills.sh, instead of a missing page.

## 0.2.0-exp.3 (2026-12-09)

### New

- Claude Code's proposed edits open as a diff tab in the Code tab: accept or reject them there.
- Tasks have a due date: late ones show in red, and the filters find overdue tasks or those due this week.
- Tick tasks in the list to change their status, priority or version, or delete them, all at once.
- Settings → Patch notes: every version's notes, from AVA's GitHub releases.

### Improved

- Drag the line between editor groups to resize them, double-click it to even them out. Groups, tabs and sizes come
  back next time.
- A task's version is offered from your services' GitHub releases and tags.
- Add a task straight into a priority or version group of the list.
- Dictation: hold ⌘⇧D to talk and let go to type, or click the mic on an agent's terminal.

## 0.2.0-exp.2 (2026-12-09)

### New

- Dictation: ⌘⇧D listens, ⌘⇧D again types what you said where the cursor is. Whisper runs on your Mac; set it up in
  Settings → Dictation.
- Split the editor: two groups side by side (⌘\\) or stacked (⇧⌘\\), or a grid of four. Drag a tab to another group.
- Tasks: filters (status, priority, version, service, links) and a search; views saved with the project; a list view
  grouped by status, priority, version or service; a version on each task.
- A task opens in a large window, its text on the left and its properties on the right.
- Each project can have its own settings: session agent, Claude Code and Codex accounts, permissions, commit agent.
- Sessions show what their agent is doing, and a sound tells you when one you are not looking at has news.
- Each project opens an agent on main by default.

### Improved

- Settings in short, readable pages, with a search.
- The version in the status bar is quieter; checking for updates says so in a small bubble.

### Fixed

- A terminal's last line no longer hides under the status bar.

## 0.2.0-exp.1 (2026-12-09)

The first experimental version: everything since 0.1.0, before it reaches stable.

### New

- An experimental update channel, in Settings → About → Updates.
- Tasks: eight columns from backlog to done, a priority, links to the pull request and the issue, and the sessions
  working on each task. Agents can read and move tasks through AVA's MCP server (Settings → Agents).
- Code: Ctrl+K rewrites the selection with an agent; autocomplete from a local Ollama model (Settings → Editor);
  Claude Code run in AVA sees the open file and the selected lines.
- Commits: a commit box above the changes, with messages written by an agent in the gitmoji convention, and every
  gitmoji documented in Settings → Commits.
- Memory: an Obsidian vault with a folder per project, backed up to a private GitHub repository and read by Claude
  Code.
- Home → Hermes: an optional Hermes Agent in Docker, its version, persona, memory, conversations, model and dashboard.
- After a crash, AVA offers to resume the agents that were running.
- Your time on each project, counted while you work in AVA.
- Fetch the remotes automatically (Settings → Editor → Git).

### Improved

- Pages show their shape while they load, and open faster from what was read last time.

## 0.1.1 (2026-12-09)

### New

- An update channel, in Settings → About → Updates: stay on stable, or take the experimental versions first.

## 0.1.0 (2026-12-09)

The first version: AVA Code installs from GitHub and updates itself.

### New

- **Projects**: a description, a cover, the website's favicon as logo, and services linked to GitHub or GitLab
  repositories. A GitHub repository shows its README, languages, releases, contributors and activity.
- **Tasks**: a kanban per project, with sub-tasks and Markdown descriptions.
- **Sessions**: git worktrees on a branch of their own, where Claude Code or Codex work side by side.
- **Agents**: your Claude Code and Codex accounts, their usage limits, and what they would cost at API prices.
- **Skills and MCP**: the project's agent skills (from skills.sh) and MCP servers, checked and installed in a click.
- **Code**: a file explorer with Material icons, git changes and search across files; an editor with syntax colours,
  your linters' problems underlined, and Markdown previews with Mermaid diagrams.
- **⌘K** searches projects, files, tasks and commands; every action has a shortcut.
- **Appearance**: 18 themes, fonts, text size and zoom, all also in a `settings.json` you can edit.
- **Status bar**: agent quotas, problems, keep awake, CLI updates, memory and listening ports.
- **Updates**: AVA Code looks for a new version when it opens and installs it, as Discord does (Settings, About, to
  turn it off), then shows what changed.
