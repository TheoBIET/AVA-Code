//! Changing a project's files from the explorer: new files and folders, rename, duplicate, paste, and delete (to the
//! Trash, so it can be undone from Finder). Paths are relative to the project's folder and never leave it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::State;

use crate::files::{inside, root};
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

/// A name for one entry in a folder: no slashes, nothing hidden behind `..`.
fn checked_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err(format!("“{name}” is not a valid name."));
    }
    Ok(name)
}

/// `name copy.ext`, then `name copy 2.ext`… until one is free, as Finder does.
fn free_copy(dir: &Path, name: &str) -> PathBuf {
    let (stem, ext) = match name.rfind('.') {
        Some(at) if at > 0 => (&name[..at], &name[at..]),
        _ => (name, ""),
    };
    let mut n = 1;
    loop {
        let candidate = if n == 1 {
            format!("{stem} copy{ext}")
        } else {
            format!("{stem} copy {n}{ext}")
        };
        let path = dir.join(candidate);
        if !path.exists() {
            return path;
        }
        n += 1;
    }
}

fn copy_all(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_all(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        fs::copy(from, to).map(|_| ())
    }
}

/// Creates an empty file or a folder in `dir`; resolves to its path.
#[tauri::command]
pub fn create_entry(
    store: State<'_, Store>,
    project_id: String,
    dir: String,
    name: String,
    folder: bool,
) -> Result<String> {
    let root = root(&store, &project_id)?;
    let target = inside(&root, &dir)?.join(checked_name(&name)?);
    if target.exists() {
        return Err(format!("{name} already exists here."));
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if folder {
        fs::create_dir(&target).map_err(|e| e.to_string())?;
    } else {
        fs::File::create_new(&target).map_err(|e| e.to_string())?;
    }
    Ok(relative(&root, &target))
}

#[tauri::command]
pub fn rename_entry(store: State<'_, Store>, project_id: String, path: String, name: String) -> Result<String> {
    let root = root(&store, &project_id)?;
    let from = inside(&root, &path)?;
    let to = from.with_file_name(checked_name(&name)?);
    if to == from {
        return Ok(path);
    }
    // A change of case alone is the same file on macOS: rename it anyway.
    if to.exists() && !to.to_string_lossy().eq_ignore_ascii_case(&from.to_string_lossy()) {
        return Err(format!("{name} already exists here."));
    }
    fs::rename(&from, &to).map_err(|e| e.to_string())?;
    Ok(relative(&root, &to))
}

#[tauri::command]
pub fn duplicate_entry(store: State<'_, Store>, project_id: String, path: String) -> Result<String> {
    let root = root(&store, &project_id)?;
    let from = inside(&root, &path)?;
    let (Some(dir), Some(name)) = (from.parent(), from.file_name()) else {
        return Err("Nothing to duplicate.".into());
    };
    let to = free_copy(dir, &name.to_string_lossy());
    copy_all(&from, &to).map_err(|e| e.to_string())?;
    Ok(relative(&root, &to))
}

/// Copies or moves `paths` into `dir`; a name already taken gets ` copy`. Resolves to where each one went, in order
/// (a move into its own folder stays where it was).
#[tauri::command]
pub fn paste_entries(
    store: State<'_, Store>,
    project_id: String,
    paths: Vec<String>,
    dir: String,
    cut: bool,
) -> Result<Vec<String>> {
    let root = root(&store, &project_id)?;
    let dir = inside(&root, &dir)?;
    let mut out = vec![];
    for path in paths {
        let from = inside(&root, &path)?;
        let Some(name) = from.file_name() else { continue };
        if dir.starts_with(&from) {
            return Err(format!("{path} cannot go inside itself."));
        }
        let mut to = dir.join(name);
        if to == from && cut {
            out.push(path);
            continue;
        }
        if to.exists() {
            to = free_copy(&dir, &name.to_string_lossy());
        }
        if cut {
            fs::rename(&from, &to).map_err(|e| e.to_string())?;
        } else {
            copy_all(&from, &to).map_err(|e| e.to_string())?;
        }
        out.push(relative(&root, &to));
    }
    Ok(out)
}

/// Moves each `from` to exactly `to` (undoing a move or a rename); a `to` already taken stops it.
#[tauri::command]
pub fn move_entries(store: State<'_, Store>, project_id: String, moves: Vec<(String, String)>) -> Result<()> {
    let root = root(&store, &project_id)?;
    for (from, to) in moves {
        let (from, to) = (inside(&root, &from)?, inside(&root, &to)?);
        if from == to {
            continue;
        }
        if to.exists() && !to.to_string_lossy().eq_ignore_ascii_case(&from.to_string_lossy()) {
            return Err(format!("{} already exists.", relative(&root, &to)));
        }
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::rename(&from, &to).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A file dropped from Finder, written into `dir` (headers `x-project`, `x-dir`, `x-name`, URI-encoded; the body is
/// its bytes). A name already taken gets ` copy`. Resolves to its path.
#[tauri::command]
pub fn import_file(store: State<'_, Store>, request: tauri::ipc::Request<'_>) -> Result<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("No file was sent.".into());
    };
    let header = |name: &str| -> Result<String> {
        let value = request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        decode_uri(value)
    };
    let root = root(&store, &header("x-project")?)?;
    let dir = inside(&root, &header("x-dir")?)?;
    let name = header("x-name")?;
    let name = checked_name(&name)?;
    let mut target = dir.join(name);
    if target.exists() {
        target = free_copy(&dir, name);
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::write(&target, bytes).map_err(|e| e.to_string())?;
    Ok(relative(&root, &target))
}

/// A folder dropped from Finder: makes its empty top folder in `dir` (a name already taken gets ` copy`) and resolves
/// to its path. The webview has no path to copy from, so the UI then sends each file inside with `import_file`.
#[tauri::command]
pub fn import_folder(store: State<'_, Store>, project_id: String, dir: String, name: String) -> Result<String> {
    let root = root(&store, &project_id)?;
    let target = free_dir(&inside(&root, &dir)?, checked_name(&name)?)?;
    Ok(relative(&root, &target))
}

fn free_dir(dir: &Path, name: &str) -> Result<PathBuf> {
    let mut target = dir.join(name);
    if target.exists() {
        target = free_copy(dir, name);
    }
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    Ok(target)
}

/// `encodeURIComponent`, undone.
fn decode_uri(text: &str) -> Result<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3).ok_or("A broken header.")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

/// Moves files to the Trash, with macOS's own `trash`.
#[tauri::command]
pub fn trash_entries(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = root(&store, &project_id)?;
    let targets = paths.iter().map(|p| inside(&root, p)).collect::<Result<Vec<_>>>()?;
    if targets.iter().any(|t| t == &root) {
        return Err("The project's folder itself cannot be deleted here.".into());
    }
    let output = trash().args(&targets).output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

/// macOS's own `trash`; on Linux GLib's `gio trash`, the desktop's Trash too.
pub(crate) fn trash() -> Command {
    if cfg!(target_os = "macos") {
        Command::new("/usr/bin/trash")
    } else {
        let mut command = Command::new("gio");
        command.arg("trash");
        command
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_get_finder_names() {
        let dir = std::env::temp_dir().join(format!("ava-copy-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(free_copy(&dir, "a.ts").file_name().unwrap(), "a copy.ts");
        fs::write(dir.join("a copy.ts"), "").unwrap();
        assert_eq!(free_copy(&dir, "a.ts").file_name().unwrap(), "a copy 2.ts");
        assert_eq!(free_copy(&dir, ".env").file_name().unwrap(), ".env copy");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn dropped_folders_keep_free_names() {
        let dir = std::env::temp_dir().join(format!("ava-drop-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(free_dir(&dir, "assets").unwrap().file_name().unwrap(), "assets");
        assert_eq!(free_dir(&dir, "assets").unwrap().file_name().unwrap(), "assets copy");
        assert_eq!(free_dir(&dir, "assets").unwrap().file_name().unwrap(), "assets copy 2");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn decodes_uri_components() {
        assert_eq!(decode_uri("src%2Fna%C3%AFve%20file.ts").unwrap(), "src/naïve file.ts");
        assert!(decode_uri("bad%2").is_err());
    }

    #[test]
    fn rejects_bad_names() {
        assert!(checked_name("../x").is_err());
        assert!(checked_name("..").is_err());
        assert!(checked_name("ok.md").is_ok());
    }
}
