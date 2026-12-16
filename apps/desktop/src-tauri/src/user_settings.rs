//! The user's settings file, `settings.json` next to `ava.json`, as Zed and VS Code have: every preference the
//! settings window shows, in a file you can edit by hand. The UI reads it again when it changes; a file that does not
//! parse is reported and left alone, never overwritten.

use crate::wsl::Command;
use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::State;

type Result<T> = std::result::Result<T, String>;

pub struct SettingsPath(pub PathBuf);

/// The settings a new file starts with, so the file shows what can be set.
fn defaults() -> Value {
    let mut defaults = json!({
        "theme": "system",
        "theme.light": "light",
        "theme.dark": "dark",
        "font.ui": "Schibsted Grotesk",
        "font.code": "Fira Code",
        "font.size": 13,
        "editor.fontSize": 12.5,
        "editor.ligatures": true,
        "files.autoSave": "off",
        "editor.formatOnSave": false,
        "editor.wordWrap": "off",
        "editor.tabSize": 2,
        "editor.insertSpaces": true,
        "editor.detectIndentation": true,
        "editor.autoClosingBrackets": "always",
        "editor.rulers": [],
        "editor.renderWhitespace": "none",
        "editor.guides.indentation": true,
        "diffEditor.renderSideBySide": true,
        "editor.minimap.enabled": false,
        "editor.stickyScroll.enabled": true,
        "files.trimTrailingWhitespace": false,
        "files.insertFinalNewline": false,
        "explorer.autoReveal": true,
        "explorer.sortOrder": "default",
        "markdown.view": "split",
        "js/ts.updateImportsOnFileMove.enabled": "prompt",
        "files.exclude": {},
        "terminal.lineHeight": 1.25,
        "terminal.copyOnSelection": false,
        "terminal.enableMultiLinePasteWarning": "auto",
        "terminal.cursorStyle": "block",
        "terminal.cursorBlink": true,
        "terminal.scrollback": 5000,
        "terminal.macOptionIsMeta": true,
        "terminal.bellStyle": "none",
        "browser.homePage": "https://duckduckgo.com",
        "browser.searchEngine": "duckduckgo",
        "browser.openTerminalLinks": "builtin",
        "watchdog.enabled": true,
        "runs.useApiKey": false,
        "limits.resumeAutomatically": false,
        "inbox.notifications": true,
        "inbox.dockBadge": true,
        "zoom": 1
    });
    // Apart: one key more and json! reaches its recursion limit.
    defaults["emmet.enabled"] = json!(true);
    defaults[crate::limits::FALLBACK_AGENTS_SETTING] = json!([]);
    defaults
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsFile {
    path: String,
    /// The settings, when the file parses; the defaults when there is no file yet.
    values: Map<String, Value>,
    /// Why the file did not parse.
    error: Option<String>,
    /// When the file last changed, in milliseconds; 0 without a file.
    modified: u64,
}

fn modified(path: &PathBuf) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0))
}

/// The file's object; `Ok(None)` when there is no file.
fn read(path: &PathBuf) -> std::result::Result<Option<Map<String, Value>>, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if text.trim().is_empty() {
        return Ok(Some(Map::new()));
    }
    match serde_json::from_str::<Value>(&strip_comments(&text)) {
        Ok(Value::Object(map)) => Ok(Some(map)),
        Ok(_) => Err("settings.json must hold an object: { … }".into()),
        Err(e) => Err(format!("settings.json, line {}: {e}", e.line())),
    }
}

/// Lets the file hold `//` and `/* */` comments, as VS Code's does; strings are left as they are.
fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(c) = chars.next() {
        if in_string {
            out.push(c);
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else if c == '"' {
                in_string = false;
            }
            continue;
        }
        match (c, chars.peek()) {
            ('"', _) => {
                in_string = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                for next in chars.by_ref() {
                    if next == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut last = ' ';
                for next in chars.by_ref() {
                    if last == '*' && next == '/' {
                        break;
                    }
                    if next == '\n' {
                        out.push('\n');
                    }
                    last = next;
                }
            }
            _ => out.push(c),
        }
    }
    out
}

fn write(path: &PathBuf, values: &Map<String, Value>) -> Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(values).map_err(|e| e.to_string())?;
    fs::write(path, text + "\n").map_err(|e| e.to_string())
}

fn default_map() -> Map<String, Value> {
    match defaults() {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// The settings file before Tauri runs, which knows its app data dir only once built: there, on Windows, the roaming
/// AppData folder and the app's identifier.
#[cfg(windows)]
pub(crate) fn path_before_launch(identifier: &str) -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|dir| PathBuf::from(dir).join(identifier).join("settings.json"))
}

/// Every setting the file has; none when it is missing or does not parse.
pub(crate) fn values(path: &PathBuf) -> Map<String, Value> {
    read(path).ok().flatten().unwrap_or_default()
}

/// One setting as the file has it, `None` when unset or unreadable.
pub(crate) fn value(path: &PathBuf, key: &str) -> Option<Value> {
    read(path).ok().flatten().and_then(|mut values| values.remove(key))
}

#[tauri::command]
pub fn settings_file(path: State<'_, SettingsPath>) -> SettingsFile {
    let path = &path.0;
    let (values, error) = match read(path) {
        Ok(Some(values)) => (values, None),
        Ok(None) => (default_map(), None),
        Err(e) => (Map::new(), Some(e)),
    };
    SettingsFile {
        path: path.display().to_string(),
        values,
        error,
        modified: modified(path),
    }
}

/// Sets one setting; `null` takes it out of the file, back to its default.
#[tauri::command]
pub fn set_setting(path: State<'_, SettingsPath>, key: String, value: Value) -> Result<SettingsFile> {
    let file = &path.0;
    let mut values = read(file)?.unwrap_or_else(default_map);
    if value.is_null() {
        values.remove(&key);
    } else {
        values.insert(key, value);
    }
    write(file, &values)?;
    Ok(settings_file(path))
}

/// Opens the file in the editor, writing the defaults first when there is none.
#[tauri::command]
pub fn open_settings_file(path: State<'_, SettingsPath>) -> Result<()> {
    let file = &path.0;
    if !file.exists() {
        write(file, &default_map())?;
    }
    crate::files::open_path(file).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------------------------
// Settings kept in ava.json before. Keep awake and quota tracking live in settings.json only; the agent accounts are
// still copied into ava.json, which sharing reads them from, but the file is the reference.

const KEEP_AWAKE: &str = "system.keepAwake";
const QUOTA: &str = "agents.claudeQuotaTracking";
const ACCOUNTS: &str = "agents.accounts";
const ACTIVE: &str = "agents.active";

/// ava.json's old fields for keep awake and quota tracking, now unknown ones there: read for the move only.
const OLD_KEEP_AWAKE: &str = "keep_awake";
const OLD_QUOTA_OFF: &str = "claude_quota_off";

/// Quota tracking as last applied, so a change to the file is told from the file being saved again.
static QUOTA_APPLIED: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);

/// Writes one setting to the file, keeping the others.
fn put(path: &SettingsPath, key: &str, value: Value) -> Result<()> {
    let mut values = read(&path.0)?.unwrap_or_else(default_map);
    if values.get(key) == Some(&value) {
        return Ok(());
    }
    values.insert(key.to_owned(), value);
    write(&path.0, &values)
}

/// Keeping the Mac awake, as settings.json says; off when unset.
pub(crate) fn keep_awake(path: &SettingsPath) -> crate::status::KeepAwake {
    value(&path.0, KEEP_AWAKE)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

pub(crate) fn save_keep_awake(path: &SettingsPath, mode: crate::status::KeepAwake) -> Result<()> {
    put(path, KEEP_AWAKE, serde_json::to_value(mode).map_err(|e| e.to_string())?)
}

/// Whether Claude's quota is tracked: on unless settings.json turns it off.
pub(crate) fn quota_tracking(path: &SettingsPath) -> bool {
    value(&path.0, QUOTA).and_then(|v| v.as_bool()).unwrap_or(true)
}

pub(crate) fn save_quota_tracking(path: &SettingsPath, on: bool) -> Result<()> {
    put(path, QUOTA, Value::Bool(on))?;
    *QUOTA_APPLIED.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(on);
    Ok(())
}

/// ava.json's copy of the agent accounts, as settings.json writes them.
fn from_store(store: &crate::store::Store) -> [(&'static str, Value); 2] {
    store.read(|d| {
        let s = &d.settings;
        [
            (ACCOUNTS, serde_json::to_value(&s.agent_accounts).unwrap_or(Value::Null)),
            (ACTIVE, serde_json::to_value(&s.active_agents).unwrap_or(Value::Null)),
        ]
    })
}

/// ava.json's old keep awake and quota tracking, as settings.json writes them; none once they moved.
fn legacy(store: &crate::store::Store) -> Vec<(&'static str, Value)> {
    store.read(|d| {
        let extra = &d.settings.extra;
        let mut out = vec![];
        if let Some(mode) = extra.get(OLD_KEEP_AWAKE) {
            out.push((KEEP_AWAKE, mode.clone()));
        }
        if let Some(off) = extra.get(OLD_QUOTA_OFF).and_then(Value::as_bool) {
            out.push((QUOTA, Value::Bool(!off)));
        }
        out
    })
}

/// Writes the agent accounts to settings.json after AVA changed them.
pub(crate) fn publish(path: &SettingsPath, store: &crate::store::Store) -> Result<()> {
    let mut values = read(&path.0)?.unwrap_or_else(default_map);
    let mut changed = false;
    for (key, value) in from_store(store) {
        if values.get(key) != Some(&value) {
            values.insert(key.to_owned(), value);
            changed = true;
        }
    }
    if changed { write(&path.0, &values) } else { Ok(()) }
}

/// At launch: settings.json gets the keys it lacks from ava.json (once, the move; ava.json's old keep awake and quota
/// fields then go), then its accounts are applied. Returns the keep awake mode to start with.
pub(crate) fn migrate(path: &SettingsPath, store: &crate::store::Store) -> crate::status::KeepAwake {
    let old = legacy(store);
    if let Ok(values) = read(&path.0) {
        let values = values.unwrap_or_default();
        let missing: Vec<(&str, Value)> = from_store(store)
            .into_iter()
            .chain(old.iter().cloned())
            .filter(|(k, _)| !values.contains_key(*k))
            .collect();
        let moved = if missing.is_empty() {
            true
        } else {
            let mut values = if values.is_empty() { default_map() } else { values };
            for (key, value) in missing {
                values.insert(key.to_owned(), value);
            }
            write(&path.0, &values).is_ok()
        };
        if moved && !old.is_empty() {
            let _ = store.write(|d| {
                d.settings.extra.remove(OLD_KEEP_AWAKE);
                d.settings.extra.remove(OLD_QUOTA_OFF);
                Ok(())
            });
        }
        let _ = apply(path, store);
        *QUOTA_APPLIED.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(quota_tracking(path));
        return keep_awake(path);
    }
    // settings.json does not parse: ava.json's old mode, if it still has it.
    old.into_iter()
        .find(|(k, _)| *k == KEEP_AWAKE)
        .and_then(|(_, v)| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// settings.json's agent accounts, put into ava.json.
fn apply(path: &SettingsPath, store: &crate::store::Store) -> Result<()> {
    let Some(values) = read(&path.0)? else { return Ok(()) };
    let accounts = values
        .get(ACCOUNTS)
        .and_then(|v| serde_json::from_value(v.clone()).ok());
    let active = values.get(ACTIVE).and_then(|v| serde_json::from_value(v.clone()).ok());
    if accounts.is_none() && active.is_none() {
        return Ok(());
    }
    store.write(|d| {
        let s = &mut d.settings;
        if let Some(accounts) = accounts {
            s.agent_accounts = accounts;
        }
        if let Some(active) = active {
            s.active_agents = active;
        }
        Ok(())
    })
}

/// settings.json changed (by hand): its keep awake, quota tracking and accounts take effect.
#[tauri::command]
pub fn sync_settings(
    path: State<'_, SettingsPath>,
    store: State<'_, crate::store::Store>,
    awake: State<'_, crate::status::Awake>,
) -> Result<()> {
    apply(&path, &store)?;
    awake.set(keep_awake(&path));
    let on = quota_tracking(&path);
    let before = QUOTA_APPLIED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .replace(on);
    let done = match before {
        Some(was) if was != on && on => crate::quota::claude_quota_enable(store, path),
        Some(was) if was != on => crate::quota::claude_quota_disable(store, path),
        _ => Ok(()),
    };
    // Failed: tried again at the next change of the file.
    if done.is_err() {
        *QUOTA_APPLIED.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = before;
    }
    done
}

/// `keybindings.json`, beside settings.json: the user's shortcuts, as VS Code's file
/// (`[{ "key": "mod+shift+t", "command": "reopenClosedEditor" }]`, comments allowed).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindingsFile {
    path: String,
    /// The entries, when the file parses; empty without a file.
    entries: Vec<Value>,
    error: Option<String>,
    modified: u64,
}

fn keybindings_path(settings: &SettingsPath) -> PathBuf {
    settings.0.with_file_name("keybindings.json")
}

const KEYBINDINGS_TEMPLATE: &str = r#"// AVA's keyboard shortcuts, read as you save (Settings › Keyboard writes here too). The last entry wins.
// Keys: mod (⌘, Ctrl works too), ctrl (⌃), alt (⌥), shift, then the key: "mod+shift+t", two presses "mod+k mod+c".
// Commands: AVA's ids (palette, ⇧⌘P) or VS Code's. "-command" takes a key away; "when" says where, as in VS Code:
// { "key": "mod+shift+d", "command": "editor.action.copyLinesDownAction", "when": "editorTextFocus" }.
[
  // { "key": "mod+shift+t", "command": "reopenClosedEditor" },
]
"#;

#[tauri::command]
pub fn keybindings_file(path: State<'_, SettingsPath>) -> KeybindingsFile {
    let file = keybindings_path(&path);
    let (entries, error) = match fs::read_to_string(&file) {
        Err(_) => (vec![], None),
        Ok(text) => match serde_json::from_str::<Value>(&strip_jsonc(&text)) {
            Ok(Value::Array(entries)) => (entries, None),
            Ok(_) => (vec![], Some("keybindings.json should hold a list: [ … ].".to_owned())),
            Err(e) => (vec![], Some(format!("keybindings.json: {e}"))),
        },
    };
    KeybindingsFile {
        path: file.display().to_string(),
        entries,
        error,
        modified: modified(&file),
    }
}

/// Opens keybindings.json in the editor, writing a commented template first when there is none.
#[tauri::command]
pub fn open_keybindings_file(path: State<'_, SettingsPath>) -> Result<()> {
    let file = keybindings_path(&path);
    if !file.exists() {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        fs::write(&file, KEYBINDINGS_TEMPLATE).map_err(|e| e.to_string())?;
    }
    crate::files::open_path(&file).map_err(|e| e.to_string())
}

/// The comment keybindings.json starts with when AVA writes it.
const KEYBINDINGS_HEADER: &str = "// AVA's keyboard shortcuts, read as you save (Settings › Keyboard writes here too). The last entry wins.\n\
// Keys: mod (⌘, Ctrl works too), ctrl (⌃), alt (⌥), shift, then the key: \"mod+shift+t\", two presses \"mod+k mod+c\".\n\
// Commands: AVA's ids (palette, ⇧⌘P) or VS Code's. \"-command\" takes a key away; \"when\" says where, as in VS Code.\n";

/// Writes keybindings.json: Settings › Keyboard's changes and imports. A file that does not parse is never written over.
#[tauri::command]
pub fn save_keybindings(path: State<'_, SettingsPath>, entries: Vec<Value>) -> Result<KeybindingsFile> {
    let file = keybindings_path(&path);
    if let Ok(text) = fs::read_to_string(&file)
        && !matches!(serde_json::from_str::<Value>(&strip_jsonc(&text)), Ok(Value::Array(_)))
    {
        return Err("keybindings.json does not parse: fix it first, AVA leaves it as it is.".into());
    }
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(&file, keybindings_text(&entries)).map_err(|e| e.to_string())?;
    Ok(keybindings_file(path))
}

/// The file's text: the header, then one entry per line.
fn keybindings_text(entries: &[Value]) -> String {
    let lines: Vec<String> = entries
        .iter()
        .map(|e| format!("  {}", serde_json::to_string(e).unwrap_or_default()))
        .collect();
    if lines.is_empty() {
        return format!("{KEYBINDINGS_HEADER}[]\n");
    }
    format!("{KEYBINDINGS_HEADER}[\n{}\n]\n", lines.join(",\n"))
}

/// Another editor's keybindings.json, to import: VS Code's or Cursor's.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorKeybindings {
    /// `code` or `cursor`.
    app: String,
    name: String,
    path: String,
    entries: Vec<Value>,
    error: Option<String>,
}

/// Where VS Code and Cursor keep the user's keybindings.json, on this system.
pub(crate) fn editor_keybinding_paths() -> Vec<(&'static str, &'static str, PathBuf)> {
    let home = crate::agents::home();
    let base = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else {
        home.join(".config")
    };
    vec![
        ("code", "VS Code", base.join("Code/User/keybindings.json")),
        ("cursor", "Cursor", base.join("Cursor/User/keybindings.json")),
        ("windsurf", "Windsurf", base.join("Windsurf/User/keybindings.json")),
    ]
}

/// The keybindings.json files of VS Code, Cursor and Windsurf found on this Mac, read.
#[tauri::command]
pub fn editor_keybindings() -> Vec<EditorKeybindings> {
    editor_keybinding_paths()
        .into_iter()
        .filter_map(|(app, name, path)| {
            let text = fs::read_to_string(&path).ok()?;
            let (entries, error) = match serde_json::from_str::<Value>(&strip_jsonc(&text)) {
                Ok(Value::Array(entries)) => (entries, None),
                Ok(_) => (vec![], Some("It does not hold a list.".to_owned())),
                Err(e) => (vec![], Some(e.to_string())),
            };
            Some(EditorKeybindings {
                app: app.into(),
                name: name.into(),
                path: path.display().to_string(),
                entries,
                error,
            })
        })
        .collect()
}

#[derive(Serialize)]
pub struct Font {
    name: String,
    /// Every character the same width: a code font.
    mono: bool,
}

const LIST_FONTS: &str = "ObjC.import('AppKit');
const m = $.NSFontManager.sharedFontManager;
const mono = new Set(m.availableFontNamesWithTraits($.NSFixedPitchFontMask).js.map((n) => {
  const f = $.NSFont.fontWithNameSize(n.js, 12);
  return f.isNil() ? '' : f.familyName.js;
}));
m.availableFontFamilies.js.map((f) => f.js + '\\t' + (mono.has(f.js) ? 1 : 0)).join('\\n')";

/// AppKit through JavaScript for Automation on a Mac; on Linux fontconfig's `fc-list`, in the same `name\tmono` lines
/// (spacing 100 is monospace).
fn font_lister() -> Command {
    if cfg!(target_os = "macos") {
        let mut command = Command::new("/usr/bin/osascript");
        command.args(["-l", "JavaScript", "-e", LIST_FONTS]);
        command
    } else {
        let mut command = Command::new("fc-list");
        command.args([":", "--format", "%{family[0]}\t%{spacing}\n"]);
        command
    }
}

/// The font families installed on this Mac, from AppKit, sorted.
#[tauri::command]
pub async fn list_fonts() -> Result<Vec<Font>> {
    crate::github::blocking(|| {
        let output = font_lister().output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        let mut fonts: Vec<Font> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(|line| {
                let (name, mono) = line.split_once('\t')?;
                let name = name.trim();
                (!name.is_empty() && !name.starts_with('.')).then(|| Font {
                    name: name.to_string(),
                    mono: matches!(mono.trim(), "1" | "100"),
                })
            })
            .collect();
        fonts.sort_by_key(|f| f.name.to_lowercase());
        fonts.dedup_by(|a, b| a.name == b.name);
        Ok(fonts)
    })
    .await
}

/// Whether macOS asks for less transparency (Accessibility › Display): AVA's glass turns solid.
#[tauri::command]
pub fn reduce_transparency() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2_app_kit::NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
    }
    // Windows: solid in a remote session (no GPU there, the blur is drawn by the processor and everything crawls) and
    // when Personalization › Colors › Transparency effects is off.
    #[cfg(windows)]
    {
        windows_reduces_transparency()
    }
    // Linux: the glass is solid, its blur being slow or missing in WebKitGTK.
    #[cfg(not(any(target_os = "macos", windows)))]
    true
}

/// Windows asks for solid panes: a Remote Desktop session, or its Transparency effects turned off.
#[cfg(windows)]
fn windows_reduces_transparency() -> bool {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
    // SAFETY: plain calls with no pointers but the out value and its size, both on the stack.
    let remote = unsafe { GetSystemMetrics(SM_REMOTESESSION) } != 0;
    if remote {
        return true;
    }
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
    let name = wide("EnableTransparency");
    let mut value: u32 = 1;
    let mut size = std::mem::size_of::<u32>() as u32;
    // SAFETY: the key and name are NUL-terminated UTF-16, the out value a u32 with its size.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&raw mut value).cast(),
            &raw mut size,
        )
    };
    status == 0 && value == 0
}

/// The open folder's `.vscode/settings.json` (comments and trailing commas allowed), under the project's own settings.
#[tauri::command]
pub async fn workspace_settings(
    store: State<'_, crate::store::Store>,
    project_id: String,
) -> Result<Map<String, Value>> {
    let root = crate::files::root(&store, &project_id)?;
    crate::github::blocking(move || {
        let Ok(text) = fs::read_to_string(root.join(".vscode/settings.json")) else {
            return Ok(Map::new());
        };
        match serde_json::from_str::<Value>(&strip_jsonc(&text)) {
            Ok(Value::Object(values)) => Ok(values),
            _ => Ok(Map::new()),
        }
    })
    .await
}

/// JSON with comments, as VS Code writes its settings, made plain JSON: no comments, no trailing commas.
pub(crate) fn strip_jsonc(text: &str) -> String {
    let text = strip_comments(text);
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut in_string = false;
    let mut escaped = false;
    for (i, &c) in chars.iter().enumerate() {
        if in_string {
            in_string = escaped || c != '"';
            escaped = !escaped && c == '\\';
        } else if c == '"' {
            in_string = true;
        } else if c == ',' && matches!(chars[i + 1..].iter().find(|c| !c.is_whitespace()), Some('}' | ']')) {
            continue;
        }
        out.push(c);
    }
    out
}

#[cfg(test)]
mod tests {

    #[test]
    fn moves_ava_json_settings_into_settings_json_then_follows_the_file() {
        let dir = std::env::temp_dir().join(format!("ava-settings-{}", uuid::Uuid::new_v4()));
        // An ava.json from before: keep awake and quota tracking as its own fields.
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("ava.json"),
            r#"{"settings":{"keep_awake":"on","claude_quota_off":true}}"#,
        )
        .unwrap();
        let store = crate::store::Store::open(dir.join("ava.json")).unwrap();
        let path = SettingsPath(dir.join("settings.json"));
        assert_eq!(migrate(&path, &store), crate::status::KeepAwake::On);
        let values = read(&path.0).unwrap().unwrap();
        assert_eq!(values[KEEP_AWAKE], json!("on"));
        assert_eq!(values[QUOTA], json!(false));
        assert_eq!(values[ACCOUNTS], json!([]));
        // Moved: ava.json no longer has them, and the file is the only copy.
        assert!(store.read(|d| d.settings.extra.is_empty()));
        // Edited by hand: the file wins.
        let mut values = values;
        values.insert(KEEP_AWAKE.into(), json!("agent"));
        values.insert(QUOTA.into(), json!(true));
        write(&path.0, &values).unwrap();
        assert_eq!(keep_awake(&path), crate::status::KeepAwake::Agent);
        assert!(quota_tracking(&path));
        // A second launch moves nothing back.
        values.remove(KEEP_AWAKE);
        write(&path.0, &values).unwrap();
        assert_eq!(migrate(&path, &store), crate::status::KeepAwake::Off);
        assert!(!read(&path.0).unwrap().unwrap().contains_key(KEEP_AWAKE));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn written_keybindings_parse_back() {
        let entries = vec![
            json!({ "key": "mod+shift+t", "command": "reopenClosedEditor" }),
            json!({ "key": "mod+k mod+c", "command": "editor.addComment", "when": "editorTextFocus" }),
        ];
        let text = keybindings_text(&entries);
        assert!(text.starts_with("// AVA's keyboard shortcuts"));
        let back: Value = serde_json::from_str(&strip_jsonc(&text)).unwrap();
        assert_eq!(back, Value::Array(entries));
        let empty: Value = serde_json::from_str(&strip_jsonc(&keybindings_text(&[]))).unwrap();
        assert_eq!(empty, json!([]));
    }

    #[test]
    fn the_keybindings_template_parses() {
        let value: Value = serde_json::from_str(&strip_jsonc(KEYBINDINGS_TEMPLATE)).unwrap();
        assert_eq!(value, json!([]));
    }

    #[test]
    fn reads_vs_code_settings_with_comments() {
        let text = "{\n  // the width\n  \"editor.tabSize\": 4, /* inline */\n  \"a\": \"http://x//y\",\n  \"b\": [1, 2,],\n}\n";
        let value: Value = serde_json::from_str(&strip_jsonc(text)).unwrap();
        assert_eq!(value, json!({ "editor.tabSize": 4, "a": "http://x//y", "b": [1, 2] }));
    }
    use super::*;

    #[test]
    fn strips_comments_but_not_strings() {
        let text = "{\n  // a comment\n  \"a\": \"http://x\", /* b */ \"c\": 1\n}";
        let value: Value = serde_json::from_str(&strip_comments(text)).unwrap();
        assert_eq!(value["a"], "http://x");
        assert_eq!(value["c"], 1);
    }
}
