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

| Variable               |                                                                                                                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                 | When set (Railway sets it), listens on `0.0.0.0:$PORT`.                                                                                                                                                                                                    |
| `AVA_SYNC_ADDR`        | Otherwise where to listen; `127.0.0.1:9140` by default, `0.0.0.0:9140` in the image.                                                                                                                                                                       |
| `AVA_SYNC_DB`          | The SQLite file; `/data/ava-sync.db` in the image: mount a volume at `/data`.                                                                                                                                                                              |
| `AVA_SYNC_DEV_TOKENS`  | `token=login,…`: accepts these fixed tokens instead of asking GitHub, to try two people on one Mac. **Never set it on a server others reach**: anyone with a token would be that login.                                                                    |
| `AVA_SYNC_ADMINS`      | GitHub logins, comma-separated. Set, the server is **closed**: only its admins and the logins or organisations on the allowlist they keep at `/admin` use it; everyone else gets "This sync server is private". Unset, it is open to every GitHub account. |
| `GITHUB_CLIENT_ID`     | The GitHub OAuth App admins sign in to `/admin` with.                                                                                                                                                                                                      |
| `GITHUB_CLIENT_SECRET` | Its secret.                                                                                                                                                                                                                                                |
| `AVA_SYNC_PUBLIC_URL`  | The server's address as people reach it, `https://code.example.com`: the OAuth callback is `$AVA_SYNC_PUBLIC_URL/admin/callback`.                                                                                                                          |

## Admin page

`/admin`, for the logins in `AVA_SYNC_ADMINS`, signed in with GitHub:

- **Who may use the server**: GitHub logins, or `org:name` for every member of an organisation (checked with the
  person's own token, which `gh` gives `read:org`). Taking an entry off counts at once.
- **Activity**: access and administration, kept 90 days: sign-ins refused, admins signing in, allowlist changes,
  projects created, requests to join, approvals, role changes, removals and leaves, auto-accept, forced releases.

Entries are GitHub logins, not account ids: if someone on the list renames their account, take the old login off,
since anyone may register it.

To set up sign-in, create a GitHub OAuth App (GitHub › Settings › Developer settings › OAuth Apps › New): any name,
homepage `$AVA_SYNC_PUBLIC_URL`, callback `$AVA_SYNC_PUBLIC_URL/admin/callback`. Put its client id and a new client
secret in `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.

## Railway

`railway.json` builds the Dockerfile and checks `/health`. Create the service from this repository, add a volume mounted
at `/data`, and leave `PORT` to Railway (or pin it, and point the domain at the same port). Set the admin variables
above to keep the server to your team. Then set its URL as `sharing.server` in AVA's `settings.json` (or as
`DEFAULT_SYNC_SERVER` in `apps/desktop/src-tauri/src/sync.rs`).

## Routes

`/health`, `/join/{id}` (the page a share link opens), and with a `Bearer` token: `POST /projects`,
`GET /projects?repo=owner/name`, `GET /projects/{id}` (snapshot), `GET /projects/{id}/events` (server-sent events),
`PUT /projects/{id}/settings`, `POST /projects/{id}/requests`, `DELETE /projects/{id}/requests/{login}`,
`PUT|DELETE /projects/{id}/members/{login}`, `PUT|DELETE /projects/{id}/tasks/{task}`, `PUT /projects/{id}/order`,
`POST|DELETE /projects/{id}/tasks/{task}/claim`, `POST /projects/{id}/heartbeat`.
