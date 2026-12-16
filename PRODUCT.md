# AVA Code: product

## What it is

A Collaborative Agentic OS: one Mac app to run software projects with coding agents. Each project, the services it
is made of, its task boards, and the agents working on it (Claude Code, Codex, Cursor, OpenCode, Kilo, Antigravity), each in a git
worktree of its own, with a memory they all share. AVA builds itself: AVA Code is made with AVA Code.

## Who it is for

Everyone, the way they want: the developer who lives in the Code tab with Ctrl+K, the product owner who only uses the
boards, the person who just talks to an agent. Modular: no persona wins over the others, every part stands on its own.

## Choices (December 2026)

- **Orchestration first.** Boards agents read and write (MCP), sessions on worktrees, bots and teams, usage and costs
  per agent. This is where AVA differs from editors and from ticket tools.
- **The Code tab is a real editor:** good enough that a developer can leave VS Code or Cursor completely.
- **Agents run on what the user already has:** their own Claude Code, Codex, OpenCode or Kilo, on their own subscription
  (or, through OpenCode, their company's own models). Background
  work (automations, the memory's consolidation) runs as headless calls of the agent they picked, and Home's chat is
  that agent too, leading every project's board and team. Hermes Agent did this before and was removed (2026-12-12).
- **One memory:** the Obsidian vault, a folder per project, shared by every agent and readable by a person. Agents
  launched by AVA write there, not in their CLI's own memory.
- **Local first, shared when asked:** data in `ava.json` on the Mac; shared projects through a self-hosted sync
  server, signed in with GitHub's device flow (no GitHub token reaches the server).
- **Still building.** Fix what loses data or leaks access; no heavy production work (migrations framework, telemetry,
  packaging) until the product settles.

## Next (in order)

1. Headless agent runs.
2. Automations (schedules and events), the vault's consolidation the first one.
3. A "needs you" inbox across projects.
4. CI and review feedback sent back to the agent that owns the work.

The board "AVA Code" in AVA holds the backlog and its state.

## License

FSL-1.1-ALv2 (`LICENSE.md`): source-available, Apache 2.0 two years after each release.
