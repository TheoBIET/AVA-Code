//! `ava-sync`: runs the sync server.
//!
//! - `PORT`: when set (Railway sets it), listens on `0.0.0.0:$PORT`.
//! - `AVA_SYNC_ADDR`: else where to listen, `127.0.0.1:9140` by default.
//! - `AVA_SYNC_DB`: the SQLite file, `ava-sync.db` by default.
//! - `AVA_SYNC_DEV_TOKENS`: `token=login,…` to accept fixed tokens instead of asking GitHub, for trying two people on
//!   one Mac. Never set it on a server others reach.
//! - `AVA_SYNC_ADMINS`: GitHub logins, comma-separated. Set, the server is closed to every account but its admins and
//!   those on the allowlist they keep at `/admin`.
//! - `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`: the GitHub OAuth App admins sign in with; its callback is
//!   `$AVA_SYNC_PUBLIC_URL/admin/callback`.
//! - `AVA_SYNC_PUBLIC_URL`: the server's address as people reach it, `https://code.example.com`.

use std::collections::HashMap;
use std::time::Duration;

use ava_sync::db::Db;
use ava_sync::{Access, AppState, OAuth, Verifier, router};

#[tokio::main]
async fn main() {
    let addr = match std::env::var("PORT") {
        Ok(port) if !port.trim().is_empty() => format!("0.0.0.0:{}", port.trim()),
        _ => std::env::var("AVA_SYNC_ADDR").unwrap_or_else(|_| "127.0.0.1:9140".into()),
    };
    let path = std::env::var("AVA_SYNC_DB").unwrap_or_else(|_| "ava-sync.db".into());
    let db = Db::open(&path).unwrap_or_else(|e| panic!("could not open {path}: {e}"));
    let verifier = match std::env::var("AVA_SYNC_DEV_TOKENS") {
        Ok(list) if !list.trim().is_empty() => {
            eprintln!("ava-sync: fixed development tokens, GitHub is not asked");
            Verifier::Fixed(
                list.split(',')
                    .filter_map(|pair| pair.split_once('='))
                    .map(|(token, login)| (token.trim().to_owned(), login.trim().to_owned()))
                    .collect::<HashMap<_, _>>(),
            )
        }
        _ => Verifier::GitHub(
            reqwest::Client::builder()
                .user_agent("AVA-Code-sync")
                .timeout(Duration::from_secs(10))
                .build()
                .expect("an HTTP client"),
        ),
    };
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("could not listen on {addr}: {e}"));
    eprintln!("ava-sync: listening on {addr}, data in {path}");
    let state = AppState::with_access(db, verifier, access());
    let stopping = state.clone();
    axum::serve(listener, router(state))
        .with_graceful_shutdown(async move {
            stop_signal().await;
            eprintln!("ava-sync: stopping");
            stopping.shut_down();
        })
        .await
        .expect("the server");
}

/// Who runs the server, from the environment.
fn access() -> Access {
    let var = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
    };
    let admins: Vec<String> = var("AVA_SYNC_ADMINS")
        .map(|list| {
            list.split(',')
                .map(|a| a.trim().to_lowercase())
                .filter(|a| !a.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let oauth = match (
        var("GITHUB_CLIENT_ID"),
        var("GITHUB_CLIENT_SECRET"),
        var("AVA_SYNC_PUBLIC_URL"),
    ) {
        (Some(client_id), Some(client_secret), Some(public_url)) => Some(OAuth {
            client_id,
            client_secret,
            public_url: public_url.trim_end_matches('/').to_owned(),
        }),
        _ => None,
    };
    if admins.is_empty() {
        eprintln!("ava-sync: no AVA_SYNC_ADMINS, the server is open to every GitHub account");
    } else {
        eprintln!(
            "ava-sync: closed to all but {} admin(s) and the allowlist",
            admins.len()
        );
        if oauth.is_none() {
            eprintln!(
                "ava-sync: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET or AVA_SYNC_PUBLIC_URL missing: /admin cannot sign in"
            );
        }
    }
    Access {
        admins,
        oauth,
        dev_orgs: Default::default(),
    }
}

/// Ctrl-C, or SIGTERM: what Docker and Railway send to stop the container.
async fn stop_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut term) => {
                term.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {}
        () = term => {}
    }
}
