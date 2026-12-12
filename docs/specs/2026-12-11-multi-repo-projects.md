# Projects of many repositories, or a whole GitHub organization

Asked: a project that is a GitHub organization (n-thing) holds many repositories, but AVA treats a project as one
repository. Loosen it: many repository services, from anywhere; following an organization brings its repositories in;
an existing one-repo project turns into a many-repo one easily.

## Where AVA assumes a project is one repository

Services already take a repository each (Halden Store has three), so "many repos" half exists. What is strict is
everything that takes **the project's folder** (`Project.path`) to be **the repository**:

| Where                                        | Assumption today                                                                | After                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `projects.rs › create_project`               | A new project is a new folder, `git init`-ed.                                   | "Several repositories" and "organization" make a plain parent folder, no `git init`. |
| `folders.rs › detect_paths`, `best_folder`   | The project's folder is the clone of one of its services.                       | Also finds each service's clone under the project's folder (`Service.folder`).       |
| `folders.rs › link_repo`                     | The folder's remote becomes a service.                                          | Unchanged (a parent folder has no remote: nothing happens).                          |
| `sessions.rs` (all)                          | Sessions are worktrees of `Project.path`; `~/ava/sessions/<folder>`.            | Worktrees of any repository of the project; a session remembers its service.         |
| `scm.rs` (Source control), status bar branch | git runs in the explorer's root (`files::root`).                                | git runs in the focused repository; paths stay relative to the explorer's root.      |
| `commit.rs › generate_commit_message`        | The diff of the explorer's root.                                                | The diff of the focused repository.                                                  |
| `sessions.rs › git_fetch` (autofetch)        | Fetches the explorer's root.                                                    | Fetches the focused repository.                                                      |
| `ReleasesView`                               | Releases of every GitHub service, merged by version.                            | Unchanged for one repo; in a project of several, all of them (default) or one.       |
| `ProjectOverview`                            | The side column and README follow the first GitHub service (a README switcher). | A header switcher: the focused repository, or all (the organization's README).       |
| `NewProjectDialog`                           | One choice: a name → a new git folder (or open a folder).                       | First choice: a repository, several repositories, a GitHub organization.             |
| `RepoPicker`                                 | The user's own repositories only.                                               | Also an owner's (organization's) repositories; archived and forks flagged.           |
| `skills.rs`, `mcp.rs`                        | Read in the project's folder, else the first GitHub repository's.               | Unchanged: in the parent folder they are the project's own (agents run there).       |
| `sync.rs › repo_of`, `local_copy`            | A shared project names one repository (the first GitHub service).               | Unchanged; services and the organization are each member's own, never sent.          |
| `memory.rs`, `website.rs`, `board.rs`        | Keyed by the project, not its repository.                                       | Unchanged.                                                                           |
| `files.rs`, `terminal.rs`, Code tab          | Work in `files::root` (the folder or a session).                                | Unchanged: in the parent folder they see every repository.                           |
| Pull requests                                | Only as task links (no view of their own).                                      | Unchanged.                                                                           |

## Decisions

1. **One model, three shapes.** A project has any number of repository services, from anywhere. Optionally it follows a
   GitHub organization or user account: `Project.org: Option<OrgLink { provider, login, linked_at, dismissed }>`.
   Never automatic: following lists the owner's repositories to add (archived and forks unticked, those already added
   shown as added); repositories created in it after `linked_at` show as a quiet suggestion on the Overview ("2 new
   repositories in halden · Add"), each can be dismissed (`dismissed`, by full name). Unfollowing keeps the services.
2. **Folders.** `Service.folder: Option<String>`: the repository's clone on this Mac (`Service.path` was already taken,
   for a monorepo package's folder). A one-repo project keeps `path` = its repository. A project of several has a
   parent folder as `path`; its services' clones are found under it by their remote (`repos::locate`, at launch and
   after services are added), or cloned there on demand (`gh repo clone`, one by one or all, never automatic).
   Agents, skills, MCP and the Code tab keep working in the project's folder, so they see every repository.
   `Project.parent_folder` tells such a folder from a one-repo project whose folder is not a repository yet: it is set
   by "Several repositories", by "Use this folder", and when clones are found below a folder that is not one.
3. **The focused repository.** `Project.repo_focus: Option<String>` (a service id): the repository the one-repo views
   follow, picked with a small switcher in Source control and Releases (shown only with two clones or more, so a
   one-repo project looks as before); the status bar names it before the branch. `repos::focus`: a session's worktree when
   one is open, else the focused service's clone, else the project's folder when it is a repository (as today), else
   the first clone. Source control's paths are given relative to the explorer's root (the repository's folder is
   prefixed), and path commands (stage, diff, gutter, blame) find the repository a path is in, so the Code tab, the
   diff tabs and the gutter work unchanged in the parent folder.
4. **Sessions.** A project's repositories for sessions are its folder (when a repository) and its services' clones.
   `ProjectSessions.repos` lists them with their branches; New session asks which one when there are several
   (default: the task's service, else the last used, kept in the browser's storage); `Session.service_id` remembers it. Removing, opening and
   switching to a session look for the worktree in every repository. The sidebar shows each session's repository (its
   service's icon, and its name in the list), only in a project of several.
5. **New project.** First choice: "A repository" (the flow of before), "Several repositories" (a parent folder, then
   the repository picker), "A GitHub organization" (pick from `gh`'s account and its organizations, then the
   organization's repositories, the active ones ticked).
6. **Converting.** The project's menu and Settings › Project: "Add repositories…" and "Follow a GitHub organization…".
   Once a project has several repositories while its folder is one of them, the Overview proposes the parent folder
   ("Use a parent folder…"): a preview of what changes, nothing moves on disk (the current clone stays the service's
   clone). The parent is proposed unless it is a developer folder (`~/Development`) or home: then a new folder in it,
   named after the organization or the project. Another folder can be chosen.
7. **Sync.** Services are each member's own and never sent; the organization link is too. Nothing in sync changes.

## What is left

- Pull requests per repository: there is no pull request view yet.
- "Open an existing folder" on a parent folder could make a service of each repository in it.
- GitLab groups (only GitHub owners can be followed).
- A clone outside the project's folder is not seen by the explorer and agents (the preview says so).
- Releases show every repository (each release with its repository) or one; the versions in the board are not yet per
  repository (a task with no service goes with every repository's release of its version).
- The Overview's "All repositories" adds up stars, forks, issues, pull requests and languages, and lists each latest
  release; the weekly activity, contributors and commits have no cheap sum and are hidden there.
- A project of one repository with side services in other repositories (Halden Store) gets no switcher: only projects
  with a parent folder, an organization or several clones do.
