//! `.editorconfig`, as editors read it: the indentation, the final newline and trailing spaces for a file, from the
//! files between it and the project's folder (or the first one marked `root = true`), the nearest winning.

use std::fs;
use std::path::Path;

use serde::Serialize;
use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EditorConfig {
    /// `tab` or `space`.
    pub indent_style: Option<String>,
    pub indent_size: Option<u32>,
    pub tab_width: Option<u32>,
    pub insert_final_newline: Option<bool>,
    pub trim_trailing_whitespace: Option<bool>,
}

#[tauri::command]
pub async fn editor_config(store: State<'_, Store>, project_id: String, path: String) -> Result<EditorConfig> {
    let root = root(&store, &project_id)?;
    let file = inside(&root, &path)?;
    crate::github::blocking(move || Ok(resolve(&root, &file))).await
}

fn resolve(root: &Path, file: &Path) -> EditorConfig {
    // The files from the nearest folder up, stopping at `root = true` or the project's folder.
    let mut found = Vec::new();
    let mut dir = file.parent();
    while let Some(d) = dir {
        if let Ok(text) = fs::read_to_string(d.join(".editorconfig")) {
            let is_root = text.lines().any(|l| {
                let l = l.trim().to_ascii_lowercase().replace(' ', "");
                l == "root=true"
            });
            found.push((d.to_path_buf(), text));
            if is_root {
                break;
            }
        }
        if d == root {
            break;
        }
        dir = d.parent();
    }
    let mut config = EditorConfig::default();
    for (dir, text) in found.iter().rev() {
        let relative = file.strip_prefix(dir).unwrap_or(file).to_string_lossy().into_owned();
        apply(&mut config, text, &relative);
    }
    if config.indent_size.is_none() && config.indent_style.as_deref() == Some("tab") {
        config.indent_size = config.tab_width;
    }
    config
}

/// The sections of one file that match the path (relative to that file's folder), in order.
fn apply(config: &mut EditorConfig, text: &str, path: &str) {
    let mut matching = false;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some(section) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            matching = matches(section, path);
            continue;
        }
        if !matching {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let (key, value) = (key.trim().to_ascii_lowercase(), value.trim().to_ascii_lowercase());
        let number = value.parse::<u32>().ok();
        let flag = match value.as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        };
        match key.as_str() {
            "indent_style" if value == "tab" || value == "space" => config.indent_style = Some(value),
            "indent_size" if value == "tab" => config.indent_size = config.tab_width,
            "indent_size" => config.indent_size = number.or(config.indent_size),
            "tab_width" => config.tab_width = number.or(config.tab_width),
            "insert_final_newline" => config.insert_final_newline = flag,
            "trim_trailing_whitespace" => config.trim_trailing_whitespace = flag,
            _ => {}
        }
    }
}

/// An EditorConfig glob against a path: without a `/` it matches the file's name anywhere.
fn matches(glob: &str, path: &str) -> bool {
    let glob = glob.strip_prefix('/').unwrap_or(glob);
    expand(glob).iter().any(|g| {
        let g: Vec<char> = if g.contains('/') {
            g.chars().collect()
        } else {
            format!("**/{g}").chars().collect()
        };
        let p: Vec<char> = path.chars().collect();
        glob_match(&g, &p) || (g.starts_with(&['*', '*', '/']) && glob_match(&g[3..], &p))
    })
}

/// `{a,b}` braces into each pattern.
fn expand(glob: &str) -> Vec<String> {
    let Some(open) = glob.find('{') else {
        return vec![glob.to_owned()];
    };
    let Some(close) = glob[open..].find('}').map(|c| open + c) else {
        return vec![glob.to_owned()];
    };
    let (head, tail) = (&glob[..open], &glob[close + 1..]);
    glob[open + 1..close]
        .split(',')
        .flat_map(|choice| expand(&format!("{head}{choice}{tail}")))
        .collect()
}

fn glob_match(glob: &[char], path: &[char]) -> bool {
    match glob.first() {
        None => path.is_empty(),
        Some('*') if glob.get(1) == Some(&'*') => {
            let rest = &glob[2..];
            (0..=path.len()).any(|i| glob_match(rest, &path[i..]))
        }
        Some('*') => {
            let rest = &glob[1..];
            (0..=path.len())
                .take_while(|&i| i == 0 || path[i - 1] != '/')
                .any(|i| glob_match(rest, &path[i..]))
        }
        Some('?') => path.first().is_some_and(|c| *c != '/') && glob_match(&glob[1..], &path[1..]),
        Some('[') => {
            let Some(end) = glob.iter().position(|c| *c == ']') else {
                return false;
            };
            let Some(c) = path.first() else { return false };
            let set = &glob[1..end];
            let (negate, set) = match set.first() {
                Some('!' | '^') => (true, &set[1..]),
                _ => (false, set),
            };
            let mut hit = false;
            let mut i = 0;
            while i < set.len() {
                if i + 2 < set.len() && set[i + 1] == '-' {
                    hit |= (set[i]..=set[i + 2]).contains(c);
                    i += 3;
                } else {
                    hit |= set[i] == *c;
                    i += 1;
                }
            }
            hit != negate && glob_match(&glob[end + 1..], &path[1..])
        }
        Some(g) => path.first() == Some(g) && glob_match(&glob[1..], &path[1..]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_editorconfig_globs() {
        assert!(matches("*", "src/a.ts"));
        assert!(matches("*.{ts,tsx}", "src/app/a.tsx"));
        assert!(!matches("*.{ts,tsx}", "src/a.rs"));
        assert!(matches("Makefile", "build/Makefile"));
        assert!(matches("src/**.rs", "src/a/b.rs"));
        assert!(!matches("src/*.rs", "src/a/b.rs"));
        assert!(matches("[Mm]akefile", "makefile"));
    }

    #[test]
    fn the_nearest_section_wins() {
        let mut config = EditorConfig::default();
        let text =
            "root = true\n[*]\nindent_style = space\nindent_size = 2\n[*.go]\nindent_style = tab\ntab_width = 8\n";
        apply(&mut config, text, "cmd/main.go");
        assert_eq!(config.indent_style.as_deref(), Some("tab"));
        assert_eq!((config.indent_size, config.tab_width), (Some(2), Some(8)));
        let mut config = EditorConfig::default();
        apply(&mut config, text, "web/a.ts");
        assert_eq!(
            (config.indent_style.as_deref(), config.indent_size),
            (Some("space"), Some(2))
        );
    }
}
