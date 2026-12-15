//! Staging or unstaging part of a file, as VS Code's "Stage selected ranges": the editor sends the changes picked (a
//! hunk from the gutter, the lines selected in a diff), a patch is built from them and `git apply --cached` puts it in
//! the index. The working tree is never touched.

use crate::wsl::Command;
use std::io::Write;
use std::path::Path;
use std::process::Stdio;

use serde::Deserialize;
use tauri::State;

use crate::agents;
use crate::files::{inside, root};
use crate::scm::{git, locate};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Lines of context around each change, as `git diff` writes them.
const CONTEXT: usize = 3;

/// One change between two texts, by lines from 0 (the end excluded), as the editor's diff found it. A text's lines are
/// what lies between its `\n`: "a\nb\n" is `a`, `b` and an empty last one.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LineChange {
    /// The lines of the old text it replaces.
    pub old_from: usize,
    pub old_to: usize,
    /// The lines of the new text it puts there.
    pub new_from: usize,
    pub new_to: usize,
}

/// A text's lines: the pieces between its `\n` (a `\r` before one stays on its line).
struct Lines<'a> {
    parts: Vec<&'a str>,
}

impl<'a> Lines<'a> {
    fn of(text: &'a str) -> Self {
        Lines {
            parts: text.split('\n').collect(),
        }
    }

    fn len(&self) -> usize {
        self.parts.len()
    }

    /// The line as a patch writes it, and whether a line break ends it; None for the empty piece after a final `\n`,
    /// which is no line at all.
    fn line(&self, at: usize) -> Option<(&'a str, bool)> {
        let last = at + 1 == self.parts.len();
        let text = self.parts[at];
        (!(last && text.is_empty())).then_some((text, !last))
    }
}

/// Appends one line of a hunk; true when it was a line (the empty piece after a final `\n` is not). `crlf` ends a line
/// with `\r\n` when it does not carry its own `\r` (added lines from the editor, whose text has bare `\n`).
fn push(out: &mut String, sign: char, line: Option<(&str, bool)>, crlf: bool) -> bool {
    let Some((text, newline)) = line else {
        return false;
    };
    out.push(sign);
    out.push_str(text);
    if newline {
        if crlf && !text.ends_with('\r') {
            out.push('\r');
        }
        out.push('\n');
    } else {
        out.push_str("\n\\ No newline at end of file\n");
    }
    true
}

/// `"a/path"` as git writes a name with odd characters in a patch header (C-style quotes); plain otherwise.
fn quoted(prefix: &str, path: &str) -> String {
    let name = format!("{prefix}{path}");
    if !name.contains([' ', '"', '\\', '\t', '\n']) {
        return name;
    }
    let mut out = String::from("\"");
    for c in name.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Changes in order, each inside its texts, none overlapping; a change at the end of either text takes the line before
/// it too, so that a last line gaining or losing its line break is written as git expects; touching ones joined.
fn normalize(old: &Lines, new: &Lines, changes: &[LineChange]) -> Result<Vec<LineChange>> {
    let mut sorted = changes.to_vec();
    sorted.sort_by_key(|c| (c.old_from, c.new_from));
    let mut out: Vec<LineChange> = Vec::new();
    for mut c in sorted {
        if c.old_from > c.old_to || c.new_from > c.new_to || c.old_to > old.len() || c.new_to > new.len() {
            return Err("The change is outside the file: read it again and retry.".into());
        }
        if c.old_from == c.old_to && c.new_from == c.new_to {
            continue;
        }
        let at_end = c.old_to == old.len() || c.new_to == new.len();
        if at_end && c.old_from > 0 && c.new_from > 0 {
            c.old_from -= 1;
            c.new_from -= 1;
        }
        if let Some(prev) = out.last_mut() {
            if c.old_from < prev.old_to || c.new_from < prev.new_to {
                if c.old_from + 1 == prev.old_to && c.new_from + 1 == prev.new_to {
                    // Only the line taken for the end overlaps: one change.
                    prev.old_to = c.old_to;
                    prev.new_to = c.new_to;
                    continue;
                }
                return Err("The changes overlap: read the file again and retry.".into());
            }
            if c.old_from == prev.old_to && c.new_from == prev.new_to {
                prev.old_to = c.old_to;
                prev.new_to = c.new_to;
                continue;
            }
        }
        out.push(c);
    }
    Ok(out)
}

/// The patch that applies `changes` (and nothing else) to `old`, the lines they bring taken from `new`; None when
/// there is nothing to apply. Lines of `old` are written as they are (a CRLF file keeps its `\r`); added lines end
/// with `\r\n` when `old` uses them.
pub fn build_patch(path: &str, old: &str, new: &str, changes: &[LineChange]) -> Result<Option<String>> {
    let (o, n) = (Lines::of(old), Lines::of(new));
    let changes = normalize(&o, &n, changes)?;
    if changes.is_empty() {
        return Ok(None);
    }
    let crlf = old.contains("\r\n");
    let mut patch = format!(
        "diff --git {} {}\n--- {}\n+++ {}\n",
        quoted("a/", path),
        quoted("b/", path),
        quoted("a/", path),
        quoted("b/", path)
    );
    // Lines the patch adds less the ones it removes so far: where the next hunk starts in the result.
    let mut delta: isize = 0;
    let mut i = 0;
    while i < changes.len() {
        // The changes whose context touches: one hunk.
        let mut j = i + 1;
        while j < changes.len() && changes[j].old_from <= changes[j - 1].old_to + 2 * CONTEXT {
            j += 1;
        }
        let group = &changes[i..j];
        let start = group[0].old_from.saturating_sub(CONTEXT);
        let end = (group[group.len() - 1].old_to + CONTEXT).min(o.len());
        let (mut body, mut old_count, mut new_count) = (String::new(), 0usize, 0usize);
        let mut at = start;
        for c in group {
            for k in at..c.old_from {
                if push(&mut body, ' ', o.line(k), false) {
                    old_count += 1;
                    new_count += 1;
                }
            }
            for k in c.old_from..c.old_to {
                if push(&mut body, '-', o.line(k), false) {
                    old_count += 1;
                }
            }
            for k in c.new_from..c.new_to {
                if push(&mut body, '+', n.line(k), crlf) {
                    new_count += 1;
                }
            }
            at = c.old_to;
        }
        for k in at..end {
            if push(&mut body, ' ', o.line(k), false) {
                old_count += 1;
                new_count += 1;
            }
        }
        // A side with no lines names the line before it (0 at the top), as git does.
        let old_start = if old_count == 0 { start } else { start + 1 };
        let new_at = (start as isize + delta).max(0) as usize;
        let new_start = if new_count == 0 { new_at } else { new_at + 1 };
        patch.push_str(&format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@\n"));
        patch.push_str(&body);
        delta += new_count as isize - old_count as isize;
        i = j;
    }
    Ok(Some(patch))
}

/// Runs `git apply --cached` with the patch on its input.
fn apply_cached(root: &Path, patch: &str) -> Result<()> {
    let program = agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let mut child = Command::new(program)
        .arg("-C")
        .arg(root)
        .args(["apply", "--cached", "--whitespace=nowarn", "-"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git did not run: {e}"))?;
    child
        .stdin
        .take()
        .ok_or("git did not take the patch")?
        .write_all(patch.as_bytes())
        .map_err(|e| e.to_string())?;
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

/// Stages part of a file: the `changes` between its staged text and `text` (the editor's, unsaved edits included; the
/// file on disk without), or unstages them with `unstage` (then `changes` go from the text at HEAD to the staged one).
pub fn stage_changes(
    root: &Path,
    path: &str,
    changes: &[LineChange],
    text: Option<String>,
    unstage: bool,
) -> Result<()> {
    let staged_spec = format!(":{path}");
    let (old, new, changes) = if unstage {
        let index = git(root, &["show", &staged_spec])?;
        let head = git(root, &["show", &format!("HEAD:{path}")]).unwrap_or_default();
        let swapped: Vec<LineChange> = changes
            .iter()
            .map(|c| LineChange {
                old_from: c.new_from,
                old_to: c.new_to,
                new_from: c.old_from,
                new_to: c.old_to,
            })
            .collect();
        (index, head, swapped)
    } else {
        let index = match git(root, &["show", &staged_spec]) {
            Ok(index) => index,
            Err(_) => {
                // A file git does not track yet: an empty entry first, its lines then staged into it.
                git(root, &["add", "-N", "--", path])?;
                String::new()
            }
        };
        let new = match text {
            Some(text) => text,
            None => std::fs::read_to_string(root.join(path)).map_err(|e| e.to_string())?,
        };
        (index, new, changes.to_vec())
    };
    match build_patch(path, &old, &new, &changes)? {
        Some(patch) => apply_cached(root, &patch),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn scm_stage_changes(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    changes: Vec<LineChange>,
    text: Option<String>,
    unstage: bool,
) -> Result<()> {
    let root = root(&store, &project_id)?;
    inside(&root, &path)?;
    let (root, path) = locate(&root, &path);
    crate::github::blocking(move || stage_changes(&root, &path, &changes, text, unstage)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn change(old_from: usize, old_to: usize, new_from: usize, new_to: usize) -> LineChange {
        LineChange {
            old_from,
            old_to,
            new_from,
            new_to,
        }
    }

    #[test]
    fn builds_a_hunk_with_context() {
        let old = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
        let new = "1\n2\n3\n4\nfive\n6\n7\n8\n9\n";
        let patch = build_patch("a.txt", old, new, &[change(4, 5, 4, 5)]).unwrap().unwrap();
        assert_eq!(
            patch,
            "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -2,7 +2,7 @@\n 2\n 3\n 4\n-5\n+five\n 6\n 7\n 8\n"
        );
    }

    #[test]
    fn applies_only_the_picked_change_and_shifts_the_next_hunks() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";
        // Two lines added at the top, one line changed far below: only the second is picked.
        let new = "x\ny\na\nb\nc\nd\ne\nf\ng\nh\ni\nJ\nk\nl\n";
        let patch = build_patch("f", old, new, &[change(9, 10, 11, 12)]).unwrap().unwrap();
        assert!(
            patch.ends_with("@@ -7,6 +7,6 @@\n g\n h\n i\n-j\n+J\n k\n l\n"),
            "{patch}"
        );
        // Both: the second hunk's new side moves down by two.
        let patch = build_patch("f", old, new, &[change(0, 0, 0, 2), change(9, 10, 11, 12)])
            .unwrap()
            .unwrap();
        assert!(patch.contains("@@ -1,3 +1,5 @@\n+x\n+y\n a\n b\n c\n"), "{patch}");
        assert!(patch.contains("@@ -7,6 +9,6 @@\n"), "{patch}");
    }

    #[test]
    fn writes_a_missing_final_line_break() {
        // A line added after a last line that had no line break: that line gains one.
        let patch = build_patch("f", "a\nb", "a\nb\nc", &[change(2, 2, 2, 3)])
            .unwrap()
            .unwrap();
        assert!(
            patch.ends_with(
                "@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n\\ No newline at end of file\n"
            ),
            "{patch}"
        );
        // The final line break removed.
        let patch = build_patch("f", "a\nb\n", "a\nb", &[change(2, 3, 2, 2)])
            .unwrap()
            .unwrap();
        assert!(
            patch.ends_with("@@ -1,2 +1,2 @@\n a\n-b\n+b\n\\ No newline at end of file\n"),
            "{patch}"
        );
        // A line changed in the middle of a file without a final line break: the last line is context, marked.
        let patch = build_patch("f", "a\nb\nc", "a\nB\nc", &[change(1, 2, 1, 2)])
            .unwrap()
            .unwrap();
        assert!(
            patch.ends_with(" a\n-b\n+B\n c\n\\ No newline at end of file\n"),
            "{patch}"
        );
    }

    #[test]
    fn keeps_crlf_line_endings() {
        let old = "a\r\nb\r\nc\r\n";
        // The editor's text has bare line breaks.
        let new = "a\nB\nc\n";
        let patch = build_patch("w.txt", old, new, &[change(1, 2, 1, 2)]).unwrap().unwrap();
        assert!(
            patch.ends_with("@@ -1,3 +1,3 @@\n a\r\n-b\r\n+B\r\n c\r\n"),
            "{patch:?}"
        );
    }

    #[test]
    fn quotes_odd_names_and_refuses_bad_ranges() {
        let patch = build_patch("my file.txt", "a\n", "b\n", &[change(0, 1, 0, 1)])
            .unwrap()
            .unwrap();
        assert!(
            patch.starts_with("diff --git \"a/my file.txt\" \"b/my file.txt\"\n"),
            "{patch}"
        );
        assert!(build_patch("f", "a\n", "b\n", &[change(0, 9, 0, 1)]).is_err());
        assert_eq!(build_patch("f", "a\n", "a\n", &[change(1, 1, 1, 1)]).unwrap(), None);
    }

    /// A repository in a temporary folder, with `file` committed as `text`.
    fn repo(file: &str, text: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("ava-hunks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]).unwrap();
        git(&dir, &["config", "user.email", "t@example.com"]).unwrap();
        git(&dir, &["config", "user.name", "T"]).unwrap();
        git(&dir, &["config", "core.autocrlf", "false"]).unwrap();
        std::fs::write(dir.join(file), text).unwrap();
        git(&dir, &["add", "."]).unwrap();
        git(&dir, &["commit", "-q", "-m", "first"]).unwrap();
        dir
    }

    #[test]
    fn stages_and_unstages_part_of_a_file_in_a_real_repository() {
        let dir = repo("f.txt", "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n");
        std::fs::write(dir.join("f.txt"), "A\nb\nc\nd\ne\nf\ng\nh\ni\nJ\nk").unwrap();
        // The last change (j → J, k added without a final line break) only.
        stage_changes(&dir, "f.txt", &[change(9, 11, 9, 11)], None, false).unwrap();
        assert_eq!(
            git(&dir, &["show", ":f.txt"]).unwrap(),
            "a\nb\nc\nd\ne\nf\ng\nh\ni\nJ\nk"
        );
        // The first, from the editor's text (unsaved: "A!").
        let text = "A!\nb\nc\nd\ne\nf\ng\nh\ni\nJ\nk".to_owned();
        stage_changes(&dir, "f.txt", &[change(0, 1, 0, 1)], Some(text), false).unwrap();
        assert!(git(&dir, &["show", ":f.txt"]).unwrap().starts_with("A!\nb\n"));
        // Unstaged again: HEAD → index changes, the first one only.
        stage_changes(&dir, "f.txt", &[change(0, 1, 0, 1)], None, true).unwrap();
        assert_eq!(
            git(&dir, &["show", ":f.txt"]).unwrap(),
            "a\nb\nc\nd\ne\nf\ng\nh\ni\nJ\nk"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stages_into_a_crlf_file_and_a_new_one() {
        let dir = repo("w.txt", "one\r\ntwo\r\nthree\r\n");
        std::fs::write(dir.join("w.txt"), "one\r\n2\r\nthree\r\nfour\r\n").unwrap();
        stage_changes(
            &dir,
            "w.txt",
            &[change(1, 2, 1, 2)],
            Some("one\n2\nthree\nfour\n".into()),
            false,
        )
        .unwrap();
        assert_eq!(git(&dir, &["show", ":w.txt"]).unwrap(), "one\r\n2\r\nthree\r\n");
        // A new file: its first line only.
        std::fs::write(dir.join("new.md"), "# Title\n\nBody\n").unwrap();
        stage_changes(&dir, "new.md", &[change(0, 1, 0, 1)], None, false).unwrap();
        assert_eq!(git(&dir, &["show", ":new.md"]).unwrap(), "# Title\n");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
