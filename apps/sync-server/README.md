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

| Variable              |                                                                                                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                | When set (Railway sets it), listens on `0.0.0.0:$PORT`.                                                                                                                                 |
| `AVA_SYNC_ADDR`       | Otherwise where to listen; `127.0.0.1:9140` by default, `0.0.0.0:9140` in the image.                                                                                                    |
| `AVA_SYNC_DB`         | The SQLite file; `/data/ava-sync.db` in the image: mount a volume at `/data`.                                                                                                           |
| `AVA_SYNC_DEV_TOKENS` | `token=login,…`: accepts these fixed tokens instead of asking GitHub, to try two people on one Mac. **Never set it on a server others reach**: anyone with a token would be that login. |

## Railway

`railway.json` builds the Dockerfile and checks `/health`. Create the service from this repository, add a volume mounted
at `/data`, and leave `PORT` to Railway. Then set its URL as `sharing.server` in AVA's `settings.json` (or as
`DEFAULT_SYNC_SERVER` in `apps/desktop/src-tauri/src/sync.rs`).

## Routes

`/health`, `/join/{id}` (the page a share link opens), and with a `Bearer` token: `POST /projects`,
`GET /projects?repo=owner/name`, `GET /projects/{id}` (snapshot), `GET /projects/{id}/events` (server-sent events),
`PUT /projects/{id}/settings`, `POST /projects/{id}/requests`, `DELETE /projects/{id}/requests/{login}`,
`PUT|DELETE /projects/{id}/members/{login}`, `PUT|DELETE /projects/{id}/tasks/{task}`, `PUT /projects/{id}/order`,
`POST|DELETE /projects/{id}/tasks/{task}/claim`, `POST /projects/{id}/heartbeat`.
