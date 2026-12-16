---
name: ava-board
description: Keep the project's task board in AVA Code in step with the work, through AVA's ava-board MCP server (ava-boards in older setups). Use when working on a task of a project AVA Code manages - when starting it, opening its pull request, finishing it - or when the user asks what is on the board.
---

# The project's board

AVA Code shows each project's tasks on a board, and AVA's `ava-board` MCP server (`ava-boards` in older setups) lets you read and move them. Keep the
board true while you work, so the user sees where things stand without asking. Without the board's tools, skip
this skill.

## Find your task

`list_projects`, then the project whose `folder` holds the current directory (a session's worktree belongs to its
project). `list_tasks` for that project; the task you work on is the one the user named, or the one whose title matches
the work. If none does and the work is more than a quick fix, ask whether to create one.

## Every task you create or start has

- `type`: feature, bug, improvement, chore, or epic.
- `priority`: urgent, high, medium or low.
- `size`: XS (up to 30 minutes of work), S (up to 2 hours), M (up to a day), L (up to 3 days), XL (more: split it).
- `tags`: the area of the work (`payments`, `design`), never people.
- `assignees`: who works on it; you, when you start it.
- `services`: the project's services it touches, when the project has some.

Set them in the `create_task` call, or with `update_task` when you start the task. The answers list what is still
missing (`Missing: size, tags`): fill it in. A sub-task takes its parent's tags and services when you give none.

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

A project can have columns of its own (`columns` in `list_projects`: id, name and `category`, one of backlog, todo,
started, review, done). Move tasks into them by id or name, following the team's flow; the ids above still work on such
a board, each standing for the first column of its kind.

A project can also have properties of its own, Notion-style (`properties` in `list_projects`, their options in
`list_properties`): single or multi-selects such as `Client` or `Tier`. Set a task's with `create_task` or `update_task`
(`properties: { "Client": ["ODP", "DAE"], "Tier": "2" }`; `null` clears one). `list_tasks` shows each task's own
(`properties`) and, read-only, its services' (`propertiesViaServices`): the task's says who it is for, its services' who
is impacted.

A project may use sprints (`sprints: true` in `list_projects`; `list_sprints` gives each one's dates, goal, state and
numbers in points, and the velocity). Plan a task into one with `create_task` or `update_task` (`sprint`: its name, or
`current` for the one under way; empty takes it out). `list_tasks` shows each task's `sprint`.

Every task has a key (`STO-12`, in `list_tasks` as `key`): `task_id` takes the key or its number as well as the id, and
the key belongs in branch names and commit messages. The description's `- [ ]` list is the task's checklist
(`checklist` in `list_tasks`): tick items with `- [x]` as you finish them. `size` is a T-shirt size, XS to XL; a
parent's sub-tasks add theirs on top as points, XS 1, S 2, M 3, L 5, XL 8 (`points` in `list_tasks`). A column can have a WIP
limit (`wipLimits` in `list_projects`): when a reply says a column is over it, finish work in it before starting more.

## People, bots and types

- `assignees` is everyone on a task, people and bots alike, the whole list: `you` for the user, a teammate by name
  (`"Lucas"`, added to the project when new), a team bot by its name, someone's bot as `"Bot (Owner)"`. `list_projects`
  gives each project's `people`; `list_tasks` shows each task's assignees by name. Team bots given a task are told.
- To get a team bot working, call `start_member` (its name, and the task): AVA starts it now in a session of its own,
  where it claims the task. `stop_member` stops it; `start_member` with `restart` starts it again. A task given by the
  project's orchestrator or by the lead starts its bot by itself. Team bots do not start each other.
- A team bot that needs an answer messages the lead (`send_message` to `lead`) or the user (`you`).
- A task in progress always has someone on it. Moved there (or created there) with no one, it gets you when you run as
  a team bot, else the user (`you`); whoever is already on it stays. Set `assignees` in the same call to give it to
  someone else, and never empty the list of a task in progress: someone is put back.
- Never put people in `tags`: tags are free labels (`design`, `payments`). If a board has tags naming people, move them
  to `assignees` and drop the tags.
- `type` says what kind of work a task is: `feature` (the default), `bug`, `improvement`, `chore`, or `epic` for a large
  task split into sub-tasks. Never use a tag for it.

## Delegating to a child agent

`delegate_task` starts a child agent now, in a session of its own (a worktree on a new branch off yours, or `base`),
and returns at once with its id. Delegate when a piece of the work is bounded (its files are known, a command says it
works) and can go on while you do something else; keep it yourself when it is a quick fix or when you would have to
explain everything you know. One clear outcome per child, and children whose paths do not overlap.

- `agent`: `claude`, `claude:opus`, `codex`, `codex:gpt-5.5`, or a team member's name. Mixing families is fine: the
  other one reviews.
- `prompt`: what to do and why, with what it needs to know: the child starts with nothing else.
- The brief, every time:
  - OWNS (`owns`): the paths and globs it may change, from the repository's root (`src/checkout/**`, `src/lib/api.ts`;
    a folder covers what is under it).
  - MUST NOT TOUCH (`must_not_touch`): what it must leave alone, even inside OWNS.
  - DONE MEANS (`done_means`): a shell command that must exit 0 in its worktree (`pnpm test checkout`).
  - RETURNS TO (`returns_to`): `lead` (the default), `orchestrator`, `you`, a member, or `task` (a comment only).
- `task_id` when it works on a task: the result is commented there. `mode: "interactive"` runs it in a terminal in AVA
  the user can look into, instead of headless.

When the child stops, AVA checks that every file it changed is inside OWNS and outside MUST NOT TOUCH, runs DONE MEANS
itself, and, when that passes, has an agent of the other family review the diff (Codex for Claude's work, Claude for
Codex's), sending it back for fixes when asked. The result comes back as a message of kind `result` (`get_messages`)
and in `list_delegations` (status, checks, DONE MEANS's last lines, the review's verdict, its branch). Merge or build on
its branch once it passed; `cancel_delegation` stops one and the children it started. AVA warns when two live children
own overlapping paths, and past the user's caps (review rounds, handoffs between agents) the delegation waits in the
user's inbox. A child may delegate in turn; each level counts as a handoff.

## Shared projects

A team's shared board (its project is shared in AVA) is worked on by several people's agents at once. Call
`claim_task` before starting a task: it moves the task in progress and makes it yours. If someone already holds it, the
tool says who: pick another task, or ask in its comments (`add_comment`). Call `release_task` when you are done or stop.
Offline, a shared board is read-only: say so and go on with the code.

Add what you learned that the next person needs to the description (keep what is there). Create sub-tasks
(`create_task` with `parent_id`) for real pieces of a large task, not for every step.

## Where to work

- Git worktrees go under `~/ava/sessions/<project folder>/<name>`, where AVA's sessions live: never next to the
  repository, never in the user's projects folder, and no copies or clones of a repository beside it.
- Screenshots, scratch files and backups go to `~/ava/var/<project folder>/` (or your own temp dir), never in the
  repository or its parent.

## Careful

- Only the board of the project you work in, unless the user asks for another.
- `archive_task` for work that is finished or dropped; `delete_task` only when the user asks for it.
- Never move a task to `done` before the work is merged or delivered.
