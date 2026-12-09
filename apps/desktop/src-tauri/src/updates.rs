//! AVA Code's own updates, from one of four channels, `updates.channel` in settings.json:
//! - stable: the latest GitHub release, cut from `main`;
//! - rc: release candidates (`vX.Y.Z-rc.N`) and stable versions, on the `rc-channel` release;
//! - experimental: everything newer, the `vX.Y.Z-exp.N` pre-releases cut from `experimental` included, on the
//!   `experimental-channel` release;
//! - develop: one branch's build (`updates.branch`), made on demand by the Branch build workflow into the `branch-<slug>`
//!   pre-release; any other build of it installs, older or not, since a branch can go back.
//!
//! The release workflows keep each channel's `latest.json`. All are signed with the same key.

use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

type Result<T> = std::result::Result<T, String>;

const STABLE: &str = "https://github.com/TheoBIET/AVA-Code/releases/latest/download/latest.json";
const EXPERIMENTAL: &str = "https://github.com/TheoBIET/AVA-Code/releases/download/experimental-channel/latest.json";
const RC: &str = "https://github.com/TheoBIET/AVA-Code/releases/download/rc-channel/latest.json";
const RELEASES: &str = "https://github.com/TheoBIET/AVA-Code/releases/download";

/// A branch's name as a tag: `feat/Dark mode` gives `feat-dark-mode` (the Branch build workflow does the same).
fn slug(branch: &str) -> String {
    let mut out = String::new();
    for c in branch.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_owned()
}

/// The update found by the last check, kept for its install.
#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct Available {
    version: String,
    body: Option<String>,
}

fn endpoint(channel: &str, branch: Option<&str>) -> Result<String> {
    Ok(match channel {
        "experimental" => EXPERIMENTAL.to_owned(),
        "rc" => RC.to_owned(),
        "develop" => {
            let tag = slug(branch.unwrap_or_default());
            if tag.is_empty() {
                return Err("Choose the branch to follow in Settings → Updates.".into());
            }
            format!("{RELEASES}/branch-{tag}/latest.json")
        }
        _ => STABLE.to_owned(),
    })
}

/// A newer version on the channel, if any.
#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    pending: State<'_, Pending>,
    channel: String,
    branch: Option<String>,
) -> Result<Option<Available>> {
    let url = endpoint(&channel, branch.as_deref())?
        .parse()
        .map_err(|e| format!("{e}"))?;
    let mut builder = app.updater_builder().endpoints(vec![url]).map_err(|e| e.to_string())?;
    if channel == "develop" {
        // Another build of the branch, even an older version.
        builder = builder.version_comparator(|current, remote| remote.version != current);
    }
    let updater = builder.build().map_err(|e| e.to_string())?;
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
        assert_eq!(endpoint("experimental", None).unwrap(), EXPERIMENTAL);
        assert_eq!(endpoint("rc", None).unwrap(), RC);
        assert_eq!(endpoint("stable", None).unwrap(), STABLE);
        assert_eq!(endpoint("", None).unwrap(), STABLE);
        assert_eq!(
            endpoint("develop", Some("feat/Dark mode")).unwrap(),
            format!("{RELEASES}/branch-feat-dark-mode/latest.json")
        );
        assert!(endpoint("develop", None).is_err());
        assert_eq!(slug("  --Fix_the__thing!/v2 "), "fix-the-thing-v2");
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

/// A branch built for the develop channel.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchBuild {
    branch: String,
    version: Option<String>,
    published_at: Option<String>,
    url: String,
}

/// The branches built for the develop channel, newest first: releases `branch-<slug>` named `Branch <name>`, their
/// version in the body's first line.
#[tauri::command]
pub async fn app_branch_builds() -> Result<Vec<BranchBuild>> {
    Ok(releases()
        .await?
        .into_iter()
        .filter(|r| !r.draft && r.tag_name.starts_with("branch-"))
        .map(|r| BranchBuild {
            branch: r
                .name
                .as_deref()
                .and_then(|n| n.strip_prefix("Branch "))
                .map_or_else(|| r.tag_name.trim_start_matches("branch-").to_owned(), str::to_owned),
            version: r
                .body
                .as_deref()
                .and_then(|b| b.lines().next())
                .and_then(|l| l.strip_prefix("Version "))
                .map(|v| v.trim().to_owned()),
            published_at: r.published_at,
            url: r.html_url,
        })
        .collect())
}

async fn releases() -> Result<Vec<ApiRelease>> {
    let client = crate::github::client()?;
    let mut request = client
        .get("https://api.github.com/repos/TheoBIET/AVA-Code/releases?per_page=60")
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
    response.json().await.map_err(|e| e.to_string())
}

/// AVA Code's releases, newest first: the patch notes. The repository is public: gh's token is used when there is one.
#[tauri::command]
pub async fn app_releases() -> Result<Vec<AppRelease>> {
    Ok(releases()
        .await?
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
