# AVA's sync server. Built from the repository's root:
#   docker build -f apps/sync-server/Dockerfile -t ava-sync .

# The admin console (apps/console), a web app the server carries in its binary.
FROM node:26-slim AS console
WORKDIR /src
RUN npm install -g pnpm@12.16.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The workspace's other manifests, so the lockfile matches; only the console and its packages are installed.
COPY apps/desktop/package.json apps/desktop/package.json
COPY apps/showcase/package.json apps/showcase/package.json
COPY packages packages
COPY apps/console apps/console
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@ava/console..." \
 && pnpm --filter @ava/console exec vite build

FROM rust:1.90-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY apps/sync-server apps/sync-server
COPY --from=console /src/apps/console/dist apps/console/dist
# Only the server is a member here: the desktop app is not built in this image.
RUN sed -i 's|"apps/desktop/src-tauri", ||' Cargo.toml \
 && cargo build --release -p ava-sync

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/ava-sync /usr/local/bin/ava-sync
# Keep the database on a volume mounted at /data.
ENV AVA_SYNC_DB=/data/ava-sync.db
ENV AVA_SYNC_ADDR=0.0.0.0:9140
RUN useradd --system --uid 10001 --home-dir /data --shell /usr/sbin/nologin ava \
 && mkdir -p /data && chown ava:ava /data
EXPOSE 9140
# The server runs as `ava`, not root. A volume some hosts (Railway) mount as root is handed to it first; `exec` keeps
# the server as PID 1, so it gets SIGTERM.
CMD ["sh", "-c", "chown -R ava:ava /data 2>/dev/null; exec setpriv --reuid=ava --regid=ava --init-groups ava-sync"]
