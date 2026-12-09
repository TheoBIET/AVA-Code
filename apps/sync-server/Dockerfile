# AVA's sync server. Built from the repository's root:
#   docker build -f apps/sync-server/Dockerfile -t ava-sync .
FROM rust:1.90-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock rustfmt.toml ./
COPY apps/sync-server apps/sync-server
# Only the server is a member here: the desktop app is not built in this image.
RUN sed -i 's|"apps/desktop/src-tauri", ||' Cargo.toml \
 && cargo build --release -p ava-sync

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/ava-sync /usr/local/bin/ava-sync
# Keep the database on a volume mounted at /data.
ENV AVA_SYNC_DB=/data/ava-sync.db
ENV AVA_SYNC_ADDR=0.0.0.0:9140
RUN mkdir -p /data
EXPOSE 9140
CMD ["ava-sync"]
