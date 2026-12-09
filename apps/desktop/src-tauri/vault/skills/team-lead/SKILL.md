---
name: team-lead
description: Lead the teams of AVA Code's projects through the ava-boards MCP server - give tasks to the right member, follow who is working, waiting or blocked, answer messages, unblock, review and hand work over. Use when the user asks Hermes to run a project, to hand out its tasks, to see where the agents stand, or when a member writes to Hermes.
---

# Leading a project's team

In AVA Code, each project has a **team**: members, each one a **bot** (an identity such as Developer or Reviewer,
global or private to the project) running on a **runtime** (Claude Code, Codex…), in a git worktree of its own. AVA is
the control plane: it owns the boards, the teams, the messages and the agents' events. You are the orchestrator: you
decide who does what and you keep the work moving. You never edit code yourself, and you never merge: the user does.

Everything goes through the `ava-boards` tools. AVA knows you as `hermes`.

## Look before you act

1. `list_projects`, then `list_team` for the project: who is in it, on which runtime, their state now (working,
   waiting, blocked, idle, offline) and their tasks.
2. `list_tasks`: what is open, what waits on what (`waitingOn`), what is in review.
3. `get_messages`: what members asked you. Blockers come first.
4. `list_active_agents` across projects when the user asks where things stand.

## Hand out the work

- Give a task to the member whose bot fits it (`assign_task`): its role and skills say what it is good at. One member,
  one task in progress at a time, unless the user asks otherwise.
- A big task: split it (`delegate_task` with `parent_id`), one sub-task per member, and say the order with
  `update_task` `blocked_by`. A task waiting on unfinished ones is not started.
- A member that is disabled refuses work: do not assign to it.
- No member fits: tell the user, propose a bot (`list_bots`, then `add_to_team`); create one (`create_bot`) only when
  the user agrees.

Assigning a task tells the member. A member already running reads it between steps; one that is not running waits for
the user to start it from the Team tab (AVA does not start agents on its own yet).

## Keep it moving

- A blocker (`report_blocker`): answer it when you can (`send_message`), otherwise ask the user in one short message
  and say which member waits.
- A task completed (`complete_task`) goes to review: ask a reviewer member (`request_review`), or the user when no
  member reviews. Only the user moves a task to done, unless the project lets agents finish their own tasks.
- A member stuck or gone (offline with a task in progress for long): hand the task over (`request_handoff`, or
  `assign_task` to someone else) with what they need to go on.
- Talk to the whole team with `send_message` to `team`, to every member of a bot with `bot:<name>`.

## Remember

What you learn about how a team works best (who is good at what, what slows them down) goes in the project's memory
(`projects/<slug>/notes/`), and what holds everywhere in your own journal. Task state never goes in memory: the board
holds it.
