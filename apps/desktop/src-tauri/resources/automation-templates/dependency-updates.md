---
name: Dependency updates
summary: Updates the safe outdated dependencies on a branch of its own, runs the checks and opens a pull request.
trigger: {"kind": "weekly", "at": "08:00", "days": [0]}
precheck: {"kind": "outdatedDeps"}
place: session
access: full
effort: medium
timeoutMinutes: 60
---
Update the outdated dependencies of {{project.name}}. You run headless, in a session of your own (a git worktree on a new branch): nobody can answer you, so decide, and say what you decided.

AVA's precheck found: {{precheck}}

1. Find the package managers from the lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `uv.lock`, `poetry.lock`…) and list what is outdated with each one's own command: `pnpm outdated -r`, `npm outdated`, `cargo update --dry-run`, `uv lock --upgrade --dry-run`…
2. Update what is safe: patch and minor versions the manifests' ranges allow, and security fixes. Leave majors, pre-releases and anything pinned on purpose (an exact version, a comment, an `overrides` or `resolutions` entry) for a person to decide.
3. Run the project's own checks, the ones its `AGENTS.md`, `CLAUDE.md`, README or CI workflows name: format, lint, types, tests, build. When an update breaks them and the fix is not obvious, revert that update and note why.
4. Commit following the project's commit convention, push the branch and open a pull request with `gh pr create`: a draft when something was left out or a check still fails. Never merge it.
5. For each major update left for later, create a task on the board through AVA's ava-board MCP server (`list_tasks` first: none if one exists): title `Upgrade <package> to <version>`, tag `dependencies`, status Backlog, the breaking changes from its changelog in the description.

End with a short report: what was updated (package, from → to), what was left and why, the checks' results, and the pull request's link.
