---
name: Issue triage
summary: Reads the GitHub issues opened since the last run, sizes and dedupes them, and files tasks on the board.
trigger: {"kind": "daily", "at": "09:00"}
precheck: {"kind": "newIssues"}
place: project
access: full
effort: medium
timeoutMinutes: 20
---
Triage the GitHub issues of {{project.name}} opened since the last triage. You run headless: nobody can answer you.

AVA's precheck found: {{precheck}}

1. List the new open issues: `gh issue list --state open --json number,title,author,labels,createdAt,url` (the precheck names them; without it, take the last day's).
2. Read each one whole (`gh issue view <number> --comments`) and decide:
   - **Kind**: bug, feature, question or chore.
   - **Size**: S (an hour or so), M (a day), L (more: say why).
   - **Priority**: urgent only for data loss, security or a broken main path; otherwise high, medium or low.
   - **Duplicate**: of another open issue, or of a task already on the board (`list_tasks` on AVA's ava-board MCP server; compare what they say, not only their titles).
3. On the board, through AVA's ava-board server, create one task per issue that is no duplicate: the issue's title; a description with its link, the problem in your words, the steps to reproduce or what done means, and the size; tags for its kind and size; status Backlog, or Todo when urgent. For a duplicate, comment the issue's link on the existing task instead.
4. Leave GitHub as it is: no label, no comment, no closing. (To let the triage label or comment, replace this step with what it may do.)

End with a table: issue, kind, size, priority, and the task made or the duplicate found.
