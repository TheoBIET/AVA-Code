//! Usage-limit windows (Claude's 5-hour and weekly limits, Codex's) for the quota counter.
//!
//! Claude Code hands its status line command a JSON payload holding `rate_limits` (Claude Code 2.1.80 and later).
//! With the user's go-ahead, Ava puts a small script in that slot: it saves the payload for Ava and then runs the
//! status line it replaced, unchanged, so the user's status line keeps working. Turning it off restores the
//! previous setting. Codex writes its limits into its own session logs (`usage.rs` reads them).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::State;

use crate::agents::{home, read_json};
use crate::logging::LogErr;
use crate::projects::now;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    pub windows: Vec<QuotaWindow>,
    /// When the agent last reported it, in milliseconds since the Unix epoch.
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub label: String,
    /// 0 to 100.
    pub used_percent: f64,
    /// Milliseconds since the Unix epoch.
    pub resets_at: Option<u64>,
}

impl QuotaWindow {
    /// A window whose reset time has passed starts again from zero.
    pub fn new(label: String, used_percent: f64, resets_at: Option<u64>) -> Self {
        let reset = resets_at.is_some_and(|at| at <= now());
        Self {
            label,
            used_percent: if reset { 0.0 } else { used_percent.clamp(0.0, 100.0) },
            resets_at: resets_at.filter(|_| !reset),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TapStatus {
    pub enabled: bool,
    /// Whether it runs a status line the user already had.
    pub wraps_previous: bool,
}

#[tauri::command]
pub fn claude_quota_enable(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
) -> Result<()> {
    enable(&store.dir(), &settings_file()).map_err(|e| format!("could not set up quota tracking: {e}"))?;
    store.write(|d| {
        d.settings.claude_quota_off = false;
        Ok(())
    })?;
    crate::user_settings::publish(&settings, &store)
}

#[tauri::command]
pub fn claude_quota_disable(
    store: State<'_, Store>,
    settings: State<'_, crate::user_settings::SettingsPath>,
) -> Result<()> {
    disable(&store.dir(), &settings_file()).map_err(|e| format!("could not turn quota tracking off: {e}"))?;
    store.write(|d| {
        d.settings.claude_quota_off = true;
        Ok(())
    })?;
    crate::user_settings::publish(&settings, &store)
}

/// Turns tracking on at launch when Claude Code is installed, unless the user turned it off: Claude Code only
/// hands its limits to the status line, so without the tap there is no quota to show.
pub fn enable_by_default(store: &Store) {
    if store.read(|d| d.settings.claude_quota_off)
        || crate::agents::find_command(crate::agents::AgentKind::Claude).is_none()
    {
        return;
    }
    let data_dir = store.dir();
    if !tap_status(&data_dir).enabled {
        enable(&data_dir, &settings_file()).log_err("could not turn on the usage-limit counter");
    }
}

/// The account's last reported limits, if tracking is on and Claude Code ran since.
pub fn claude(data_dir: &Path, is_default: bool, config_dir: &Path) -> Option<Quota> {
    let name = if is_default {
        "default".to_owned()
    } else {
        file_name(&config_dir.to_string_lossy())
    };
    let file = dir(data_dir).join("limits").join(format!("{name}.json"));
    let updated_at = fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as u64;
    let payload = read_json(&file)?;
    let windows = payload["rate_limits"]
        .as_object()?
        .iter()
        .filter_map(|(key, window)| {
            let used = window["used_percentage"]
                .as_f64()
                .or_else(|| window["utilization"].as_f64())?;
            Some(QuotaWindow::new(label(key), used, timestamp(&window["resets_at"])))
        })
        .collect::<Vec<_>>();
    (!windows.is_empty()).then_some(Quota { windows, updated_at })
}

pub fn tap_status(data_dir: &Path) -> TapStatus {
    let dir = dir(data_dir);
    TapStatus {
        enabled: read_json(&settings_file()).is_some_and(|s| is_ours(&s, &dir)),
        wraps_previous: dir.join("previous-statusline.sh").exists(),
    }
}

fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("claude-quota")
}

/// The settings every account shares: added accounts link to it.
fn settings_file() -> PathBuf {
    home().join(".claude").join("settings.json")
}

fn script(dir: &Path) -> PathBuf {
    dir.join("statusline.sh")
}

fn command(dir: &Path) -> String {
    format!("/bin/sh '{}'", script(dir).display())
}

fn is_ours(settings: &Value, dir: &Path) -> bool {
    settings["statusLine"]["command"].as_str() == Some(&command(dir))
}

fn enable(data_dir: &Path, settings_file: &Path) -> std::io::Result<()> {
    let dir = dir(data_dir);
    fs::create_dir_all(dir.join("limits"))?;
    let mut settings = read_json(settings_file).unwrap_or_else(|| json!({}));
    if is_ours(&settings, &dir) {
        return Ok(());
    }
    let previous = settings.get("statusLine").cloned();
    let previous_command = previous.as_ref().and_then(|p| p["command"].as_str());
    if let Some(command) = previous_command {
        fs::write(dir.join("previous-statusline.sh"), command)?;
    }
    if let Some(previous) = &previous {
        fs::write(
            dir.join("previous-statusline.json"),
            serde_json::to_vec_pretty(previous)?,
        )?;
        if settings_file.exists() {
            fs::copy(settings_file, settings_file.with_extension("json.ava-backup"))?;
        }
    }
    fs::write(script(&dir), script_text(&dir))?;

    let mut line = Map::new();
    line.insert("type".into(), json!("command"));
    line.insert("command".into(), json!(command(&dir)));
    if let Some(padding) = previous.as_ref().and_then(|p| p.get("padding")) {
        line.insert("padding".into(), padding.clone());
    }
    settings
        .as_object_mut()
        .ok_or_else(|| std::io::Error::other("settings.json is not an object"))?
        .insert("statusLine".into(), Value::Object(line));
    write_settings(settings_file, &settings)
}

fn disable(data_dir: &Path, settings_file: &Path) -> std::io::Result<()> {
    let dir = dir(data_dir);
    let Some(mut settings) = read_json(settings_file) else {
        return Ok(());
    };
    if is_ours(&settings, &dir) {
        let object = settings
            .as_object_mut()
            .ok_or_else(|| std::io::Error::other("settings.json is not an object"))?;
        match read_json(&dir.join("previous-statusline.json")) {
            Some(previous) => object.insert("statusLine".into(), previous),
            None => object.remove("statusLine"),
        };
        write_settings(settings_file, &settings)?;
    }
    let _ = fs::remove_file(dir.join("previous-statusline.json"));
    let _ = fs::remove_file(dir.join("previous-statusline.sh"));
    Ok(())
}

fn write_settings(file: &Path, settings: &Value) -> std::io::Result<()> {
    let tmp = file.with_extension("json.ava-tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(tmp, file)
}

fn script_text(dir: &Path) -> String {
    let limits = dir.join("limits");
    let previous = dir.join("previous-statusline.sh");
    format!(
        r#"#!/bin/sh
# AVA Code: saves Claude Code's usage limits for its quota counter, then runs the status line it replaced, if any.
input=$(cat)
case "$input" in
  *'"rate_limits"'*)
    name=$(printf '%s' "${{CLAUDE_CONFIG_DIR:-default}}" | tr -c 'A-Za-z0-9._-' '_')
    printf '%s' "$input" > '{limits}'/"$name.tmp" && mv -f '{limits}'/"$name.tmp" '{limits}'/"$name.json"
    ;;
esac
if [ -f '{previous}' ]; then
  printf '%s' "$input" | /bin/sh '{previous}'
fi
exit 0
"#,
        limits = limits.display(),
        previous = previous.display(),
    )
}

/// The script's `tr -c 'A-Za-z0-9._-' '_'`.
fn file_name(config_dir: &str) -> String {
    config_dir
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-' => b as char,
            _ => '_',
        })
        .collect()
}

fn label(key: &str) -> String {
    match key {
        "five_hour" => "5-hour".to_owned(),
        "seven_day" => "Weekly".to_owned(),
        "seven_day_opus" => "Weekly, Opus".to_owned(),
        "seven_day_sonnet" => "Weekly, Sonnet".to_owned(),
        other => {
            let words = other.replace('_', " ");
            let mut chars = words.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().chain(chars).collect())
                .unwrap_or_default()
        }
    }
}

/// Epoch seconds, epoch milliseconds or an ISO 8601 string, as milliseconds.
pub fn timestamp(value: &Value) -> Option<u64> {
    match value {
        Value::Number(n) => {
            let n = n.as_f64()?;
            Some(if n > 1e10 { n as u64 } else { (n * 1000.0) as u64 })
        }
        Value::String(s) => chrono::DateTime::parse_from_rfc3339(s)
            .ok()
            .map(|d| d.timestamp_millis() as u64),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_then_restores_an_existing_status_line() {
        let root = std::env::temp_dir().join(format!("ava-quota-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let settings = root.join("settings.json");
        fs::write(
            &settings,
            r#"{"theme":"dark","statusLine":{"type":"command","command":"echo hi","padding":1}}"#,
        )
        .unwrap();

        enable(&root, &settings).unwrap();
        let on = read_json(&settings).unwrap();
        assert!(is_ours(&on, &dir(&root)));
        assert_eq!(on["statusLine"]["padding"], 1);
        assert_eq!(on["theme"], "dark");
        assert!(dir(&root).join("previous-statusline.sh").exists());

        // The script saves the payload and still prints the previous status line.
        let output = std::process::Command::new("/bin/sh")
            .arg(script(&dir(&root)))
            .env_remove("CLAUDE_CONFIG_DIR")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child
                    .stdin
                    .take()
                    .unwrap()
                    .write_all(br#"{"rate_limits":{"five_hour":{"used_percentage":42,"resets_at":4102444800}}}"#)?;
                child.wait_with_output()
            })
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "hi");
        let quota = claude(&root, true, Path::new("unused")).unwrap();
        assert_eq!(quota.windows[0].label, "5-hour");
        assert_eq!(quota.windows[0].used_percent, 42.0);

        disable(&root, &settings).unwrap();
        let off = read_json(&settings).unwrap();
        assert_eq!(off["statusLine"]["command"], "echo hi");
        fs::remove_dir_all(root).unwrap();
    }
}
