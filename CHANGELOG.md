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
