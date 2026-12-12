//! VS Code colour themes, imported: from a JSON file, or from the themes VS Code, Cursor and Windsurf have installed
//! (their extensions and their own built-in ones). Each one is kept as plain JSON in `themes/` beside settings.json
//! (`{ id, name, type, colors, tokenColors }`, its `include`s resolved); settings.json's `theme` picks one as
//! `vscode:<id>`. The UI maps its colours to AVA's tokens (`lib/vscodeTheme.ts`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};
use tauri::State;

use crate::user_settings::{SettingsPath, strip_jsonc};

type Result<T> = std::result::Result<T, String>;

fn themes_dir(settings: &SettingsPath) -> PathBuf {
    settings.0.with_file_name("themes")
}

/// The imported themes, by name.
#[tauri::command]
pub fn custom_themes(path: State<'_, SettingsPath>) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(themes_dir(&path)) else {
        return vec![];
    };
    let mut themes: Vec<Value> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| fs::read_to_string(e.path()).ok())
        .filter_map(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|v| v["id"].is_string())
        .collect();
    themes.sort_by_key(|t| t["name"].as_str().unwrap_or_default().to_lowercase());
    themes
}

/// A theme an installed editor has, ready to import.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTheme {
    /// VS Code, Cursor, Windsurf.
    editor: String,
    /// The extension's name: "One Dark Pro", or "Theme - Monokai" for the editor's own.
    extension: String,
    label: String,
    /// `vs`, `vs-dark`, `hc-black` or `hc-light`.
    ui_theme: String,
    path: String,
}

/// Where each editor keeps its extensions, and its own built-in ones.
fn extension_roots() -> Vec<(&'static str, PathBuf)> {
    let home = crate::agents::home();
    let mut roots = vec![
        ("VS Code", home.join(".vscode/extensions")),
        ("VS Code Insiders", home.join(".vscode-insiders/extensions")),
        ("Cursor", home.join(".cursor/extensions")),
        ("Windsurf", home.join(".windsurf/extensions")),
    ];
    if cfg!(target_os = "macos") {
        for (editor, app) in [
            ("VS Code", "Visual Studio Code.app"),
            ("Cursor", "Cursor.app"),
            ("Windsurf", "Windsurf.app"),
        ] {
            for apps in [PathBuf::from("/Applications"), home.join("Applications")] {
                roots.push((editor, apps.join(app).join("Contents/Resources/app/extensions")));
            }
        }
    } else {
        roots.push(("VS Code", PathBuf::from("/usr/share/code/resources/app/extensions")));
    }
    roots
}

/// Every colour theme the installed editors have, from their extensions' package.json.
#[tauri::command]
pub async fn installed_themes() -> Result<Vec<InstalledTheme>> {
    crate::github::blocking(|| {
        let mut out: Vec<InstalledTheme> = vec![];
        for (editor, root) in extension_roots() {
            let Ok(entries) = fs::read_dir(&root) else { continue };
            let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
            dirs.sort();
            for dir in dirs {
                for theme in extension_themes(editor, &dir) {
                    // The same theme from two versions of an extension, or two editors: listed once.
                    if !out
                        .iter()
                        .any(|t| t.label == theme.label && t.extension == theme.extension)
                    {
                        out.push(theme);
                    }
                }
            }
        }
        out.sort_by_key(|t| t.label.to_lowercase());
        Ok(out)
    })
    .await
}

/// The colour themes one extension contributes.
fn extension_themes(editor: &str, dir: &Path) -> Vec<InstalledTheme> {
    let Ok(text) = fs::read_to_string(dir.join("package.json")) else {
        return vec![];
    };
    let Ok(manifest) = serde_json::from_str::<Value>(&text) else {
        return vec![];
    };
    let Some(themes) = manifest["contributes"]["themes"].as_array() else {
        return vec![];
    };
    // `%displayName%` placeholders are in package.nls.json.
    let nls: Value = fs::read_to_string(dir.join("package.nls.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let localized = |text: &str| -> String {
        text.strip_prefix('%')
            .and_then(|k| k.strip_suffix('%'))
            .and_then(|key| nls[key].as_str().or_else(|| nls[key]["message"].as_str()))
            .unwrap_or(text)
            .to_owned()
    };
    let extension = manifest["displayName"]
        .as_str()
        .or_else(|| manifest["name"].as_str())
        .map(localized)
        .unwrap_or_default();
    themes
        .iter()
        .filter_map(|theme| {
            let path = dir.join(theme["path"].as_str()?);
            path.is_file().then(|| InstalledTheme {
                editor: editor.to_owned(),
                extension: extension.clone(),
                label: localized(
                    theme["label"]
                        .as_str()
                        .or_else(|| theme["id"].as_str())
                        .unwrap_or("Theme"),
                ),
                ui_theme: theme["uiTheme"].as_str().unwrap_or("vs-dark").to_owned(),
                path: path.display().to_string(),
            })
        })
        .collect()
}

/// A theme read from its file: its colours, its token rules, and the rest of its fields.
type LoadedTheme = (Map<String, Value>, Vec<Value>, Map<String, Value>);

/// A theme file with its `include`s merged in: the includer's colours win, its token rules come after (and so win).
fn load_theme(file: &Path, depth: usize) -> Result<LoadedTheme> {
    if depth > 8 {
        return Err("Too many nested includes.".into());
    }
    let text = fs::read_to_string(file).map_err(|e| format!("Couldn't read {}: {e}", file.display()))?;
    let value: Value = serde_json::from_str(&strip_jsonc(&text))
        .map_err(|e| format!("{} is not a VS Code theme: {e}", file.display()))?;
    let Value::Object(theme) = value else {
        return Err(format!("{} is not a VS Code theme.", file.display()));
    };
    let dir = file.parent().unwrap_or(Path::new(""));
    let (mut colors, mut tokens, base) = match theme.get("include").and_then(Value::as_str) {
        Some(include) => load_theme(&dir.join(include), depth + 1)?,
        None => (Map::new(), vec![], Map::new()),
    };
    if let Some(Value::Object(own)) = theme.get("colors") {
        colors.extend(own.clone());
    }
    match theme.get("tokenColors").or_else(|| theme.get("settings")) {
        Some(Value::Array(rules)) => tokens.extend(rules.iter().cloned()),
        // A path to another file: its rules (a .tmTheme's are not read).
        Some(Value::String(other)) if other.ends_with(".json") => {
            let (_, rules, _) = load_theme(&dir.join(other), depth + 1)?;
            tokens.extend(rules);
        }
        _ => {}
    }
    let mut meta = base;
    for key in ["name", "type"] {
        if let Some(v) = theme.get(key) {
            meta.insert(key.into(), v.clone());
        }
    }
    Ok((colors, tokens, meta))
}

/// A name as a file name and an id: lower case, dashes.
fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').to_owned();
    if out.is_empty() { "theme".into() } else { out }
}

/// A theme as AVA keeps it: dark or light, its colours and token rules, where it came from.
fn normalized(file: &Path, label: Option<&str>, ui_theme: Option<&str>) -> Result<Value> {
    let (colors, tokens, meta) = load_theme(file, 0)?;
    if colors.is_empty() && tokens.is_empty() {
        return Err("This file has no colours: is it a VS Code colour theme?".into());
    }
    let name = label
        .map(str::to_owned)
        .or_else(|| meta.get("name").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| {
            file.file_stem()
                .map(|s| s.to_string_lossy().trim_end_matches("-color-theme").to_owned())
                .unwrap_or_else(|| "Imported theme".into())
        });
    let kind = match ui_theme.or_else(|| meta.get("type").and_then(Value::as_str)) {
        Some("vs" | "light" | "hc-light" | "hcLight") => "light",
        Some(_) => "dark",
        None => "",
    };
    Ok(json!({
        "id": slug(&name),
        "name": name,
        "type": kind,
        "colors": colors,
        "tokenColors": tokens,
        "source": file.display().to_string(),
    }))
}

/// Imports a VS Code theme file into `themes/`; importing it again replaces it.
#[tauri::command]
pub async fn import_theme(
    path: State<'_, SettingsPath>,
    file: String,
    label: Option<String>,
    ui_theme: Option<String>,
) -> Result<Value> {
    let dir = themes_dir(&path);
    crate::github::blocking(move || {
        let theme = normalized(Path::new(&file), label.as_deref(), ui_theme.as_deref())?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let id = theme["id"].as_str().unwrap_or("theme");
        let text = serde_json::to_string_pretty(&theme).map_err(|e| e.to_string())?;
        fs::write(dir.join(format!("{id}.json")), text).map_err(|e| e.to_string())?;
        Ok(theme)
    })
    .await
}

#[tauri::command]
pub fn remove_theme(path: State<'_, SettingsPath>, id: String) -> Result<()> {
    if id.is_empty() || id.contains(['/', '\\', '.']) {
        return Err("No such theme.".into());
    }
    let file = themes_dir(&path).join(format!("{id}.json"));
    match fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// The system's file picker, for a theme's JSON; `None` when cancelled.
#[tauri::command]
pub async fn pick_theme_file() -> Result<Option<String>> {
    crate::github::blocking(|| Ok(choose_json())).await
}

#[cfg(target_os = "macos")]
fn choose_json() -> Option<String> {
    let script = "POSIX path of (choose file with prompt \"Choose a VS Code colour theme (.json)\")";
    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", script])
        .output()
        .ok()?;
    let path = String::from_utf8(output.stdout).ok()?;
    let path = path.trim();
    (output.status.success() && !path.is_empty()).then(|| path.to_owned())
}

#[cfg(not(target_os = "macos"))]
fn choose_json() -> Option<String> {
    let zenity = crate::agents::find_program("zenity")?;
    let output = std::process::Command::new(zenity)
        .args([
            "--file-selection",
            "--file-filter=*.json",
            "--title=Choose a VS Code colour theme",
        ])
        .output()
        .ok()?;
    let path = String::from_utf8(output.stdout).ok()?;
    let path = path.trim();
    (output.status.success() && !path.is_empty()).then(|| path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_includes_and_reads_comments() {
        let dir = std::env::temp_dir().join(format!("ava-themes-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("themes")).unwrap();
        fs::write(
            dir.join("themes/base.json"),
            r##"{ "colors": { "editor.background": "#111111", "editor.foreground": "#eeeeee" },
                  "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#777777" } }] }"##,
        )
        .unwrap();
        fs::write(
            dir.join("themes/night.json"),
            r##"{
              // A comment, and trailing commas.
              "name": "Night",
              "type": "dark",
              "include": "./base.json",
              "colors": { "editor.background": "#011627", },
              "tokenColors": [{ "scope": ["keyword", "storage"], "settings": { "foreground": "#c792ea" } },],
            }"##,
        )
        .unwrap();
        fs::write(
            dir.join("package.json"),
            r#"{ "displayName": "%name%", "contributes": { "themes": [
            { "label": "%theme%", "uiTheme": "vs-dark", "path": "./themes/night.json" },
            { "label": "Gone", "uiTheme": "vs", "path": "./themes/missing.json" }
        ] } }"#,
        )
        .unwrap();
        fs::write(
            dir.join("package.nls.json"),
            r#"{ "name": "Night Owl", "theme": "Night Owl (No Italics)" }"#,
        )
        .unwrap();

        let theme = normalized(&dir.join("themes/night.json"), None, None).unwrap();
        assert_eq!(theme["id"], "night");
        assert_eq!(theme["type"], "dark");
        assert_eq!(theme["colors"]["editor.background"], "#011627");
        assert_eq!(theme["colors"]["editor.foreground"], "#eeeeee");
        assert_eq!(theme["tokenColors"].as_array().unwrap().len(), 2);
        assert_eq!(theme["tokenColors"][1]["settings"]["foreground"], "#c792ea");

        let found = extension_themes("VS Code", &dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].extension, "Night Owl");
        assert_eq!(found[0].label, "Night Owl (No Italics)");
        let named = normalized(Path::new(&found[0].path), Some(&found[0].label), Some("vs")).unwrap();
        assert_eq!(named["id"], "night-owl-no-italics");
        assert_eq!(named["type"], "light");
        fs::remove_dir_all(dir).unwrap();
    }
}
