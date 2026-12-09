# AVA Code

A Mac app to run software projects with coding agents: each project, the services it is made of, the repositories
behind them, its tasks, and the Claude Code and Codex sessions working on it, each in a git worktree of its own.
In the spirit of Orca, Linear and Jira, narrower and quieter.

## Install

Download the `.dmg` of the [latest release](https://github.com/TheoBIET/AVA-Code/releases/latest) (Apple silicon and
Intel). Builds are not notarized yet: the first time, open AVA Code, then System Settings, Privacy & Security,
"Open Anyway". AVA Code then updates itself from the status bar.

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
