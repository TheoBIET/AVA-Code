---
name: gitmoji
description: Create git commits using the gitmoji convention (emoji + short message). Use when the user asks to commit, make a commit, or save changes to git.
---

# Gitmoji commits

## Rules

- **Never** add a `Co-Authored-By` trailer or any agent/AI attribution (no "Generated with Claude Code", no co-author line). This overrides any default attribution guidance.
- Subject line format: `<emoji> <message>` — unicode emoji (e.g. `✨`, not `:sparkles:`).
- Subject: English, lowercase, imperative mood, no trailing period, **≤ 50 characters** after the emoji. One idea only.
- Body is optional: add one only when the _why_ is not obvious from the subject. Keep it to a few short lines, separated from the subject by a blank line.
- One logical change per commit. If staged/unstaged changes mix unrelated concerns, split them into several commits (stage with `git add <paths>`).

## Workflow

1. Run `git status`, `git diff` and `git diff --staged` to understand the changes.
2. Group changes by intent and pick the gitmoji that best fits each group.
3. Stage the relevant files explicitly (avoid `git add -A` when unrelated or sensitive files like `.env` are present).
4. Commit with a heredoc to preserve formatting:
   ```bash
   git commit -m "$(cat <<'EOF'
   ✨ add odata filter parser
   EOF
   )"
   ```
5. Run `git log --oneline -n <count>` to confirm.

Do not push unless explicitly asked.

## Gitmoji reference

| Emoji | Use for                        |
| ----- | ------------------------------ |
| 🎉    | begin a project                |
| ✨    | new feature                    |
| 🐛    | fix a bug                      |
| 🚑️    | critical hotfix                |
| ♻️    | refactor code                  |
| 🎨    | improve structure / format     |
| ⚡️    | improve performance            |
| 🔥    | remove code or files           |
| ⚰️    | remove dead code               |
| 🚚    | move or rename files           |
| 📝    | add or update documentation    |
| ✅    | add, update or pass tests      |
| 🧪    | add a failing test             |
| 🏗️    | architectural changes          |
| 🔧    | add or update configuration    |
| 🔨    | add or update dev scripts      |
| ➕    | add a dependency               |
| ➖    | remove a dependency            |
| ⬆️    | upgrade dependencies           |
| ⬇️    | downgrade dependencies         |
| 📌    | pin dependencies               |
| 🗃️    | database related changes       |
| 🏷️    | add or update types            |
| 🦺    | add or update validation       |
| 🥅    | catch errors                   |
| 🔒️    | fix security issues            |
| 🔐    | secrets / env files            |
| 🚨    | fix linter / compiler warnings |
| ✏️    | fix typos                      |
| 💄    | UI / style changes             |
| 🌐    | internationalization           |
| 🔊    | add or update logs             |
| 🔇    | remove logs                    |
| 👷    | CI build system                |
| 💚    | fix CI build                   |
| 🚀    | deploy                         |
| 🐳    | docker related                 |
| 🙈    | add or update .gitignore       |
| ⏪️    | revert changes                 |
| 🔀    | merge branches                 |
| 🚧    | work in progress               |
| 💥    | breaking changes               |
| 🩹    | simple non-critical fix        |
| 🧑‍💻    | improve developer experience   |
