//! The user's settings file, `settings.json` next to `ava.json`, as Zed and VS Code have: every preference the
//! settings window shows, in a file you can edit by hand. The UI reads it again when it changes; a file that does not
//! parse is reported and left alone, never overwritten.

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::State;

type Result<T> = std::result::Result<T, String>;

pub struct SettingsPath(pub PathBuf);

/// The settings a new file starts with, so the file shows what can be set.
fn defaults() -> Value {
    json!({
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
        "files.trimTrailingWhitespace": false,
        "files.insertFinalNewline": false,
        "explorer.autoReveal": true,
        "explorer.sortOrder": "default",
        "files.exclude": {},
        "terminal.lineHeight": 1.25,
        "terminal.copyOnSelection": false,
        "terminal.enableMultiLinePasteWarning": "auto",
        "zoom": 1
    })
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

const KEYBINDINGS_TEMPLATE: &str = r#"// AVA's keyboard shortcuts, read as you save. Each entry gives a command a key; the key leaves any other command.
// Keys: mod (⌘, Ctrl works too), ctrl, alt (⌥), shift, then the key: "mod+shift+t", "ctrl+`", "alt+z".
// "-command" takes a command's key away: { "key": "mod+t", "command": "-goToWorkspaceSymbol" }.
// The command ids are in AVA's palette (⇧⌘P): hover a command, or see lib/commands.ts.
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

/// The font families installed on this Mac, from AppKit, sorted.
#[tauri::command]
pub async fn list_fonts() -> Result<Vec<Font>> {
    crate::github::blocking(|| {
        let output = Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", LIST_FONTS])
            .output()
            .map_err(|e| e.to_string())?;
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
                    mono: mono.trim() == "1",
                })
            })
            .collect();
        fonts.sort_by_key(|f| f.name.to_lowercase());
        fonts.dedup_by(|a, b| a.name == b.name);
        Ok(fonts)
    })
    .await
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
