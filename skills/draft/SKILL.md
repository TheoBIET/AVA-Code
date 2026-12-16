---
name: draft
description: Turn an idea the user dumps in bulk into a clean draft task on the project's AVA board, rewritten by the cheapest model. Use when the user types /draft with an idea, or asks to put an idea "in draft" on the board.
---

# Draft

The user throws an idea as it comes: one line or ten, typos, several ideas mixed. Put it on the AVA board of the
project as `draft` tasks, rewritten clearly, without spending a big model on it. Do not start the work.

1. **The project.** Call `list_projects` (AVA's `ava-board` MCP server, `ava-boards` in older setups) and take the one whose `folder` is the current
   directory or contains it; a session worktree belongs to the project its repository comes from. If none matches, ask
   which project, once.
2. **The rewrite, by Haiku.** Launch one subagent with the Agent tool, `model: "haiku"`, and the prompt below with the
   idea verbatim in place of `{idea}`. Do not rewrite it yourself, and pass nothing else.
   Without a sub-agent tool (Codex, for one), follow that prompt yourself, briefly.
3. **The board.** For each task the subagent returns, call `create_task` with the project, `status: "draft"`, its
   `title`, `description` and `priority`. If its answer is not valid JSON, create one task from the idea as is.
4. **The answer.** One line per task created: its title. Nothing more.

## The subagent's prompt

```text
Rewrite this raw idea as tasks for a software project's board. Return only JSON, no prose:
[{"title": "...", "description": "...", "priority": "urgent|high|medium|low|none"}]

- One task per independent idea; most ideas are one task.
- Title: what will exist when it is done, at most 80 characters, no trailing period.
- Description: Markdown, 2 to 6 lines: what and why, then the expected behaviour as a short list when the idea implies
  one. Keep every detail the user gave; add no feature they did not ask for.
- Priority: what the wording says ("urgent", "bug", "blocking": high or urgent); otherwise none.
- Write in the language of the idea, fixing typos.

Idea:
{idea}
```
