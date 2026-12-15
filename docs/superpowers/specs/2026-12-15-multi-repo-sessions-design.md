# Multi-repo sessions

Status: written 2026-12-15 from a brainstorm with the user about using AVA in a company team whose products are
spread over many repositories (board card AVA-532). The calls marked **(my call)** are the spec writer's, made after
reading the code; the rest is the user's.

## Intent

In a team whose code lives in many repositories, a task almost always touches several of them: a shared library and
the services that use it, a CI template and the projects that include it (user: "ça arrive beaucoup, presque
toujours"). Today a session is one git worktree of one repository (`Session::service_id`, `sessions.rs`), so such a task
needs two sessions, two agents and the user carrying the order between them. AVA does not open the sibling repository
to the agent, and its views refuse files outside the session's repository.

A **multi-repo session** is one session over several repositories: a worktree per repository, all on the same branch,
kept together in one folder, where one agent (or a lead and its delegates) works on all of them and can test them
together. It is a general feature of AVA, not one team's layout: any project of several repositories (AVA-451) can
start one.

## How the repositories reference each other

The user's team links its repositories through **registries**, not relative paths: TypeScript libraries through
GitLab's npm registry, Python packages through GitLab's PyPI registry, and GitLab CI templates through
`include: project/ref/file`. So keeping the workspace's folder layout matters less than **pointing a consumer at the
library's branch** while the session lives, and never committing that.

## Goals

- **Start one**: New session (and a task's "start a session") can pick several repositories of the project. The task's
  services (`Task::service_ids`, several already) are the default set. One branch name for all of them; a base branch
  per repository, defaulting to each repository's default branch.
- **One folder**: `~/ava/sessions/<project>/<session>/<repo>` with one worktree per repository. `<repo>` is the clone's
  path relative to the project's folder when the clone is inside it (so a grouped layout such as `libs/core` is kept),
  else the clone's folder name **(my call)**. The session folder is not a git repository and holds no symlinks.
- **One agent, all repositories**: the agent starts at the session folder and works in every worktree. Terminals and
  chats opened in the session start there too.
- **One tile**: the sidebar, Home, task cards and the inbox show a multi-repo session as one session, with its repositories
  listed inside it (name, changes, ahead/behind, merge state, each repository's PR/MR).
- **Per-repository git**: Changes, Source control, commits, push and PR/MR are per repository, side by side. Source control
  gets the repository switcher it already has for projects of several repositories (hidden today when a session is
  open, `SourceControl.tsx:144`).
- **Grow and shrink**: add a repository to a running multi-repo session (a new worktree on the session's branch) or
  drop one (removes its worktree; its branch on request). Only a multi-repo session grows: a one-repository session
  never turns into one, since its worktree would have to move under a running agent, whose history is keyed by its
  folder; start a multi-repo session instead. One picked in New session is an ordinary session; a multi-repo session
  shrunk to one repository stays a multi-repo session of one **(my call)**.
- **Every PR/MR on the task**: `Task::pull_request` (one link) becomes a list, the first one kept in the old field so
  older files and versions still read it. Cards, the task modal, the boards MCP (`update_task` takes a list, adding to
  it) and CI watching read the list **(my call)**.
- **Linking, never committed** (phase 2, below): while the session lives, a consumer in it uses the library's worktree
  instead of the registry's version, for npm/pnpm and Python. AVA undoes it when the session ends and keeps it out of
  commits.
- **Delegations inside**: a lead in a multi-repo session can delegate parts of it (`delegate_task`); a brief's OWNS and
  MUST NOT TOUCH are paths relative to the session folder (`libs/core/**`). DONE MEANS runs at the session folder.
- **Nothing changes for one repository**: a session of one repository is made, stored, listed and shown exactly as
  today.

## Non-goals

- Mirroring the whole workspace in the session (the other repositories symlinked in): it lets an agent edit the main
  clones through a link, and with registries it buys little.
- Rewriting GitLab CI `include: ref:` to the session's branch automatically (phase 3 at the earliest; by hand until
  then).
- Merging in dependency order, publishing the library, bumping the consumer: the board carries that order (sub-tasks
  with `blocked_by`, and the workflow rules of AVA-534), not the session.
- GitLab merge requests: AVA-531 brings GitLab on par with GitHub. Multi-repo sessions work with whatever forge support
  exists; GitHub first.
- Packages of one monorepo: a monorepo is one repository, one worktree, as today.

## Anti-goals

- Touching the main clones from a session. Every path an agent, a terminal or the Code tab writes in a session is
  inside one of the session's worktrees.
- A linked dependency reaching a commit, a push or a merge request.
- A single-repository session behaving differently from today.

## Approaches weighed

- **A. A group of ordinary sessions, each in its usual place** (`~/ava/sessions/<repo>/<name>`), tied by a group id;
  the agent starts in a "main" repository with `--add-dir` for the others. Cheapest, since every member is a normal
  session, but there is no single folder: the explorer and the Code tab see one repository at a time, and the agent
  has a favourite.
- **B. One session folder mirroring the workspace's tree**, a worktree per touched repository and symlinks to the
  others. The agent sees everything, but about forty places that run git at the session's path must learn that it is
  not a repository, and the symlinks let edits land in the main clones. With registries, the mirror is of little use.
- **C. A group of ordinary sessions kept together in one folder, no symlinks.** Chosen by the user. Git sees normal
  worktrees, so listing, merge state, per-repository PRs, CI and isolation keep working repository by repository; AVA
  adds the group (one tile, the agent at the group's folder, the explorer on it) and teaches the few places that run
  git at the session's root to go repository by repository.

## Design

### Model

- `Session` (one worktree, as today) gets `group_id: Option<String>` (`#[serde(default)]`). Members of a group are
  ordinary sessions: same branch, each with its `service_id`, `path` (its worktree), `base`.
- A new `SessionGroup` in `Project::session_groups` (`#[serde(default)]`): `id`, `name`, `path` (the group folder),
  `branch`, `created_at`, `task_id`, `agent`, `member_id`, `slot`, `goal`, `focus` (the member Source control and the
  one-repository views follow). The fields that belong to the work rather than to a worktree (task, agent, member, port
  slot, goal) live on the group; members leave theirs empty **(my call)**.
- The UI gets one list of "sessions" where a group is one entry with `members`. `SessionView` grows
  `members: Vec<MemberView>` for a group, with each member's numbers.

### Creating

- The branch name must be free in every chosen repository; the session folder must be free.
- Each member: `git worktree add --no-track -b <branch> <group>/<repo> <base>` in its repository, then the per-worktree
  setup that exists today (`copy_untracked` of `.mcp.json`). A repository without a first commit is refused, as today.
- Partial failure: the worktrees already made are removed and the group is not stored **(my call)**.
- Isolation **(my call)**: each member gets its own block of ports (a slot per member, as an ordinary session has
  today), so an API and a web app in one session do not both get `PORT=41000`. Each member's `.env.ava` also names the
  other members' ports, prefixed with the member's name (`AVA_CORE_PORT`, `AVA_API_PORT`…), so the services of one
  session find each other. A process started at the group folder (not inside a member) gets every member's prefixed
  ports and no bare `PORT`.
- Sessions AVA starts on its own follow the task **(my call)**: a headless run, an automation or a delegation without a
  lead session, on a task with several services, starts a multi-repo session over them (today `session_off` takes the
  first service). A CI-fix run works in the existing session of the failing PR's branch; in a group, at the group
  folder with Source control on that PR's repository.

### Listing and state

- Members are found as today (`git worktree list` per repository) and gathered by `group_id`. A worktree inside a
  group's folder is not "misplaced" and is never moved by `move_misplaced`.
- The group's numbers: changes and ahead summed; behind the largest; last commit the newest; merge state **Merged** only
  when every member is merged, **Stale** when every member is stale, else **Active**.
- A group whose folder is gone, or with no member left, is dropped like a session removed outside AVA.

### Where things run

- Agent, terminals, chats and headless runs: cwd is the group folder. `AVA_BRANCH` is the group's branch (today it is
  read from git at the cwd, which is not a repository there). Agents get no `--add-dir`: every member is below the cwd.
- Codex in a folder that is not a git repository: check how `codex` and `codex exec` behave (trust prompt,
  `--skip-git-repo-check`) and pass what is needed.
- The explorer and the Code tab root at the group folder; `files::inside`/`own_folder` accept it; git status per file
  comes from the member it is in.
- Source control, `/btw` (`aside.rs`), the branch in the title bar, Design's canvas and the other one-repository views
  follow the group's `focus` member, switched with the repository switcher.
- CI and PRs are keyed by repository as well as branch (`ci.rs` keys `(project, branch)` today): one branch across
  several repositories means several PRs.
- Delegations: a child started from a group is a group of the same repositories by default; `base_commit`, changed
  files and diffs are per member; OWNS/MUST NOT TOUCH globs are matched on paths relative to the group folder.
- Claims and heartbeats on shared boards use the group's branch.
- The standing instructions that tell agents a session is one worktree (the placement rule, `sessions.rs`; the
  delegation prompt, `delegations.rs`) say what a multi-repo session is: one folder per repository, commit in each,
  one PR per repository.

### Removing

- Every member's worktree is removed (and its branch on request), then the group folder. A member that cannot be
  removed (uncommitted changes without force) stays, and the group stays with it, with the reason shown.

### Phase 2: linking a library into its consumers

- For a member that is a package used by another member: npm/pnpm/yarn consumers use the library's worktree (a local
  link), Python consumers get an editable install of it in their environment (`uv pip install -e`, or pip).
- **Only mechanisms that change no tracked file** (a link inside `node_modules`, an editable install in a virtual
  environment) **(my call)**. Agents commit with git directly, and a hook to stop them would have to live in the main
  clone's `.git` (or turn on per-worktree config there), which touches the main clones. A package manager with no such
  mechanism is not linked: the session says so and the agent is told how to try the library by hand.
- The session shows what is linked ("linked: libs/core → projects/x/api").
- Undone when the session or the member is removed.
- Which mechanism per package manager is left to the builder, under the rule above.

## Phases

1. Groups: model, create, list, one tile, cwd at the group folder, per-repository Source control, remove, grow and
   shrink, ports per member. Delegations, runs, automations and CI keyed by repository; a task's list of PRs.
2. Linking libraries into consumers (npm/pnpm/yarn, Python).
3. Later, if asked: CI template `ref` to the session's branch; a guided release order with the workflow rules.

## Testing

- Rust tests on generated repositories (a temp folder of small git repos with local bare remotes, one library and two
  consumers), shared with AVA-524's sample: create a group, list it, aggregate its state, remove it, partial failures.
- `pnpm dev:web`: the sample data (Halden) gets a project of several repositories with one multi-repo session, so the
  sidebar tile, the session's repositories and Source control's switcher are built and screenshotted without Rust.

## Left to the builder

- The exact UI of the tile's repository list and of New session's multi-select.
- The linking mechanism per package manager (phase 2), within the "never committed" rule.
- How the delegation brief UI shows paths relative to the group folder.
