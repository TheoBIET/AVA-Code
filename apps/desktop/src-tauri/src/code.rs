//! The Code tab: reading and saving a file of the project's folder, listing its files for quick open, and searching
//! them, as VS Code does. Git decides what counts (tracked and untracked files, not ignored ones).

use crate::wsl::Command;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// Larger files are not opened. Over 4 MB the editor shows plain text: no colours, language server or ghost text
/// (`lib/largeFile.ts`).
const MAX_SIZE: u64 = 50 * 1024 * 1024;
/// Search leaves out files over twice this.
const MAX_SEARCHED: u64 = 4 * 1024 * 1024;
/// Search stops after this many matching lines.
const MAX_HITS: usize = 2000;
/// Quick open lists at most this many files.
const MAX_FILES: usize = 50_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    /// `None` for a binary or too large file.
    pub text: Option<String>,
    pub size: u64,
    pub binary: bool,
    pub too_large: bool,
    /// How the text is stored, kept when it is saved: `None` for a binary or too large file.
    pub encoding: Option<Encoding>,
    pub eol: Option<Eol>,
    /// Its size and when it was last written, to ask for it again only if it moved.
    pub stamp: String,
}

/// A file's encoding. A file that is not UTF-8 nor UTF-16 reads as ISO-8859-1, which maps every byte to a character
/// and back: saving it changes only what was edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16le,
    Utf16be,
    Latin1,
}

/// A file's line endings: the text the editor gets always has `\n`, the file gets them back on save.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
}

/// The text of a file's bytes and its encoding; `None` for a binary file.
fn decode(bytes: &[u8]) -> Option<(String, Encoding)> {
    let utf16 = |rest: &[u8], little: bool| -> Option<String> {
        let (pairs, []) = rest.as_chunks::<2>() else {
            return None;
        };
        let units = pairs.iter().map(|&pair| {
            if little {
                u16::from_le_bytes(pair)
            } else {
                u16::from_be_bytes(pair)
            }
        });
        char::decode_utf16(units)
            .collect::<std::result::Result<String, _>>()
            .ok()
    };
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(text) = std::str::from_utf8(rest) {
            return Some((text.to_owned(), Encoding::Utf8Bom));
        }
    } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true).map(|text| (text, Encoding::Utf16le));
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false).map(|text| (text, Encoding::Utf16be));
    }
    if bytes.iter().take(8000).any(|&b| b == 0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some((text.to_owned(), Encoding::Utf8)),
        Err(_) => Some((bytes.iter().map(|&b| char::from(b)).collect(), Encoding::Latin1)),
    }
}

fn encode(text: &str, encoding: Encoding) -> Result<Vec<u8>> {
    Ok(match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [&[0xEF, 0xBB, 0xBF][..], text.as_bytes()].concat(),
        Encoding::Utf16le => [0xFF, 0xFE]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect(),
        Encoding::Utf16be => [0xFE, 0xFF]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
            .collect(),
        Encoding::Latin1 => text
            .chars()
            .map(|c| {
                u8::try_from(u32::from(c))
                    .map_err(|_| format!("“{c}” does not exist in ISO-8859-1: save the file as UTF-8."))
            })
            .collect::<Result<Vec<u8>>>()?,
    })
}

/// The text with `\n` only, and the endings most of its lines had.
fn split_eol(text: &str) -> (String, Eol) {
    let crlf = text.matches("\r\n").count();
    let lf = text.matches('\n').count();
    if crlf > 0 && crlf * 2 >= lf {
        (text.replace("\r\n", "\n"), Eol::Crlf)
    } else {
        (text.to_owned(), Eol::Lf)
    }
}

fn join_eol(text: &str, eol: Eol) -> String {
    let lf = text.replace("\r\n", "\n");
    match eol {
        Eol::Lf => lf,
        Eol::Crlf => lf.replace('\n', "\r\n"),
    }
}

/// A file's text; `None` when it is still the one the editor has (`known`, its stamp): the open files are read again
/// each time AVA comes back to the front, and 30 MB are not sent for nothing.
#[tauri::command]
pub async fn read_file(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    known: Option<String>,
) -> Result<Option<FileContent>> {
    let file = inside(&root(&store, &project_id)?, &path)?;
    crate::github::blocking(move || {
        if known.is_some_and(|known| fs::metadata(&file).is_ok_and(|meta| stamp(&meta) == known)) {
            return Ok(None);
        }
        read_content(&file, &path).map(Some)
    })
    .await
}

fn stamp(meta: &fs::Metadata) -> String {
    let modified = meta
        .modified()
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .unwrap_or_default();
    format!("{}-{}", modified.as_nanos(), meta.len())
}

/// A file's text as the editor takes it, or why it has none (binary, too large); `path` names it in errors.
pub(crate) fn read_content(file: &Path, path: &str) -> Result<FileContent> {
    // Before the text: a write in between shows as a change, never as nothing new.
    let meta = fs::metadata(file).map_err(|e| format!("Could not read {path}: {e}"))?;
    let (size, stamp) = (meta.len(), stamp(&meta));
    if size > MAX_SIZE {
        return Ok(FileContent {
            text: None,
            size,
            binary: false,
            too_large: true,
            encoding: None,
            eol: None,
            stamp,
        });
    }
    let bytes = fs::read(file).map_err(|e| format!("Could not read {path}: {e}"))?;
    Ok(match decode(&bytes) {
        Some((text, encoding)) => {
            let (text, eol) = split_eol(&text);
            FileContent {
                text: Some(text),
                size,
                binary: false,
                too_large: false,
                encoding: Some(encoding),
                eol: Some(eol),
                stamp,
            }
        }
        None => FileContent {
            text: None,
            size,
            binary: true,
            too_large: false,
            encoding: None,
            eol: None,
            stamp,
        },
    })
}

/// An image of the project's folder as a `data:` URL, for the Markdown preview.
#[tauri::command]
pub async fn read_image(store: State<'_, Store>, project_id: String, path: String) -> Result<String> {
    use base64::Engine;
    let file = inside(&root(&store, &project_id)?, &path)?;
    crate::github::blocking(move || {
        let size = fs::metadata(&file)
            .map_err(|e| format!("Could not read {path}: {e}"))?
            .len();
        if size > 2 * MAX_SEARCHED {
            return Err(format!("{path} is too large to show."));
        }
        let bytes = fs::read(&file).map_err(|e| format!("Could not read {path}: {e}"))?;
        let mime = crate::website::sniff(&bytes).ok_or_else(|| format!("{path} is not an image."))?;
        Ok(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))
    })
    .await
}

/// Saves the file, which must already exist (the explorer creates nothing), and returns its new stamp.
#[tauri::command]
pub async fn write_file(
    store: State<'_, Store>,
    project_id: String,
    path: String,
    text: String,
    encoding: Option<Encoding>,
    eol: Option<Eol>,
) -> Result<String> {
    let file = inside(&root(&store, &project_id)?, &path)?;
    if !file.is_file() {
        return Err(format!("{path} does not exist anymore."));
    }
    // What the file holds now decides, unless the editor asks for other endings or another encoding.
    let (kept_encoding, kept_eol) = fs::read(&file)
        .ok()
        .and_then(|bytes| decode(&bytes))
        .map_or((Encoding::Utf8, Eol::Lf), |(old, encoding)| {
            (encoding, split_eol(&old).1)
        });
    let bytes = encode(
        &join_eol(&text, eol.unwrap_or(kept_eol)),
        encoding.unwrap_or(kept_encoding),
    )?;
    fs::write(&file, bytes).map_err(|e| format!("Could not save {path}: {e}"))?;
    Ok(fs::metadata(&file).map(|meta| stamp(&meta)).unwrap_or_default())
}

/// Every file git would show, tracked or new, relative to the folder; outside a repository, a walk that skips the
/// usual heavy folders.
#[tauri::command]
pub async fn list_files(store: State<'_, Store>, project_id: String) -> Result<Vec<String>> {
    let root = root(&store, &project_id)?;
    crate::github::blocking(move || {
        let output = git(&root)
            .args(["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
            .output();
        if let Some(output) = output.ok().filter(|o| o.status.success()) {
            let mut files: Vec<String> = String::from_utf8_lossy(&output.stdout)
                .split('\0')
                .filter(|p| !p.is_empty())
                .take(MAX_FILES)
                .map(str::to_owned)
                .collect();
            files.sort();
            files.dedup();
            return Ok(files);
        }
        let mut files = Vec::new();
        walk(&root, &root, &mut files);
        files.sort();
        Ok(files)
    })
    .await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    query: String,
    #[serde(default)]
    case_sensitive: bool,
    #[serde(default)]
    whole_word: bool,
    #[serde(default)]
    regex: bool,
    /// Glob patterns the files must match, such as `src/**` or `*.ts`; empty for all.
    #[serde(default)]
    include: Vec<String>,
    /// Glob patterns of files left out (and `search.exclude`).
    #[serde(default)]
    exclude: Vec<String>,
    /// Only these files (the open editors), when given.
    #[serde(default)]
    only: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    /// From 1.
    pub line: u32,
    /// From 1, in characters.
    pub column: u32,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<SearchHit>,
    /// More lines matched than were returned.
    pub truncated: bool,
}

/// Searches the files' text with `git grep` (tracked and new files, ignored ones left out), like VS Code's search.
#[tauri::command]
pub async fn search_text(store: State<'_, Store>, project_id: String, options: SearchOptions) -> Result<SearchResult> {
    let root = root(&store, &project_id)?;
    if options.query.is_empty() {
        return Ok(SearchResult {
            hits: Vec::new(),
            truncated: false,
        });
    }
    crate::github::blocking(move || {
        let repository = git(&root)
            .args(["rev-parse", "--is-inside-work-tree"])
            .output()
            .is_ok_and(|o| o.status.success());
        let mut command = git(&root);
        command.args(["grep", "-n", "--column", "-I", "--no-color", "--full-name"]);
        command.arg(if repository { "--untracked" } else { "--no-index" });
        if !options.case_sensitive {
            command.arg("-i");
        }
        if options.whole_word {
            command.arg("-w");
        }
        // Perl-compatible: the same expressions as the editor's JavaScript (`\d`, lookarounds).
        command.arg(if options.regex { "-P" } else { "-F" });
        command.arg("-e").arg(&options.query).arg("--");
        if let Some(only) = &options.only {
            if only.is_empty() {
                return Ok(SearchResult {
                    hits: Vec::new(),
                    truncated: false,
                });
            }
            for path in only {
                command.arg(format!(":(literal){path}"));
            }
        }
        for pattern in options.include.iter().filter(|p| !p.trim().is_empty()) {
            command.arg(pathspec(pattern.trim()));
        }
        let excluded: Vec<&String> = options.exclude.iter().filter(|p| !p.trim().is_empty()).collect();
        if !excluded.is_empty() && options.include.iter().all(|p| p.trim().is_empty()) && options.only.is_none() {
            // An exclude alone leaves nothing to search in: everything is included first.
            command.arg(":(glob)**");
        }
        for pattern in excluded {
            command.arg(pathspec(pattern.trim()).replacen(":(glob)", ":(exclude,glob)", 1));
        }
        let output = command.output().map_err(|e| format!("git did not run: {e}"))?;
        // 1 means no match.
        if !output.status.success() && output.status.code() != Some(1) {
            let message = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(if message.is_empty() {
                "The search failed.".to_owned()
            } else {
                message
            });
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let mut hits = Vec::new();
        let mut truncated = false;
        for line in text.lines() {
            if hits.len() == MAX_HITS {
                truncated = true;
                break;
            }
            if let Some(hit) = parse_hit(line) {
                hits.push(hit);
            }
        }
        Ok(SearchResult { hits, truncated })
    })
    .await
}

/// `path:line:column:text`.
fn parse_hit(line: &str) -> Option<SearchHit> {
    let mut parts = line.splitn(4, ':');
    let path = parts.next()?.to_owned();
    let line_number = parts.next()?.parse().ok()?;
    let column_bytes: usize = parts.next()?.parse().ok()?;
    let text = parts.next()?;
    // git counts bytes from 1; the editor counts characters.
    let column = text
        .char_indices()
        .take_while(|(i, _)| *i < column_bytes.saturating_sub(1))
        .count() as u32
        + 1;
    Some(SearchHit {
        path,
        line: line_number,
        column,
        text: text.chars().take(400).collect(),
    })
}

/// A glob as VS Code reads it: `*.ts` anywhere, `src/` below src.
fn pathspec(glob: &str) -> String {
    let glob = glob.trim_start_matches("./");
    if glob.ends_with('/') {
        format!(":(glob){glob}**")
    } else if glob.contains('/') {
        format!(":(glob){glob}")
    } else {
        format!(":(glob)**/{glob}")
    }
}

fn git(root: &Path) -> Command {
    let program = crate::agents::find_program("git").unwrap_or_else(|| "/usr/bin/git".into());
    let mut command = Command::new(program);
    command.arg("-C").arg(root);
    command
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if out.len() >= MAX_FILES {
            return;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if !matches!(
                name.as_str(),
                ".git" | "node_modules" | "target" | "dist" | "build" | ".next"
            ) {
                walk(root, &path, out);
            }
        } else if let Ok(relative) = path.strip_prefix(root) {
            out.push(relative.to_string_lossy().into_owned());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_line_endings_and_encodings() {
        let (text, eol) = split_eol("a\r\nb\r\nc\n");
        assert_eq!((text.as_str(), eol), ("a\nb\nc\n", Eol::Crlf));
        assert_eq!(join_eol("a\nb\n", Eol::Crlf), "a\r\nb\r\n");
        assert_eq!(split_eol("a\nb\n").1, Eol::Lf);

        // Not UTF-8 (ISO-8859-1 “é”, Windows-1252 “€”): every byte comes back as it was.
        let latin = b"caf\xe9 \x80 ok".to_vec();
        let (text, encoding) = decode(&latin).unwrap();
        assert_eq!(encoding, Encoding::Latin1);
        assert_eq!(encode(&text, encoding).unwrap(), latin);
        assert!(encode("→", Encoding::Latin1).is_err());

        for encoding in [Encoding::Utf8, Encoding::Utf8Bom, Encoding::Utf16le, Encoding::Utf16be] {
            let bytes = encode("héllo ✨\n", encoding).unwrap();
            assert_eq!(decode(&bytes), Some(("héllo ✨\n".to_owned(), encoding)));
        }
        assert_eq!(decode(b"\x00\x01binary"), None);
    }

    #[test]
    fn a_file_has_the_same_stamp_until_it_is_written() {
        let file = std::env::temp_dir().join(format!("ava-code-{}.txt", uuid::Uuid::new_v4()));
        fs::write(&file, "one").unwrap();
        let first = read_content(&file, "a").unwrap().stamp;
        assert_eq!(read_content(&file, "a").unwrap().stamp, first);
        fs::write(&file, "three").unwrap();
        assert_ne!(read_content(&file, "a").unwrap().stamp, first);
        fs::remove_file(&file).unwrap();
    }

    #[test]
    fn reads_git_grep_lines() {
        let hit = parse_hit("src/é.ts:12:9:const é = find(x);").unwrap();
        assert_eq!(hit.path, "src/é.ts");
        assert_eq!(hit.line, 12);
        // `find` starts at byte 9 but character 8: `é` takes two bytes.
        assert_eq!(hit.column, 8);
        assert_eq!(hit.text, "const é = find(x);");
        assert!(parse_hit("binary file matches").is_none());
    }

    #[test]
    fn reads_globs_like_vscode() {
        assert_eq!(pathspec("*.ts"), ":(glob)**/*.ts");
        assert_eq!(pathspec("src/"), ":(glob)src/**");
        assert_eq!(pathspec("./src/**/*.rs"), ":(glob)src/**/*.rs");
    }
}
