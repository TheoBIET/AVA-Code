//! A language server's edits to files no editor holds (a quick fix that adds an export elsewhere, a rename across
//! the project, a file it creates or moves): applied on disk, inside the project's folder only. Files open in the
//! editor are changed there by the UI (`lib/workspaceEdit.ts`), so unsaved work is kept.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize, Debug, Clone, Copy)]
pub struct Position {
    pub line: usize,
    /// UTF-16 code units, as LSP counts them.
    pub character: usize,
}

#[derive(Deserialize, Debug, Clone, Copy)]
pub struct Range {
    pub start: Position,
    pub end: Position,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    pub range: Range,
    pub new_text: String,
}

/// One step of a workspace edit (`FileOperation` in `lib/workspaceEdit.ts`), paths absolute.
#[derive(Deserialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    Edit {
        path: String,
        edits: Vec<TextEdit>,
    },
    #[serde(rename_all = "camelCase")]
    Create {
        path: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    #[serde(rename_all = "camelCase")]
    Rename {
        from: String,
        to: String,
        overwrite: bool,
        ignore_if_exists: bool,
    },
    #[serde(rename_all = "camelCase")]
    Delete {
        path: String,
        recursive: bool,
        ignore_if_not_exists: bool,
    },
}

/// The byte offset of an LSP position: past the end of a line is its end, past the last line the text's end.
pub(crate) fn offset(text: &str, position: Position) -> usize {
    let mut start = 0;
    for _ in 0..position.line {
        match text[start..].find('\n') {
            Some(i) => start += i + 1,
            None => return text.len(),
        }
    }
    let line_end = text[start..].find('\n').map_or(text.len(), |i| start + i);
    let mut units = 0;
    for (i, c) in text[start..line_end].char_indices() {
        if units >= position.character {
            return start + i;
        }
        units += c.len_utf16();
    }
    line_end
}

/// The text with the edits made, all placed in the text as given (LSP's rule); overlapping edits are refused.
pub(crate) fn apply_text_edits(text: &str, edits: &[TextEdit]) -> Result<String> {
    let mut placed: Vec<(usize, usize, usize, &str)> = edits
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let from = offset(text, e.range.start);
            (from, offset(text, e.range.end).max(from), i, e.new_text.as_str())
        })
        .collect();
    placed.sort_by_key(|&(from, to, i, _)| (from, to, i));
    for pair in placed.windows(2) {
        if pair[1].0 < pair[0].1 {
            return Err("The language server sent overlapping edits.".into());
        }
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (from, to, _, insert) in placed {
        out.push_str(&text[at..from]);
        out.push_str(insert);
        at = to;
    }
    out.push_str(&text[at..]);
    Ok(out)
}

/// The path, if it is inside the project's folder.
fn own(root: &Path, path: &str) -> Result<PathBuf> {
    let relative = Path::new(path)
        .strip_prefix(root)
        .map_err(|_| format!("{path} is outside the project's folder."))?;
    let relative = relative.to_str().ok_or("A path that is not UTF-8.")?;
    if relative.is_empty() {
        return Err("The project's folder itself cannot be changed.".into());
    }
    inside(root, relative)
}

/// Applies the steps in order, all paths checked first.
pub(crate) fn apply(root: &Path, operations: &[Operation]) -> Result<()> {
    for op in operations {
        match op {
            Operation::Edit { path, .. } | Operation::Create { path, .. } | Operation::Delete { path, .. } => {
                own(root, path)?;
            }
            Operation::Rename { from, to, .. } => {
                own(root, from)?;
                own(root, to)?;
            }
        }
    }
    for op in operations {
        match op {
            Operation::Edit { path, edits } => {
                let path = own(root, path)?;
                let text = fs::read_to_string(&path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
                fs::write(&path, apply_text_edits(&text, edits)?).map_err(|e| e.to_string())?;
            }
            Operation::Create {
                path,
                overwrite,
                ignore_if_exists,
            } => {
                let path = own(root, path)?;
                if path.exists() && (*ignore_if_exists || !overwrite) {
                    continue;
                }
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::write(&path, "").map_err(|e| e.to_string())?;
            }
            Operation::Rename {
                from,
                to,
                overwrite,
                ignore_if_exists,
            } => {
                let (from, to) = (own(root, from)?, own(root, to)?);
                if to.exists() {
                    if *ignore_if_exists {
                        continue;
                    }
                    if !overwrite {
                        return Err(format!("{} exists already.", to.display()));
                    }
                }
                if let Some(parent) = to.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::rename(&from, &to).map_err(|e| e.to_string())?;
            }
            Operation::Delete {
                path,
                recursive,
                ignore_if_not_exists,
            } => {
                let path = own(root, path)?;
                if !path.exists() {
                    if *ignore_if_not_exists {
                        continue;
                    }
                    return Err(format!("{} does not exist.", path.display()));
                }
                if path.is_dir() && !recursive && fs::read_dir(&path).map(|mut d| d.next().is_some()).unwrap_or(true) {
                    return Err(format!("{} is a folder that is not empty.", path.display()));
                }
                // To the Trash, as the explorer deletes: a server's mistake can be undone.
                let output = crate::file_ops::trash()
                    .arg(&path)
                    .output()
                    .map_err(|e| e.to_string())?;
                if !output.status.success() {
                    return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
                }
            }
        }
    }
    Ok(())
}

/// A language server's edit to files the editor does not hold.
#[tauri::command]
pub fn lsp_apply_edit(store: State<'_, Store>, project_id: String, operations: Vec<Operation>) -> Result<()> {
    let root = root(&store, &project_id)?;
    apply(&root, &operations)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(sl: usize, sc: usize, el: usize, ec: usize, text: &str) -> TextEdit {
        TextEdit {
            range: Range {
                start: Position {
                    line: sl,
                    character: sc,
                },
                end: Position {
                    line: el,
                    character: ec,
                },
            },
            new_text: text.into(),
        }
    }

    #[test]
    fn positions_count_utf16() {
        let text = "a😀b\nsecond\n";
        // The emoji is two UTF-16 units, four bytes.
        assert_eq!(offset(text, Position { line: 0, character: 3 }), 5);
        assert_eq!(offset(text, Position { line: 1, character: 2 }), 9);
        // Past the line's end: the line's end; past the last line: the end.
        assert_eq!(offset(text, Position { line: 0, character: 99 }), 6);
        assert_eq!(offset(text, Position { line: 9, character: 0 }), text.len());
    }

    #[test]
    fn edits_apply_against_the_original_text() {
        let text = "import { b } from './b';\nconst x = 1;\n";
        let edits = [
            edit(1, 6, 1, 7, "y"),
            edit(0, 0, 0, 0, "import { a } from './a';\n"),
            edit(0, 0, 0, 0, "// header\n"),
        ];
        assert_eq!(
            apply_text_edits(text, &edits).unwrap(),
            "import { a } from './a';\n// header\nimport { b } from './b';\nconst y = 1;\n"
        );
        assert!(apply_text_edits("abcdef", &[edit(0, 0, 0, 3, "x"), edit(0, 2, 0, 4, "y")]).is_err());
    }

    #[test]
    fn applies_an_edit_across_files() {
        let root = std::env::temp_dir().join(format!("ava-edit-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.ts"), "export const a = 1;\n").unwrap();
        fs::write(root.join("src/b.ts"), "import { a } from './a';\nconsole.log(a);\n").unwrap();
        let path = |p: &str| root.join(p).to_string_lossy().into_owned();
        let ops = vec![
            Operation::Edit {
                path: path("src/a.ts"),
                edits: vec![edit(0, 13, 0, 14, "total")],
            },
            Operation::Edit {
                path: path("src/b.ts"),
                edits: vec![edit(0, 9, 0, 10, "total"), edit(1, 12, 1, 13, "total")],
            },
            Operation::Create {
                path: path("src/new/c.ts"),
                overwrite: false,
                ignore_if_exists: true,
            },
            Operation::Rename {
                from: path("src/a.ts"),
                to: path("src/total.ts"),
                overwrite: false,
                ignore_if_exists: false,
            },
        ];
        apply(&root, &ops).unwrap();
        assert_eq!(
            fs::read_to_string(root.join("src/total.ts")).unwrap(),
            "export const total = 1;\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("src/b.ts")).unwrap(),
            "import { total } from './a';\nconsole.log(total);\n"
        );
        assert!(root.join("src/new/c.ts").is_file());
        assert!(!root.join("src/a.ts").exists());

        // Outside the folder: nothing is touched, not even the steps before.
        let outside = vec![
            Operation::Edit {
                path: path("src/b.ts"),
                edits: vec![edit(0, 0, 0, 0, "x")],
            },
            Operation::Edit {
                path: "/etc/hosts".into(),
                edits: vec![edit(0, 0, 0, 0, "x")],
            },
        ];
        assert!(apply(&root, &outside).is_err());
        assert!(fs::read_to_string(root.join("src/b.ts")).unwrap().starts_with("import"));
        let escape = vec![Operation::Create {
            path: path("src/../../escape.ts"),
            overwrite: true,
            ignore_if_exists: false,
        }];
        assert!(apply(&root, &escape).is_err());
        fs::remove_dir_all(&root).unwrap();
    }
}
