# AVA Code: product

## Who and why

Project managers who run several software projects. Orca, Linear and Jira are built around developers and tickets;
Ava starts from the project manager's view: a project, the services it is made of, and where their code lives.

## MVP (now)

- Create, rename and delete a project, with a rich-text (Markdown) description.
- Each project has a kanban (Todo, In progress, Done): tasks with a title, a Markdown description and a linked service;
  sub-tasks are tasks too, two levels deep at most.
- A project can link its website; the site's favicon becomes the project's logo, unless one is picked (an emoji, an
  icon, a picture). Each project has a default banner (customisation comes next).
- Agents: Claude Code and Codex installed on the Mac, several accounts each (switch the default, sign in, open in
  Terminal), their usage-limit quotas, and usage statistics with the estimated API cost.
- Add services to a project; a service can be linked to a repository by URL (GitHub, or GitLab on any host).
- User settings: link a GitHub account through the GitHub CLI (`gh`), detected on the machine.
- Create services from GitHub repositories in a few clicks: pick one or several, each becomes a service named after
  its repository.
- Open a linked repository in the browser.

## Not yet

Tickets, agents, GitLab account linking, repository sync (PRs/MRs, pipelines), teams, auth, cloud sync. Each comes back as an experiment once the
core feels right.
