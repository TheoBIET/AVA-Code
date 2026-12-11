//! macOS privacy permissions AVA's features need: status without prompting, and deep links into System Settings.
//! Elsewhere every status is unknown and the UI hides the page.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports))]

use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::PathBuf;
use std::process::Command;

use serde::{Deserialize, Serialize};

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionId {
    Accessibility,
    ScreenRecording,
    Microphone,
    FullDiskAccess,
    Automation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionStatus {
    Granted,
    NotGranted,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MacosPermission {
    id: PermissionId,
    status: PermissionStatus,
}

const IDS: [PermissionId; 5] = [
    PermissionId::Accessibility,
    PermissionId::ScreenRecording,
    PermissionId::Microphone,
    PermissionId::FullDiskAccess,
    PermissionId::Automation,
];

/// Current status of each permission AVA cares about. Never triggers a macOS prompt.
#[tauri::command]
pub fn macos_permissions() -> Vec<MacosPermission> {
    IDS.iter()
        .map(|&id| MacosPermission { id, status: status(id) })
        .collect()
}

/// Opens the System Settings privacy pane for this permission (`open` + x-apple.systempreferences).
#[tauri::command]
pub fn open_macos_permission(id: PermissionId) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let url = privacy_url(id);
        let status = Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("open exited with {status}"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = id;
        Err("macOS only".into())
    }
}

#[cfg(not(target_os = "macos"))]
fn status(_: PermissionId) -> PermissionStatus {
    PermissionStatus::Unknown
}

#[cfg(target_os = "macos")]
fn status(id: PermissionId) -> PermissionStatus {
    match id {
        PermissionId::Accessibility => accessibility(),
        PermissionId::ScreenRecording => screen_recording(),
        // AVCaptureDevice lives in AVFoundation; we have no such dependency, and asking would prompt.
        PermissionId::Microphone => PermissionStatus::Unknown,
        PermissionId::FullDiskAccess => full_disk_access(),
        // Apple Events status cannot be read without prompting.
        PermissionId::Automation => PermissionStatus::Unknown,
    }
}

fn privacy_url(id: PermissionId) -> &'static str {
    match id {
        PermissionId::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        PermissionId::ScreenRecording => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        PermissionId::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        PermissionId::FullDiskAccess => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        PermissionId::Automation => "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
    }
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    // Never prompts; AXIsProcessTrustedWithOptions can.
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    // Preflight only: CGRequestScreenCaptureAccess would prompt.
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
fn accessibility() -> PermissionStatus {
    if unsafe { AXIsProcessTrusted() } {
        PermissionStatus::Granted
    } else {
        PermissionStatus::NotGranted
    }
}

#[cfg(target_os = "macos")]
fn screen_recording() -> PermissionStatus {
    if unsafe { CGPreflightScreenCaptureAccess() } {
        PermissionStatus::Granted
    } else {
        PermissionStatus::NotGranted
    }
}

/// Reads a TCC-protected path: exists but unreadable means Full Disk Access is off.
#[cfg(target_os = "macos")]
fn full_disk_access() -> PermissionStatus {
    let home = match std::env::var_os("HOME") {
        Some(h) => PathBuf::from(h),
        None => return PermissionStatus::Unknown,
    };
    let probes = [
        home.join("Library/Application Support/com.apple.TCC/TCC.db"),
        home.join("Library/Safari/Bookmarks.plist"),
    ];
    for path in &probes {
        match probe_read(path) {
            Some(status) => return status,
            None => continue,
        }
    }
    PermissionStatus::Unknown
}

/// `Some` when the path settled the answer; `None` when missing or inconclusive.
#[cfg(target_os = "macos")]
fn probe_read(path: &std::path::Path) -> Option<PermissionStatus> {
    match File::open(path) {
        Ok(mut file) => {
            let mut buf = [0u8; 1];
            match file.read(&mut buf) {
                Ok(_) => Some(PermissionStatus::Granted),
                Err(e) if e.kind() == ErrorKind::PermissionDenied => Some(PermissionStatus::NotGranted),
                Err(_) => None,
            }
        }
        Err(e) if e.kind() == ErrorKind::PermissionDenied => Some(PermissionStatus::NotGranted),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_every_permission() {
        let list = macos_permissions();
        assert_eq!(list.len(), IDS.len());
        for (item, &id) in list.iter().zip(IDS.iter()) {
            assert_eq!(item.id, id);
        }
    }

    #[test]
    fn privacy_urls_are_system_preferences() {
        for id in IDS {
            assert!(privacy_url(id).starts_with("x-apple.systempreferences:"));
        }
    }
}
