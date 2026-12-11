<div align="center">
  <img src="site/icon.png" width="96" alt="AVA Code" />
  <h1>AVA Code</h1>
  <p><strong>Run your projects with coding agents.</strong></p>
  <p>A git worktree and an agent for every task, a board they move as they work, a team of bots and one memory they<br />share. One calm Mac app, lit by the project you are in.</p>
  <p><a href="https://theobiet.github.io/AVA-Code/">Website</a> · <a href="https://github.com/TheoBIET/AVA-Code/releases/latest">Download</a> · <a href="CHANGELOG.md">Changelog</a></p>

[![Latest release](https://img.shields.io/github/v/release/TheoBIET/AVA-Code?label=release&color=5a5fe4)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20silicon%20%C2%B7%20Intel-17181c)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri-2-24c8db)](https://v2.tauri.app)
[![Built by AI](https://img.shields.io/badge/built%20by-AI%20agents-84858e)](#built-by-ai)

</div>

<p align="center"><img src="docs/media/tour.webp" width="900" alt="A tour of AVA Code: the home, a task board, a task, Claude Code at work in a session, its chat, the code and the team" /></p>

## What it is

Orca, Linear and Jira are built around developers and tickets. AVA Code starts from the person running the projects:
a project, the services it is made of, what is being worked on, and which agents are doing it.

- **Sessions.** A git worktree per task, on a branch of its own, with Claude Code, Codex or Cursor in it, as a
  terminal or a chat. The sidebar shows each one as a creature whose eyes say working, waiting for you or done.
- **Boards.** From backlog to done, as a board or a list. Agents read and move the tasks through AVA's MCP server;
  a sync server shares a board with your team.
- **Code.** Editors, terminals and a browser in tabs, source control, the project's linters and language servers.
  Claude Code run in AVA sees the open file and selection, and its edits are accepted or rejected under each change.
- **Team.** Bots for each role (a Developer, a Reviewer, a QA engineer) that any agent can run, and that tell each
  other what they did and what blocks them. [Hermes Agent](https://github.com/NousResearch/hermes-agent), in Docker,
  can lead them.
- **Memory.** An Obsidian vault with a folder per project, synced with a private GitHub repository and kept by the
  agents.
- **And** usage and plan limits, agent skills and MCP servers, your GitHub page, a 3D room where the agents' pets
  follow their work, dictation, themes.

## A look inside

Screenshots of [the demo projects](apps/showcase): Halden, a made-up company, and the four projects its product
manager runs. They follow GitHub's light or dark theme.

<table>
  <tr>
    <td width="50%"><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/home-light.webp" /><img src="docs/media/home.webp" alt="The home: the agents at work, what needs you, the projects" /></picture><br /><sub><b>Home</b>: the agents at work and what waits for you, across every project.</sub></td>
    <td width="50%"><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/overview-light.webp" /><img src="docs/media/overview.webp" alt="A project: tasks in flight, services, README, time, release and team" /></picture><br /><sub><b>Project</b>: what is in flight, its services, README and next release.</sub></td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/board-light.webp" /><img src="docs/media/board.webp" alt="The task board, from backlog to in review, with the agent on each card" /></picture><br /><sub><b>Board</b>: types, estimates, blockers, pull requests and the agent on each card.</sub></td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/task-light.webp" /><img src="docs/media/task.webp" alt="A task: checklist, sub-tasks, people and bots, its session" /></picture><br /><sub><b>Task</b>: Markdown, sub-tasks, dependencies, people and bots, its session.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/clip-agent.webp" alt="Claude Code at work in a session, moving its task on the board" /><br /><sub><b>Sessions</b>: Claude Code in the task's worktree, moving the task as it goes.</sub></td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/chat-light.webp" /><img src="docs/media/chat.webp" alt="An agent as a chat: tool calls folded, a permission answered" /></picture><br /><sub><b>Chat</b>: the same agent as a chat, its tool calls folded.</sub></td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/code-light.webp" /><img src="docs/media/code.webp" alt="A code session: explorer, git changes, an editor" /></picture><br /><sub><b>Code</b>: the worktree's files and changes, linters, language servers.</sub></td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/team-light.webp" /><img src="docs/media/team.webp" alt="The project's team of bots and their messages" /></picture><br /><sub><b>Team</b>: bots for each role, who is working or blocked, their messages.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/clip-palette.webp" alt="The command palette finding files and tasks as it is typed" /><br /><sub><b>Command palette</b>: every command, project, file and task behind ⌘K.</sub></td>
    <td><img src="docs/media/usage.webp" alt="Usage and costs per day, agent, project and model" /><br /><sub><b>Usage</b>: what the agents cost, by day, project, model and account.</sub></td>
  </tr>
  <tr>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/profile-light.webp" /><img src="docs/media/profile.webp" alt="The user's page: a GitHub profile in blocks" /></picture><br /><sub><b>Your page</b>: a GitHub profile in blocks you arrange.</sub></td>
    <td><img src="docs/media/hermes.webp" alt="Hermes Agent: persona, configuration, connectors" /><br /><sub><b>Hermes</b>: an agent in Docker that leads the teams and keeps the memory.</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  you["You"] --> app["AVA Code<br/>(Tauri: Rust + React)"]
  app --> data[("ava.json<br/>projects, tasks")]
  app --> gh["GitHub CLI<br/>(gh auth token)"]
  app -->|git worktree| s1["Session<br/>branch + worktree"]
  s1 --> agent["Claude Code · Codex · Cursor"]
  agent -->|MCP, 127.0.0.1:9130| board["AVA's task boards"]
  agent -->|IDE protocol| app
  board --> data
```

AVA keeps its data in one JSON file on your Mac and stores no token: GitHub calls take one from `gh auth token` each
time. Agents launched by AVA carry their project, so they write to its board (and the boards you link it to), and
Claude Code talks to AVA as to an IDE: the open file, the selection, and diffs for its edits.

## Install

Download the `.dmg` of the [latest release](https://github.com/TheoBIET/AVA-Code/releases/latest), for Apple silicon
or Intel.

> [!NOTE]
> Builds are not notarized yet: the first time, open AVA Code, then System Settings → Privacy & Security →
> **Open Anyway**.

**Install on Linux** (x86_64, Ubuntu 22.04 or newer): download the `.AppImage`, `chmod +x` it and run it, or the
`.deb` and `sudo apt install ./AVA.Code_*.deb`. Both update themselves. Not on Linux yet: dictation's one-click
whisper.cpp install (put `whisper-cli` on your PATH instead), the integrations' keys (kept in the macOS keychain), the
Dock icon, macOS permissions and iOS simulators. The glass is solid; "Open in Terminal" uses `x-terminal-emulator`, the
folder picker `zenity`.

AVA Code reads your GitHub account through the [GitHub CLI](https://cli.github.com) (`gh auth login`) and finds Claude
Code, Codex and Cursor where they are installed. It updates itself from the status bar; Settings → Updates switches to
the experimental channel, for the newest work before it reaches a stable release.

## Build from source

**Prerequisites**: macOS or Linux, [Node.js](https://nodejs.org) (version in [`.nvmrc`](.nvmrc)), [pnpm](https://pnpm.io),
[Rust](https://rustup.rs) and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
git clone https://github.com/TheoBIET/AVA-Code.git
cd AVA-Code
pnpm install
npx skills install   # the agent skills, from skills-lock.json
pnpm dev             # the app, with hot reload
```

| Command                                                                            | What it does                                                    |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `pnpm dev`                                                                         | The desktop app in development mode                             |
| `pnpm dev:web`                                                                     | The UI alone in a browser, on the demo projects (no Rust build) |
| `pnpm lint` · `pnpm check-types` · `pnpm format:check`                             | oxlint, TypeScript, oxfmt                                       |
| `cargo clippy --workspace --all-targets -- -D warnings` · `cargo test --workspace` | Lint and test the Rust backend                                  |
| `pnpm --filter @ava/showcase capture` · `render` · `preview`                       | The screenshots and clips of this README and the website        |

Start with [`AGENTS.md`](AGENTS.md), [`PRODUCT.md`](PRODUCT.md), [`DESIGN.md`](DESIGN.md) and
[`docs/HANDOFF.md`](docs/HANDOFF.md). Releases follow [`CHANGELOG.md`](CHANGELOG.md).

### Screenshots and the website

The screenshots, clips and the tour video are not taken automatically: retake them when the UI changes, and commit
`docs/media`. The website (`site/`, with `docs/media`) is published to GitHub Pages from `main` only.

```sh
pnpm --filter @ava/showcase capture         # the demo of dev:web, shot dark and light into apps/showcase/public
pnpm --filter @ava/showcase capture board   # only some views
pnpm --filter @ava/showcase render          # Remotion: the tour, the clips, the social card and WebP into docs/media
pnpm --filter @ava/showcase preview         # the website and this README at http://localhost:4321
```

`capture` needs Playwright's Chromium (`pnpm --filter @ava/showcase exec playwright install chromium`) and ffmpeg;
`render` needs ffmpeg, `img2webp` and `cwebp` (`brew install ffmpeg webp`).

## Project layout

```text
apps/desktop/          the app
  src/                 React UI: components/, lib/ (Tauri calls, the demo backend of dev:web)
  src-tauri/           Rust backend: one module per concern
apps/showcase/         the README's and the website's media: Playwright captures, Remotion edits
packages/theme/        colour tokens, light and dark
packages/typescript/   shared TypeScript configuration
site/                  the website, published to GitHub Pages
skills/                AVA's own agent skills (board, memory, drafts)
docs/                  handoff notes and media
```

## Built by AI

AVA Code is developed by AI agents ([Claude Code](https://claude.com/claude-code)), managed from AVA Code itself: its
backlog is a board in the app, which the agents read and move through AVA's MCP server. The maintainer decides what
gets built and tries every release on the experimental channel before it goes stable.

## Star History

<div align="center">

[![Star History Chart](https://api.star-history.com/svg?repos=TheoBIET/AVA-Code&type=Date)](https://star-history.com/#TheoBIET/AVA-Code&Date)

</div>
