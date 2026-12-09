<p align="center"><img src="site/icon.png" width="96" height="96" alt="" /></p>

<h1 align="center">AVA Code</h1>

<p align="center">
  <a href="https://theobiet.github.io/AVA-Code/">Website</a> ·
  <a href="https://github.com/TheoBIET/AVA-Code/releases/latest">Download</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

A Mac app to run software projects with coding agents: each project, the services it is made of, the repositories
behind them, its tasks, and the Claude Code and Codex sessions working on it, each in a git worktree of its own.
In the spirit of Orca, Linear and Jira, narrower and quieter.

![Home: the agents at work and the tasks in progress, across projects](docs/screenshots/home.png)

## What it does

- **Projects and services**: each project, its services and their GitHub or GitLab repositories, with the README,
  releases, activity and the packages of a monorepo.
- **Tasks**: a board or a list from backlog to done, sub-tasks, priorities, versions, due dates, saved views, links to
  the pull request and the issue. Agents drive the boards too, through an MCP server inside AVA.
- **Sessions**: a git worktree per piece of work, with Claude Code or Codex opened in it; agents cut off by a crash
  are offered to resume.
- **Code**: files, git changes, split editors, terminals and a browser in tabs, problems from the project's own
  linters, commit messages written from the [gitmoji](https://gitmoji.dev) convention, Ctrl+K edits, autocomplete from
  a local model. Claude Code run in AVA sees the open file and the selected lines, as in an IDE, and its edits open as
  diffs to accept or reject.
- **Memory**: an Obsidian vault with a folder per project, synced with a private GitHub repository and read by the
  agents.
- **Usage**: what Claude Code and Codex spend per day, project and model, the plan limits, and Hermes Agent's API
  spend apart.
- **Hermes**: an optional [Hermes Agent](https://github.com/NousResearch/hermes-agent) in Docker, versioned, with its
  persona, memory, conversations and model.

![A project's task board](docs/screenshots/tasks.png)

## Install

Download the `.dmg` of the [latest release](https://github.com/TheoBIET/AVA-Code/releases/latest) (Apple silicon and
Intel). Builds are not notarized yet: the first time, open AVA Code, then System Settings, Privacy & Security,
"Open Anyway". AVA Code then updates itself from the status bar; Settings, Updates switches to the experimental
channel, for the newest work before it reaches a stable release.

AVA Code reads your GitHub account through the [GitHub CLI](https://cli.github.com) (`gh auth login`); it stores no
token.

## Develop

Tauri 2 (Rust) and React 19, in a pnpm and turbo monorepo. Node is pinned in `.nvmrc`.

```sh
pnpm install
npx skills install   # the agent skills, from skills-lock.json
pnpm dev             # the app
pnpm dev:web         # the UI alone in a browser, on sample data
```

Checks: `pnpm format:check`, `pnpm lint`, `pnpm check-types`, `cargo clippy --workspace --all-targets -- -D warnings`,
`cargo test --workspace`. Start with `AGENTS.md`, `PRODUCT.md`, `DESIGN.md` and `docs/HANDOFF.md`.

Releases follow `CHANGELOG.md`: `pnpm bump x.y.z`, a changelog entry, a `🔖 release x.y.z` commit and a `vx.y.z` tag.

The website is `site/`, published to GitHub Pages from `main` by `.github/workflows/pages.yml`, with the screenshots in
`docs/screenshots/`.
