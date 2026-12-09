<div align="center">
  <img src="site/icon.png" width="96" alt="AVA Code" />
  <h1>AVA Code</h1>
  <p><strong>Run your software projects with coding agents.</strong></p>
  <p>Each project, the services it is made of, its task boards, and the Claude Code and Codex sessions working on it,<br />each in a git worktree of its own. One quiet Mac app.</p>
  <p><a href="https://theobiet.github.io/AVA-Code/">Website</a> · <a href="https://github.com/TheoBIET/AVA-Code/releases/latest">Download</a> · <a href="CHANGELOG.md">Changelog</a></p>

[![Latest release](https://img.shields.io/github/v/release/TheoBIET/AVA-Code?label=release&color=5e6ad2)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20silicon%20%C2%B7%20Intel-2f2f34)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![Built with Tauri 2](https://img.shields.io/badge/Tauri-2-24c8db)](https://v2.tauri.app)
[![Built by AI](https://img.shields.io/badge/built%20by-AI%20agents-8d8d97)](#built-by-ai)

</div>

<p align="center"><img src="docs/media/tour.webp" width="900" alt="A tour of AVA Code: the home, a task board, a task, Claude Code at work in a session, the code and the usage" /></p>

## What it is

Orca, Linear and Jira are built around developers and tickets. AVA Code starts from the person running the projects:
a project, the services it is made of, where their code lives, what is being worked on, and which agents are doing
it. In the spirit of those tools, narrower and quieter.

- **Projects and services.** Each project and its services, linked to their GitHub or GitLab repositories: README,
  releases, contributors, activity, the packages of a monorepo and their stack.
- **Task boards.** From backlog to done, as a board or a list: sub-tasks, priorities, versions, due dates, saved views,
  the pull request and the issue, and who worked on them. Agents read and move the tasks too, through an MCP server
  inside AVA.
- **Sessions.** A git worktree per piece of work, on a branch of its own, with Claude Code, Codex or Cursor opened in
  it. Start one from a task; agents cut off by a crash are offered to resume.
- **Code.** Files, git changes, split editors, terminals and a browser in tabs, search and replace, problems from the
  project's own linters, language servers, commit messages written by an agent. Claude Code run in AVA sees the open
  file and selection, as in an IDE, and its edits open as diffs to accept or reject.
- **Memory.** An Obsidian vault with a folder per project, synced with a private GitHub repository and read by the
  agents.
- **Usage.** What Claude Code and Codex spend per day, project and model, priced at API rates, and how close each
  account is to its plan's limits.
- **Hermes.** An optional [Hermes Agent](https://github.com/NousResearch/hermes-agent) in Docker that orchestrates the
  projects: its persona, memory, conversations and model.

## A look inside

Screenshots of [the demo projects](apps/showcase): Halden, a made-up company, and the four projects its product
manager runs.

<table>
  <tr>
    <td width="50%"><img src="docs/media/home.webp" alt="The home: four agents at work, the tasks in progress and the projects" /><br /><sub><b>Home</b>: the agents at work and the tasks in progress, across every project.</sub></td>
    <td width="50%"><img src="docs/media/overview.webp" alt="A project's overview: services, repository, README, time spent and activity" /><br /><sub><b>Project</b>: its services and repositories, README, releases and activity.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/board.webp" alt="A task board from backlog to in testing" /><br /><sub><b>Task board</b>: from backlog to done, with versions, due dates and pull requests.</sub></td>
    <td><img src="docs/media/task.webp" alt="A task: description, sub-tasks, properties, assignees and its session" /><br /><sub><b>Task</b>: Markdown, sub-tasks, the pull request, its people and its session.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/clip-agent.webp" alt="Claude Code at work in a session's worktree, moving its task on the board" /><br /><sub><b>Sessions</b>: Claude Code in the task's worktree, moving the task as it goes.</sub></td>
    <td><img src="docs/media/code.webp" alt="The Code tab: an open file, the explorer with git changes, the sessions" /><br /><sub><b>Code</b>: the session's files and changes, split editors, linters, language servers.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/list.webp" alt="The task list grouped by status, with priority, version, service and assignees" /><br /><sub><b>Task list</b>: grouped, sortable, its columns your choice.</sub></td>
    <td><img src="docs/media/clip-palette.webp" alt="The command palette finding a command as it is typed" /><br /><sub><b>Command palette</b>: every command, project, file and task behind ⌘K.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/usage.webp" alt="Usage and costs: the estimated cost per day, by agent, project and model" /><br /><sub><b>Usage</b>: what the agents cost, by day, project, model and account.</sub></td>
    <td><img src="docs/media/profile.webp" alt="The user's page: GitHub contributions, pinned repositories, languages" /><br /><sub><b>Your page</b>: a GitHub profile in blocks you arrange.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/skills.webp" alt="The project's agent skills with their security audits" /><br /><sub><b>Skills</b>: the project's agent skills, searched on skills.sh and audited.</sub></td>
    <td><img src="docs/media/mcp.webp" alt="The project's MCP servers, checked for leaked tokens and unpinned versions" /><br /><sub><b>MCP servers</b>: the project's <code>.mcp.json</code>, checked, and the registry.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/media/hermes.webp" alt="Hermes Agent: its persona, conversations, model and the skills to approve" /><br /><sub><b>Hermes</b>: an agent in Docker that runs alongside the projects.</sub></td>
    <td><img src="docs/media/light.webp" alt="The task board in the light theme" /><br /><sub><b>Themes</b>: light and dark, fonts and zoom from <code>settings.json</code>.</sub></td>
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

AVA Code reads your GitHub account through the [GitHub CLI](https://cli.github.com) (`gh auth login`) and finds Claude
Code, Codex and Cursor where they are installed. It updates itself from the status bar; Settings → Updates switches to
the experimental channel, for the newest work before it reaches a stable release.

## Build from source

**Prerequisites**: macOS, [Node.js](https://nodejs.org) (version in [`.nvmrc`](.nvmrc)), [pnpm](https://pnpm.io),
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
| `pnpm --filter @ava/showcase capture` · `render`                                   | Retake the screenshots and clips of this README and the website |

Start with [`AGENTS.md`](AGENTS.md), [`PRODUCT.md`](PRODUCT.md), [`DESIGN.md`](DESIGN.md) and
[`docs/HANDOFF.md`](docs/HANDOFF.md). Releases follow [`CHANGELOG.md`](CHANGELOG.md).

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
