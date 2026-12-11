<div align="center">
  <a href="https://meetava.dev"><img src="site/icon.png" width="104" alt="AVA Code" /></a>
  <h1>AVA Code</h1>
  <p><strong>The collaborative agentic OS.</strong></p>
  <p>Any agent, one board, one memory. Put a task on the board: Claude Code, Codex, Cursor or Kilo picks it up in a<br />worktree of its own and comes back for your review. Hermes leads them all, even from your phone.</p>
  <p><a href="https://meetava.dev"><b>meetava.dev</b></a> · <a href="https://github.com/TheoBIET/AVA-Code/releases/latest">Download</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/TheoBIET/AVA-Code/releases">Releases</a></p>

[![Latest release](https://img.shields.io/github/v/release/TheoBIET/AVA-Code?label=release&color=5a5fe4)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![macOS](https://img.shields.io/badge/macOS-Apple%20silicon%20%C2%B7%20Intel-17181c)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![Linux](https://img.shields.io/badge/Linux-AppImage%20%C2%B7%20.deb-17181c)](https://github.com/TheoBIET/AVA-Code/releases/latest)
[![Built with AVA](https://img.shields.io/badge/built%20with-AVA%20Code-84858e)](#built-with-ava)

</div>

<p align="center"><a href="https://meetava.dev"><img src="docs/media/tour.webp" width="900" alt="AVA Code: a task on the board, an agent at work in its session, the code, the team. Try the live demo on meetava.dev" /></a></p>
<p align="center"><sub>Try the board yourself, live in the browser, on <a href="https://meetava.dev">meetava.dev</a>.</sub></p>

## Why AVA

- **Any agent, no lock-in.** Claude Code, Codex, Cursor, Kilo and Antigravity, with your own accounts and
  subscriptions. Give each task to the agent that does it best.
- **The board is the interface.** Write a task; an agent takes it, works in a git worktree on a branch of its own,
  moves its card through AVA's MCP server and comes back with a pull request.
- **One memory.** An Obsidian vault with a folder per project, read by every agent: what one learns, the next one
  already knows.
- **A chief for all your projects.** Hermes runs beside AVA, works across every board and answers on Telegram and
  Discord.
- **Built with itself.** AVA Code's own backlog is a board in AVA Code; its agents ship an experimental build every few
  hours.

## What it does

<table>
  <tr>
    <td width="42%"><h3>Write a task. An agent takes it.</h3>Drop a card in To do and give it to an agent. It works in its own worktree, moves its card itself and comes back to In review with a pull request.<br /><br /><a href="https://meetava.dev/#features">See it on the site</a></td>
    <td><a href="docs/media/clip-agent.mp4"><img src="docs/media/clip-agent.webp" alt="Claude Code at work in a session, moving its task on the board" /></a></td>
  </tr>
  <tr>
    <td><h3>An orchestrator per project, or one for all.</h3>Each project gets an Orchestrator session on main. It creates and gives tasks, and starts, stops and restarts the team members who work them.</td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/team-light.webp" /><img src="docs/media/team.webp" alt="The project's team of bots and their messages" /></picture></td>
  </tr>
  <tr>
    <td><h3>Hermes, chief of all your projects.</h3><a href="https://github.com/NousResearch/hermes-agent">Hermes Agent</a> runs in Docker beside AVA, keeps the memory and leads the teams. Ask it from the app, Telegram or Discord.</td>
    <td><img src="docs/media/hermes.webp" alt="Hermes Agent: persona, configuration, connectors" /></td>
  </tr>
  <tr>
    <td><h3>A real editor when you want one.</h3>Explorer, source control, language servers, your linters. <kbd>Ctrl</kbd> <kbd>K</kbd> edits a selection in place; Claude Code's edits arrive as diffs you accept or reject.</td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/code-light.webp" /><img src="docs/media/code.webp" alt="A code session: explorer, git changes, an editor" /></picture></td>
  </tr>
  <tr>
    <td><h3>One memory. One harness.</h3>The vault every agent reads, plus AVA's skills and MCP servers (the board, the IDE, your project's own) so each agent knows the task, the conventions and the open file.</td>
    <td><picture><source media="(prefers-color-scheme: light)" srcset="docs/media/overview-light.webp" /><img src="docs/media/overview.webp" alt="A project: tasks in flight, services, README, time, release and team" /></picture></td>
  </tr>
</table>

And usage and plan limits per agent, project and model, a command palette, boards shared with your team, Docker,
dictation, your GitHub page, themes.

## Who it is for

The same app at three depths; open what you need, the rest stays out of the way.

- **Developers** get an IDE with agents built in: <kbd>Ctrl</kbd> <kbd>K</kbd>, autocomplete, language servers, source
  control, GitHub, terminals and a browser.
- **Product owners** never open a file: they write tasks on the board, give them to agents, read what came back and
  merge.
- **Everyone used to Claude Desktop** gets each agent as a chat, its tool calls folded, permissions answered in one
  click, and Hermes on their phone.

## Supported agents

| Agent                                                        | What AVA runs  |
| ------------------------------------------------------------ | -------------- |
| [Claude Code](https://claude.com/claude-code)                | `claude`       |
| [Codex](https://github.com/openai/codex)                     | `codex`        |
| [Cursor](https://cursor.com/cli)                             | `cursor-agent` |
| [Kilo](https://kilo.ai)                                      | `kilo`         |
| [Antigravity](https://antigravity.google)                    | `agy`          |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | in Docker      |

AVA finds them where they are installed, with several accounts each; Claude Code's and Codex's plan limits, usage
and estimated costs show per project and model. GitHub goes through the [GitHub CLI](https://cli.github.com) (`gh auth
login`); AVA stores no token.

## Built with AVA

AVA Code is made in AVA Code. Its backlog is a board in the app; [Claude Code](https://claude.com/claude-code) and
Codex take the tasks, move the cards through AVA's MCP server and open the pull requests. The maintainer decides what
gets built and reviews, and an experimental build ships every few hours, straight from the board: see
[the releases](https://github.com/TheoBIET/AVA-Code/releases) and [`CHANGELOG.md`](CHANGELOG.md). Stable releases
reach `main` once the experimental builds have been tried.

## Install

**macOS**: download the `.dmg` of the [latest release](https://github.com/TheoBIET/AVA-Code/releases/latest), for Apple
silicon or Intel.

> [!NOTE]
> Builds are not notarized yet: the first time, open AVA Code, then System Settings → Privacy & Security →
> **Open Anyway**.

**Linux** (x86_64, Ubuntu 22.04 or newer): download the `.AppImage`, `chmod +x` it and run it, or the `.deb` and
`sudo apt install ./AVA.Code_*.deb`. Both update themselves. Not on Linux yet: dictation's one-click whisper.cpp
install (put `whisper-cli` on your PATH instead), the Dock icon, macOS permissions and iOS simulators. The glass is
solid; "Open in Terminal" uses `x-terminal-emulator`, the folder picker `zenity`.

**Check your download**: each release's notes list its installers' MD5 and SHA-256 checksums, the MD5 linked to the
file's [VirusTotal](https://www.virustotal.com) report.

AVA Code reads your GitHub account through the [GitHub CLI](https://cli.github.com) (`gh auth login`) and finds your
agents where they are installed. It updates itself from the status bar; Settings → Updates switches to the
experimental channel, for the newest work before it reaches a stable release.

## How it works

```mermaid
flowchart LR
  you["You<br/>board, editor, chat"] --> app["AVA Code<br/>(Tauri: Rust + React)"]
  phone["Telegram · Discord"] --> hermes["Hermes<br/>(Docker)"]
  hermes -->|MCP| board
  app --> data[("ava.json<br/>projects, tasks")]
  app -->|git worktree| s1["Session<br/>branch + worktree"]
  orch["Orchestrator<br/>per project"] -->|starts members| s1
  s1 --> agent["Claude Code · Codex · Cursor · Kilo · Antigravity"]
  agent -->|MCP, 127.0.0.1:9130| board["AVA's task boards"]
  agent -->|IDE protocol| app
  agent --> vault[("Memory<br/>Obsidian vault")]
  hermes --> vault
  board --> data
```

AVA keeps its data in one JSON file on your machine and stores no token: GitHub calls take one from `gh auth token`
each time. Agents launched by AVA carry their project, so they write to its board (and the boards you link it to), and
Claude Code talks to AVA as to an IDE: the open file, the selection, and diffs for its edits.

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

## Star History

<div align="center">

[![Star History Chart](https://api.star-history.com/svg?repos=TheoBIET/AVA-Code&type=Date)](https://star-history.com/#TheoBIET/AVA-Code&Date)

</div>
