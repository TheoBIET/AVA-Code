//! The user's snippets, in VS Code's format: `snippets/<language>.json` (one language) and `*.code-snippets` (any, with
//! a `scope`) beside settings.json, and the open folder's `.vscode/*.code-snippets`. The editor offers them as
//! completions (`lib/snippets.ts`).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::store::Store;
use crate::user_settings::{SettingsPath, strip_jsonc};

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    name: String,
    prefixes: Vec<String>,
    /// VS Code's snippet syntax (`$1`, `${2:name}`, `$TM_FILENAME`), lines joined.
    body: String,
    description: Option<String>,
    /// The language ids it is for; empty for every language.
    languages: Vec<String>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Snippets {
    snippets: Vec<Snippet>,
    /// Files that could not be read, with why.
    errors: Vec<String>,
}

/// A string, or a list of them (a body's lines, several prefixes).
fn strings(value: &Value) -> Vec<String> {
    match value {
        Value::String(s) => vec![s.clone()],
        Value::Array(list) => list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect(),
        _ => vec![],
    }
}

/// The snippets of one file; `language` is the file's own (`typescript.json`), over any `scope`.
fn parse(text: &str, language: Option<&str>) -> std::result::Result<Vec<Snippet>, String> {
    let value: Value = serde_json::from_str(&strip_jsonc(text)).map_err(|e| e.to_string())?;
    let entries = value.as_object().ok_or("it should hold an object: { … }.")?;
    Ok(entries
        .iter()
        .filter_map(|(name, s)| {
            let body = strings(&s["body"]).join("\n");
            let prefixes = strings(&s["prefix"]);
            if body.is_empty() || prefixes.is_empty() {
                return None;
            }
            let languages = match language {
                Some(language) => vec![language.to_owned()],
                None => s["scope"]
                    .as_str()
                    .unwrap_or_default()
                    .split(',')
                    .map(|l| l.trim().to_owned())
                    .filter(|l| !l.is_empty())
                    .collect(),
            };
            let description = strings(&s["description"]).join(" ");
            Some(Snippet {
                name: name.clone(),
                prefixes,
                body,
                description: (!description.is_empty()).then_some(description),
                languages,
            })
        })
        .collect())
}

/// Reads a folder's snippet files into `out`; `<language>.json` only in the user's folder.
fn read_dir(dir: &Path, by_language: bool, out: &mut Snippets) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    files.sort();
    for file in files {
        let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_owned();
        let language = match file.extension().and_then(|e| e.to_str()) {
            Some("code-snippets") => None,
            Some("json") if by_language => Some(stem.as_str()),
            _ => continue,
        };
        let read = fs::read_to_string(&file)
            .map_err(|e| e.to_string())
            .and_then(|text| parse(&text, language));
        match read {
            Ok(found) => out.snippets.extend(found),
            Err(e) => {
                let name = file.file_name().unwrap_or_default().to_string_lossy();
                out.errors.push(format!("{name}: {e}"));
            }
        }
    }
}

fn folder(settings: &SettingsPath) -> PathBuf {
    settings.0.with_file_name("snippets")
}

#[tauri::command]
pub async fn snippets(
    store: State<'_, Store>,
    path: State<'_, SettingsPath>,
    project_id: Option<String>,
) -> Result<Snippets> {
    let user = folder(&path);
    let root = project_id.and_then(|id| crate::files::root(&store, &id).ok());
    crate::github::blocking(move || {
        let mut out = Snippets::default();
        if let Some(root) = root {
            read_dir(&root.join(".vscode"), false, &mut out);
        }
        read_dir(&user, true, &mut out);
        Ok(out)
    })
    .await
}

const TEMPLATE: &str = r#"{
  // Your snippets, in VS Code's format: type the prefix in the editor, Tab goes from one $1, $2 to the next, $0 last.
  // "scope" keeps one to some languages ("typescript,typescriptreact"); without it, it is for every file.
  // "Log to the console": {
  //   "scope": "javascript,typescript,javascriptreact,typescriptreact",
  //   "prefix": "log",
  //   "body": ["console.log('$1', $1);", "$0"],
  //   "description": "Log a value with its name"
  // }
}
"#;

/// Opens the user's snippets in the editor, writing a commented template first when there are none.
#[tauri::command]
pub fn open_snippets(path: State<'_, SettingsPath>) -> Result<()> {
    let dir = folder(&path);
    let file = dir.join("ava.code-snippets");
    if !file.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(&file, TEMPLATE).map_err(|e| e.to_string())?;
    }
    crate::files::open_path(&file)
}

/// Copies the snippet files of `from` that `to` does not have; how many.
fn copy_new(from: &Path, to: &Path) -> std::io::Result<usize> {
    let mut copied = 0;
    for entry in fs::read_dir(from)?.flatten() {
        let source = entry.path();
        let wanted = matches!(
            source.extension().and_then(|e| e.to_str()),
            Some("json" | "code-snippets")
        );
        let target = to.join(entry.file_name());
        if !wanted || !source.is_file() || target.exists() {
            continue;
        }
        fs::create_dir_all(to)?;
        fs::copy(&source, &target)?;
        copied += 1;
    }
    Ok(copied)
}

/// Copies the snippets of VS Code, Cursor and Windsurf into AVA's folder, keeping the files already there; how many.
#[tauri::command]
pub fn import_snippets(path: State<'_, SettingsPath>) -> Result<usize> {
    let to = folder(&path);
    let mut copied = 0;
    for (_, name, keybindings) in crate::user_settings::editor_keybinding_paths() {
        let from = keybindings.with_file_name("snippets");
        if from.is_dir() {
            copied += copy_new(&from, &to).map_err(|e| format!("Couldn’t copy {name}’s snippets: {e}"))?;
        }
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-snippets-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_vs_codes_format() {
        let text = r#"{
          // a comment
          "Log": { "prefix": ["log", "cl"], "body": ["console.log($1);", "$0"], "description": "Log it" },
          "Scoped": { "scope": "css, scss", "prefix": "flex", "body": "display: flex;", },
          "No prefix": { "body": "x" },
        }"#;
        let found = parse(text, None).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].prefixes, ["log", "cl"]);
        assert_eq!(found[0].body, "console.log($1);\n$0");
        assert!(found[0].languages.is_empty());
        assert_eq!(found[1].languages, ["css", "scss"]);
        assert_eq!(parse(text, Some("rust")).unwrap()[1].languages, ["rust"]);
        assert!(parse("[]", None).is_err());
    }

    #[test]
    fn the_template_parses() {
        assert!(parse(TEMPLATE, None).unwrap().is_empty());
    }

    #[test]
    fn a_folder_reads_its_files_and_says_which_are_broken() {
        let dir = temp();
        let body = r#"{ "A": { "prefix": "a", "body": "a" } }"#;
        fs::write(dir.join("rust.json"), body).unwrap();
        fs::write(dir.join("all.code-snippets"), body).unwrap();
        fs::write(dir.join("bad.code-snippets"), "{ nope").unwrap();
        let mut user = Snippets::default();
        read_dir(&dir, true, &mut user);
        assert_eq!(user.snippets.len(), 2);
        assert_eq!(user.errors.len(), 1);
        // A project's `.vscode` holds settings.json too: only `.code-snippets` there.
        let mut project = Snippets::default();
        read_dir(&dir, false, &mut project);
        assert_eq!(project.snippets.len(), 1);
    }

    #[test]
    fn importing_keeps_the_files_already_there() {
        let from = temp();
        let to = temp();
        fs::write(from.join("css.json"), "new").unwrap();
        fs::write(from.join("html.json"), "new").unwrap();
        fs::write(to.join("css.json"), "mine").unwrap();
        assert_eq!(copy_new(&from, &to).unwrap(), 1);
        assert_eq!(fs::read_to_string(to.join("css.json")).unwrap(), "mine");
    }
}
