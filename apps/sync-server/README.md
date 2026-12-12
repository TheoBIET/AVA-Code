# ava-sync

AVA Code's sync server: the boards of shared projects. Members' AVA talk to it over HTTP and follow its changes as
server-sent events; agents reach it through AVA's local boards MCP, which relays. Identity is GitHub's: each request
carries the person's `gh` token, checked against GitHub and never stored.

## Run it

```sh
cargo run -p ava-sync                      # http://127.0.0.1:9140, data in ./ava-sync.db
docker build -f apps/sync-server/Dockerfile -t ava-sync .
docker run -p 9140:9140 -v ava-sync-data:/data ava-sync
```

| Variable                    |                                                                                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                      | When set (Railway sets it), listens on `0.0.0.0:$PORT`.                                                                                                                                 |
| `AVA_SYNC_ADDR`             | Otherwise where to listen; `127.0.0.1:9140` by default, `0.0.0.0:9140` in the image.                                                                                                    |
| `AVA_SYNC_DB`               | The SQLite file; `/data/ava-sync.db` in the image: mount a volume at `/data`.                                                                                                           |
| `AVA_SYNC_DEV_TOKENS`       | `token=login,…`: accepts these fixed tokens instead of asking GitHub, to try two people on one Mac. **Never set it on a server others reach**: anyone with a token would be that login. |
| `AVA_SYNC_GITHUB_CLIENT_ID` | Another GitHub OAuth App for admins to sign in with (device flow enabled), instead of AVA Code's.                                                                                       |

## Setting up

A new server has no owner, and nobody may use it yet. It prints a setup code in its logs:

```
  ava-sync: this server has no owner yet.
  Open https://code.example.com in a browser, enter this setup code, then sign in with GitHub:

      K7QM-3XWP-9DTR
```

Open the server in a browser, enter the code, and sign in with GitHub (a code to enter on github.com, nothing to
configure): your account owns the server. A restart before then prints a new code.

Only enter a GitHub code you asked for yourself on the server's page: someone who sends you one, asking you to
"confirm AVA Code", would get your session.
With `AVA_SYNC_DEV_TOKENS` there is no setup: the server is open to every account.

## Console

The server's web console, at `/`, for the server's owner and the admins they choose, signed in with GitHub. It is
`apps/console`, built into the binary (the Dockerfile builds it first; a server built without it serves plain pages):

- **Overview**: shared projects, people, open tasks, agents working now, the agents' estimated cost over 30 days, and
  what is happening, live.
- **Projects**: every shared project: members, its board by status, who works on what, its activity and cost.
- **People**: everyone who uses the server, their projects and roles, last activity and cost; **who may use the
  server**: GitHub logins, or `org:name` for every member of an organisation (checked with the person's own token,
  which `gh` gives `read:org`). Taking an entry off counts at once, open event streams included.
- **Costs**: tokens and estimated cost (at API prices), by project, person, agent, model and period.
- **Activity**: the boards' task activity and the audit log (kept 90 days: sign-ins refused, admins signing in,
  allowlist changes, projects created, requests to join, approvals, role changes, removals and leaves, auto-accept,
  forced releases), filterable.
- **Settings**: **Collect agents' usage** (on by default), deleting what was collected, and the admins (the owner adds
  and removes them).

Entries are GitHub logins, not account ids: if someone on the list renames their account, take the old login off,
since anyone may register it.

With `AVA_SYNC_DEV_TOKENS` the console is open, as `dev`, under a "Development mode" banner. To work on it:
`pnpm --filter @ava/console dev` (proxies `/api` to a server on `127.0.0.1:9140`).

### Agents' usage

AVA sends each shared project's agent usage to its server, hourly, while the server collects it (its snapshot says
`collectsUsage`): per person, Mac (a hash of its hardware id), day, agent and model, the requests, tokens and estimated
cost. Numbers only: never prompts, messages or files. Reports are resent whole; the server keeps the highest figure of
each day, so nothing counts twice and a Mac that lost old logs never lowers it. Turned off, reports are dropped.

## Railway

`railway.json` builds the Dockerfile and checks `/health`. Create the service from this repository, add a volume mounted
at `/data`, and leave `PORT` to Railway (or pin it, and point the domain at the same port). Open its address and set
it up with the code from its Deploy Logs, then set its URL as `sharing.server` in AVA's `settings.json` (or as
`DEFAULT_SYNC_SERVER` in `apps/desktop/src-tauri/src/sync.rs`).

## Routes

`/health`, `/join/{id}` (the page a share link opens), and with a `Bearer` token: `POST /projects`,
`GET /projects?repo=owner/name`, `GET /projects/{id}` (snapshot), `GET /projects/{id}/events` (server-sent events),
`PUT /projects/{id}/settings`, `POST /projects/{id}/requests`, `DELETE /projects/{id}/requests/{login}`,
`PUT|DELETE /projects/{id}/members/{login}`, `PUT|DELETE /projects/{id}/tasks/{task}`, `PUT /projects/{id}/order`,
`POST|DELETE /projects/{id}/tasks/{task}/claim`, `POST /projects/{id}/heartbeat`, `PUT /projects/{id}/usage`
(`{device, days: [{day, agent, model, requests, input, output, cacheRead, cacheWrite, cost}]}`).

The console's API is `/api/admin/*` (`state`, `setup`, `login`, `device`, `logout`, `overview`, `projects`,
`projects/{id}`, `people`, `costs`, `activity`, `settings`, `allowed`, `admins`, `usage`, `events`): the admin session's
cookie, and its CSRF token in `X-CSRF-Token` on every change.
