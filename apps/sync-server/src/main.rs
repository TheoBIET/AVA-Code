//! `ava-sync`: runs the sync server.
//!
//! - `PORT`: when set (Railway sets it), listens on `0.0.0.0:$PORT`.
//! - `AVA_SYNC_ADDR`: else where to listen, `127.0.0.1:9140` by default.
//! - `AVA_SYNC_DB`: the SQLite file, `ava-sync.db` by default.
//! - `AVA_SYNC_DEV_TOKENS`: `token=login,…` to accept fixed tokens instead of asking GitHub, for trying two people on
//!   one Mac. Never set it on a server others reach.
//! - `AVA_SYNC_GITHUB_CLIENT_ID`: another GitHub OAuth App for admins and members to sign in with (device flow
//!   enabled), instead of AVA Code's.
//! - `AVA_SYNC_ACCEPT_GH_TOKENS`: `1` takes people's own GitHub tokens again, which AVA 0.5 sent with every request;
//!   newer AVAs sign in to the server instead. Off by default: a server should never see a person's GitHub access.
//! - `AVA_SYNC_GITLAB_CLIENT_ID`: the application id of a GitLab OAuth application (not confidential, scopes `openid`
//!   and `read_user`, the device authorization grant on, GitLab 17.2+): people and admins may then sign in with GitLab
//!   too, as `username@host`, and the allowlist takes `group:<path>`.
//! - `AVA_SYNC_GITLAB_URL`: the GitLab it is on, `https://gitlab.com` by default, or a self-hosted instance.
//!
//! A new server prints a setup code: open the server in a browser, enter it and sign in with GitHub to own it.

use std::collections::HashMap;
use std::time::Duration;

use ava_sync::db::Db;
use ava_sync::{Access, AppState, GITHUB_CLIENT_ID, Verifier, router};

#[tokio::main]
async fn main() {
    let addr = match std::env::var("PORT") {
        Ok(port) if !port.trim().is_empty() => format!("0.0.0.0:{}", port.trim()),
        _ => std::env::var("AVA_SYNC_ADDR").unwrap_or_else(|_| "127.0.0.1:9140".into()),
    };
    let path = std::env::var("AVA_SYNC_DB").unwrap_or_else(|_| "ava-sync.db".into());
    let db = Db::open(&path).unwrap_or_else(|e| panic!("could not open {path}: {e}"));
    let dev = std::env::var("AVA_SYNC_DEV_TOKENS").is_ok_and(|list| !list.trim().is_empty());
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
    let state = AppState::with_access(db, verifier, access(dev));
    if let Some(code) = state.setup_code() {
        let address = std::env::var("RAILWAY_PUBLIC_DOMAIN")
            .map(|domain| format!("https://{domain}"))
            .unwrap_or_else(|_| "this server's address".into());
        eprintln!(
            "\n  ava-sync: this server has no owner yet.\n  Open {address} in a browser, enter this setup code, then sign \
             in with GitHub:\n\n      {code}\n"
        );
    }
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

/// Who may use the server: everyone with development tokens, else its owner's choice.
fn access(dev: bool) -> Access {
    let client_id = std::env::var("AVA_SYNC_GITHUB_CLIENT_ID")
        .ok()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| GITHUB_CLIENT_ID.to_owned());
    if dev {
        eprintln!("ava-sync: open to every account, with no owner (development tokens)");
    }
    let console = ava_sync::web::built();
    if !console {
        eprintln!("ava-sync: built without the web console, serving the plain admin pages");
    }
    let accept_github_tokens = std::env::var("AVA_SYNC_ACCEPT_GH_TOKENS")
        .is_ok_and(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"));
    if !dev && accept_github_tokens {
        eprintln!(
            "ava-sync: taking people's own GitHub tokens (AVA 0.5) because AVA_SYNC_ACCEPT_GH_TOKENS is on: turn it \
             off once every member's AVA signs in"
        );
    }
    let gitlab_client_id = std::env::var("AVA_SYNC_GITLAB_CLIENT_ID")
        .ok()
        .map(|id| id.trim().to_owned())
        .unwrap_or_default();
    let gitlab_web = std::env::var("AVA_SYNC_GITLAB_URL")
        .ok()
        .map(|url| url.trim().trim_end_matches('/').to_owned())
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        .unwrap_or_else(|| "https://gitlab.com".to_owned());
    if !gitlab_client_id.is_empty() {
        eprintln!("ava-sync: people may sign in with GitLab too, on {gitlab_web}");
    }
    Access {
        open: dev,
        client_id,
        console,
        accept_github_tokens,
        gitlab_web,
        gitlab_client_id,
        ..Access::default()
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
