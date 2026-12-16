---
name: Stale branches and pull requests
summary: Lists the branches and pull requests nobody touched for two weeks, in one cleanup task. Deletes nothing.
trigger: {"kind": "weekly", "at": "16:00", "days": [4]}
place: project
access: full
effort: low
timeoutMinutes: 15
---
Find what has gone stale in the repository of {{project.name}}. You run headless: nobody can answer you. Delete, close and push nothing.

1. `git fetch --prune --quiet`, then list the remote branches with the date and author of their last commit (`git for-each-ref --sort=committerdate refs/remotes --format='%(committerdate:short) %(authorname) %(refname:short)'`). Stale: no commit for 14 days, and not the default branch. Set apart those already merged (`git branch -r --merged origin/HEAD`): they can go.
2. List the open pull requests: `gh pr list --state open --json number,title,author,updatedAt,isDraft,reviewDecision,url`. Stale: not updated for 14 days. Say whom each one waits for: its author (changes asked, failing checks) or a reviewer.
3. Match them with the board (`list_tasks` on AVA's ava-board MCP server): a stale pull request whose task is still in progress is worth a word.
4. On the board, create one task `Stale branches and pull requests, {{date}}` (tag `chore`, status Backlog) holding the lists below, or, when an earlier week's is still open, update its description instead.

End with three lists: merged branches safe to delete; stale unmerged branches (author, age); stale pull requests (whom they wait for).
