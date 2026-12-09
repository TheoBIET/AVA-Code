//! AVA Code's own updates, from one of two channels: stable (the latest GitHub release, cut from `main`) or
//! experimental (pre-releases cut from the `experimental` branch; the release workflow keeps their `latest.json` on the
//! `experimental-channel` release, and puts a newer stable one there too). The channel is `updates.channel` in
//! settings.json. Both are signed with the same key.

use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

type Result<T> = std::result::Result<T, String>;

const STABLE: &str = "https://github.com/TheoBIET/AVA-Code/releases/latest/download/latest.json";
const EXPERIMENTAL: &str = "https://github.com/TheoBIET/AVA-Code/releases/download/experimental-channel/latest.json";

/// The update found by the last check, kept for its install.
#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct Available {
    version: String,
    body: Option<String>,
}

fn endpoint(channel: &str) -> &'static str {
    if channel == "experimental" {
        EXPERIMENTAL
    } else {
        STABLE
    }
}

/// A newer version on the channel, if any.
#[tauri::command]
pub async fn update_check(app: AppHandle, pending: State<'_, Pending>, channel: String) -> Result<Option<Available>> {
    let url = endpoint(&channel).parse().map_err(|e| format!("{e}"))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    let found = update.as_ref().map(|u| Available {
        version: u.version.clone(),
        body: u.body.clone(),
    });
    *pending.0.lock().map_err(|e| e.to_string())? = update;
    Ok(found)
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum Download {
    #[serde(rename_all = "camelCase")]
    Started {
        content_length: Option<u64>,
    },
    #[serde(rename_all = "camelCase")]
    Progress {
        chunk_length: usize,
    },
    Finished,
}

/// Downloads the update found, checks its signature and installs it; the UI then restarts the app.
#[tauri::command]
pub async fn update_install(pending: State<'_, Pending>, on_event: Channel<Download>) -> Result<()> {
    let update = pending
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .take()
        .ok_or("No update to install.")?;
    let mut started = false;
    update
        .download_and_install(
            |chunk, total| {
                if !started {
                    started = true;
                    let _ = on_event.send(Download::Started { content_length: total });
                }
                let _ = on_event.send(Download::Progress { chunk_length: chunk });
            },
            || {
                let _ = on_event.send(Download::Finished);
            },
        )
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_channel_endpoint() {
        assert_eq!(endpoint("experimental"), EXPERIMENTAL);
        assert_eq!(endpoint("stable"), STABLE);
        assert_eq!(endpoint(""), STABLE);
    }
}
