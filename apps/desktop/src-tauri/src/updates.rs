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

/// A published version of AVA Code, as GitHub lists it.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRelease {
    tag: String,
    name: String,
    /// Markdown.
    body: String,
    published_at: Option<String>,
    prerelease: bool,
    url: String,
}

#[derive(serde::Deserialize)]
struct ApiRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    prerelease: bool,
    html_url: String,
    draft: bool,
}

/// AVA Code's releases, newest first: the patch notes. The repository is public: gh's token is used when there is one.
#[tauri::command]
pub async fn app_releases() -> Result<Vec<AppRelease>> {
    let client = crate::github::client()?;
    let mut request = client
        .get("https://api.github.com/repos/TheoBIET/AVA-Code/releases?per_page=40")
        .header("Accept", "application/vnd.github+json");
    if let Ok(token) = tauri::async_runtime::spawn_blocking(crate::github::gh_token)
        .await
        .map_err(|e| e.to_string())?
    {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("GitHub answered {}.", response.status()));
    }
    let list: Vec<ApiRelease> = response.json().await.map_err(|e| e.to_string())?;
    Ok(list
        .into_iter()
        // The channel's feed is a release too, not a version.
        .filter(|r| !r.draft && r.tag_name.starts_with('v'))
        .map(|r| AppRelease {
            name: r.name.filter(|n| !n.is_empty()).unwrap_or_else(|| r.tag_name.clone()),
            tag: r.tag_name,
            body: r.body.unwrap_or_default(),
            published_at: r.published_at,
            prerelease: r.prerelease,
            url: r.html_url,
        })
        .collect())
}
