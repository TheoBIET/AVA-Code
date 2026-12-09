---
name: ava-board
description: Keep the project's task board in AVA Code in step with the work, through the ava-boards MCP server. Use when working on a task of a project AVA Code manages - when starting it, opening its pull request, finishing it - or when the user asks what is on the board.
---

# The project's board

AVA Code shows each project's tasks on a board, and the `ava-boards` MCP server lets you read and move them. Keep the
board true while you work, so the user sees where things stand without asking. Without the `ava-boards` tools, skip
this skill.

## Find your task

`list_projects`, then the project whose `folder` holds the current directory (a session's worktree belongs to its
project). `list_tasks` for that project; the task you work on is the one the user named, or the one whose title matches
the work. If none does and the work is more than a quick fix, ask whether to create one.

A task with `waitingOn` waits on unfinished tasks (`blockedBy`): do not start it before them unless the user asks. When
a task you create needs another done first, say so with `update_task` and `blocked_by` (all the ids it waits on).

## Move it as the work goes

| When                                  | `update_task`                                 |
| ------------------------------------- | --------------------------------------------- |
| You start the work                    | `status: "inProgress"`                        |
| It is built and waits to be tried     | `status: "inTesting"`                         |
| A pull request is open                | `status: "inReview"`, `pull_request: "<url>"` |
| It is approved and waits to be merged | `status: "waitingForMerge"`                   |
| It is merged or delivered             | `status: "done"`                              |

Add what you learned that the next person needs to the description (keep what is there). Create sub-tasks
(`create_task` with `parent_id`) for real pieces of a large task, not for every step.

## Careful

- Only the board of the project you work in, unless the user asks for another.
- `archive_task` for work that is finished or dropped; `delete_task` only when the user asks for it.
- Never move a task to `done` before the work is merged or delivered.
