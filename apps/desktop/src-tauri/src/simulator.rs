//! The Simulator tab: iOS simulators (`xcrun simctl`) and Android emulators (`emulator`, `adb`) listed, booted and
//! shut down, a URL opened in their browser, and their screen read as a screenshot (the pane polls it for a live view).
//! Every command runs on a worker thread. Without Xcode or the Android SDK, the overview says what to install.

use crate::wsl::Command;
use std::path::PathBuf;
use std::process::Stdio;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// The simulator's UDID, a running emulator's serial, or `avd:<name>` for an Android one not started.
    pub id: String,
    pub name: String,
    /// `ios` or `android`.
    pub platform: String,
    /// "iOS 18.6", "Android".
    pub runtime: String,
    /// `phone` or `tablet`.
    pub form: String,
    /// `booted`, `booting` or `shutdown`.
    pub state: String,
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorOverview {
    pub devices: Vec<Device>,
    /// What is missing, each with what to install; empty when both kinds work.
    pub missing: Vec<String>,
    /// At least one of the two tools works.
    pub available: bool,
    /// Xcode's developer folder (`xcode-select -p`), when its simulators can be listed.
    pub xcode: Option<String>,
    /// The Android SDK's folder, where `adb` was found.
    pub android_sdk: Option<String>,
}

const NO_XCODE: &str =
    "iOS simulators need Xcode: install it from the App Store, then run `xcode-select -s /Applications/Xcode.app`.";
const NO_ANDROID: &str =
    "Android emulators need the Android SDK: install Android Studio, then create a device in its Device Manager.";

fn run(program: &PathBuf, args: &[&str]) -> Result<Vec<u8>> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("{} did not run: {e}", program.display()))?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        Err(if error.is_empty() {
            "The command failed.".into()
        } else {
            error
        })
    }
}

fn simctl(args: &[&str]) -> Result<Vec<u8>> {
    let mut full = vec!["simctl"];
    full.extend_from_slice(args);
    run(&PathBuf::from("/usr/bin/xcrun"), &full)
}

/// A tool of the Android SDK: its usual folders first (the app does not start from a shell), then the PATH.
fn android_tool(sub: &str, name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut roots: Vec<PathBuf> = ["ANDROID_HOME", "ANDROID_SDK_ROOT"]
        .iter()
        .filter_map(|v| std::env::var_os(v).map(PathBuf::from))
        .collect();
    if let Some(home) = home {
        roots.push(home.join("Library/Android/sdk"));
    }
    roots
        .iter()
        .map(|r| r.join(sub).join(name))
        .find(|p| p.is_file())
        .or_else(|| crate::agents::find_program(name))
}

fn adb() -> Option<PathBuf> {
    android_tool("platform-tools", "adb")
}

fn emulator() -> Option<PathBuf> {
    android_tool("emulator", "emulator")
}

fn form_of(name: &str) -> &'static str {
    if name.contains("iPad") || name.to_lowercase().contains("tablet") {
        "tablet"
    } else {
        "phone"
    }
}

/// `com.apple.CoreSimulator.SimRuntime.iOS-18-6` as "iOS 18.6".
fn runtime_label(key: &str) -> String {
    let tail = key.rsplit('.').next().unwrap_or(key);
    match tail.split_once('-') {
        Some((os, version)) => format!("{os} {}", version.replace('-', ".")),
        None => tail.to_owned(),
    }
}

/// The iPhones and iPads of `simctl list devices --json`, the available ones only.
fn parse_ios(json: &str) -> Vec<Device> {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return vec![];
    };
    let mut out = vec![];
    let Some(runtimes) = root.get("devices").and_then(Value::as_object) else {
        return out;
    };
    for (runtime, list) in runtimes {
        if !runtime.contains("iOS") {
            continue;
        }
        for d in list.as_array().into_iter().flatten() {
            if d.get("isAvailable").and_then(Value::as_bool) != Some(true) {
                continue;
            }
            let name = d.get("name").and_then(Value::as_str).unwrap_or_default();
            let state = match d.get("state").and_then(Value::as_str) {
                Some("Booted") => "booted",
                Some("Booting") => "booting",
                _ => "shutdown",
            };
            out.push(Device {
                id: d.get("udid").and_then(Value::as_str).unwrap_or_default().into(),
                name: name.into(),
                platform: "ios".into(),
                runtime: runtime_label(runtime),
                form: form_of(name).into(),
                state: state.into(),
            });
        }
    }
    out
}

/// The serials of `adb devices` that are emulators and up.
fn parse_adb(text: &str) -> Vec<String> {
    text.lines()
        .skip(1)
        .filter_map(|l| {
            let (serial, state) = l.split_once('\t')?;
            (serial.starts_with("emulator-") && state.trim() == "device").then(|| serial.to_owned())
        })
        .collect()
}

fn android_devices(adb: &PathBuf, emulator: &PathBuf) -> Vec<Device> {
    let avds: Vec<String> = run(emulator, &["-list-avds"])
        .map(|o| {
            String::from_utf8_lossy(&o)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with("INFO"))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let running = run(adb, &["devices"])
        .map(|o| parse_adb(&String::from_utf8_lossy(&o)))
        .unwrap_or_default();
    // Which AVD each running emulator is, so a started one replaces its entry in the list.
    let mut started: Vec<(String, String)> = vec![];
    for serial in running {
        let name = run(adb, &["-s", &serial, "emu", "avd", "name"])
            .ok()
            .and_then(|o| String::from_utf8_lossy(&o).lines().next().map(|l| l.trim().to_owned()))
            .unwrap_or_else(|| serial.clone());
        started.push((serial, name));
    }
    let mut out: Vec<Device> = started
        .iter()
        .map(|(serial, name)| Device {
            id: serial.clone(),
            name: name.replace('_', " "),
            platform: "android".into(),
            runtime: "Android".into(),
            form: form_of(name).into(),
            state: "booted".into(),
        })
        .collect();
    for avd in avds {
        if started.iter().any(|(_, n)| *n == avd) {
            continue;
        }
        out.push(Device {
            id: format!("avd:{avd}"),
            name: avd.replace('_', " "),
            platform: "android".into(),
            runtime: "Android".into(),
            form: form_of(&avd).into(),
            state: "shutdown".into(),
        });
    }
    out
}

/// The SDK folder that holds `platform-tools/adb`, or adb's own path when it came from the PATH.
fn sdk_folder(adb: &std::path::Path) -> String {
    let parent = adb.parent();
    match parent {
        Some(dir) if dir.ends_with("platform-tools") => dir.parent().unwrap_or(dir).display().to_string(),
        _ => adb.display().to_string(),
    }
}

fn overview() -> SimulatorOverview {
    let mut out = SimulatorOverview::default();
    let mut working = false;
    match simctl(&["list", "devices", "--json"]) {
        Ok(json) => {
            working = true;
            out.devices.extend(parse_ios(&String::from_utf8_lossy(&json)));
            out.xcode = run(&PathBuf::from("/usr/bin/xcode-select"), &["-p"])
                .ok()
                .map(|o| String::from_utf8_lossy(&o).trim().to_owned())
                .filter(|p| !p.is_empty());
        }
        Err(_) => out.missing.push(NO_XCODE.into()),
    }
    match (adb(), emulator()) {
        (Some(adb), Some(emulator)) => {
            working = true;
            out.android_sdk = Some(sdk_folder(&adb));
            out.devices.extend(android_devices(&adb, &emulator));
        }
        _ => out.missing.push(NO_ANDROID.into()),
    }
    out.available = working;
    out
}

#[tauri::command]
pub async fn simulator_overview() -> SimulatorOverview {
    tauri::async_runtime::spawn_blocking(overview).await.unwrap_or_default()
}

/// A device id is a UDID, a serial or `avd:<name>`: nothing that could pass for an option.
fn check_id(id: &str) -> Result<()> {
    if id.is_empty() || id.starts_with('-') {
        return Err("No device chosen.".into());
    }
    Ok(())
}

fn need_adb() -> Result<PathBuf> {
    adb().ok_or_else(|| NO_ANDROID.to_owned())
}

/// `boot` or `shutdown`. Starting an Android emulator spawns it detached and returns at once: it takes a while to come up.
#[tauri::command]
pub async fn simulator_action(id: String, platform: String, action: String) -> Result<()> {
    check_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || match (platform.as_str(), action.as_str()) {
        ("ios", "boot") => match simctl(&["boot", &id]) {
            Ok(_) => Ok(()),
            // Already up is what was asked for.
            Err(e) if e.contains("current state: Booted") => Ok(()),
            Err(e) => Err(e),
        },
        ("ios", "shutdown") => match simctl(&["shutdown", &id]) {
            Ok(_) => Ok(()),
            Err(e) if e.contains("current state: Shutdown") => Ok(()),
            Err(e) => Err(e),
        },
        ("android", "boot") => {
            let avd = id.strip_prefix("avd:").ok_or("This emulator is already running.")?;
            let emulator = emulator().ok_or_else(|| NO_ANDROID.to_owned())?;
            Command::new(emulator)
                .args(["-avd", avd])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
        ("android", "shutdown") => run(&need_adb()?, &["-s", &id, "emu", "kill"]).map(|_| ()),
        _ => Err("Unknown action.".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens `url` in the device's browser.
#[tauri::command]
pub async fn simulator_open_url(id: String, platform: String, url: String) -> Result<()> {
    check_id(&id)?;
    let url = url.trim().to_owned();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("The address must start with http:// or https://.".into());
    }
    tauri::async_runtime::spawn_blocking(move || match platform.as_str() {
        "ios" => simctl(&["openurl", &id, &url]).map(|_| ()),
        "android" => run(
            &need_adb()?,
            &[
                "-s",
                &id,
                "shell",
                "am",
                "start",
                "-a",
                "android.intent.action.VIEW",
                "-d",
                &url,
            ],
        )
        .map(|_| ()),
        _ => Err("Unknown platform.".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The device's screen as a data URL.
#[tauri::command]
pub async fn simulator_screenshot(id: String, platform: String) -> Result<String> {
    check_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, mime) = match platform.as_str() {
            // JPEG is a third of the PNG's size, which matters at a few frames a second.
            "ios" => (simctl(&["io", &id, "screenshot", "--type=jpeg", "-"])?, "image/jpeg"),
            "android" => (
                run(&need_adb()?, &["-s", &id, "exec-out", "screencap", "-p"])?,
                "image/png",
            ),
            _ => return Err("Unknown platform.".into()),
        };
        if bytes.is_empty() {
            return Err("The device sent no picture.".into());
        }
        Ok(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Brings Simulator.app (or, without Xcode's, nothing) to the front, with the booted devices in its windows.
#[tauri::command]
pub async fn simulator_open_app() -> Result<()> {
    tauri::async_runtime::spawn_blocking(|| run(&PathBuf::from("/usr/bin/open"), &["-a", "Simulator"]).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_simctl_devices() {
        let json = r#"{"devices":{
            "com.apple.CoreSimulator.SimRuntime.iOS-18-6":[
              {"udid":"A","name":"iPhone 16 Pro","state":"Booted","isAvailable":true},
              {"udid":"B","name":"iPad Air","state":"Shutdown","isAvailable":true},
              {"udid":"C","name":"iPhone 5","state":"Shutdown","isAvailable":false}],
            "com.apple.CoreSimulator.SimRuntime.watchOS-11-0":[
              {"udid":"D","name":"Apple Watch","state":"Shutdown","isAvailable":true}]}}"#;
        let devices = parse_ios(json);
        assert_eq!(devices.len(), 2);
        assert_eq!(devices[0].runtime, "iOS 18.6");
        assert_eq!(devices[0].state, "booted");
        assert_eq!(devices[1].form, "tablet");
    }

    #[test]
    fn finds_the_sdk_folder() {
        let adb = PathBuf::from("/Users/me/Library/Android/sdk/platform-tools/adb");
        assert_eq!(sdk_folder(&adb), "/Users/me/Library/Android/sdk");
        assert_eq!(
            sdk_folder(&PathBuf::from("/opt/homebrew/bin/adb")),
            "/opt/homebrew/bin/adb"
        );
    }

    #[test]
    fn reads_adb_devices() {
        let text = "List of devices attached\nemulator-5554\tdevice\nemulator-5556\toffline\nR58M\tdevice\n";
        assert_eq!(parse_adb(text), vec!["emulator-5554".to_owned()]);
    }
}
