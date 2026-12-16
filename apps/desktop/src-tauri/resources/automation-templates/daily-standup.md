---
name: Daily standup
summary: Sums up the last working day from the board and the repository: what moved, what shipped, what is stuck.
trigger: {"kind": "weekly", "at": "09:00", "days": [0, 1, 2, 3, 4]}
precheck: {"kind": "activity"}
place: project
access: full
effort: low
timeoutMinutes: 10
---
Write the standup of {{project.name}} for {{date}}: what happened since the last working day. You run headless: nobody can answer you. Change nothing in the repository or on the board.

AVA's precheck found: {{precheck}}

1. The board, through AVA's ava-board MCP server: `list_tasks`, then the tasks that moved, were created or got comments since then. Note who works on what: the assignee, the agent.
2. The repository: `git fetch --quiet`, then `git log --branches --remotes --since="1 day ago" --format="%h %an %s"` (since Friday on a Monday), and `gh pr list --state all --search "updated:>=<that day>"` for the pull requests opened, merged or reviewed.
3. What is stuck: tasks in progress with no activity for two days, pull requests waiting more than a day for a review, failing checks on open pull requests (`gh pr checks`).

Write it short, in Markdown, under **Done**, **In progress** and **Stuck** (each line with who, and the task's key or the pull request's number), then **Today**: the first three tasks of Todo by priority. No preamble.

If the project has a folder in the memory vault, append one line to today's journal there, as the vault's AGENTS.md says: `- HH:MM [standup] <one sentence>`.
