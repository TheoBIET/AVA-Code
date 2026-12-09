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

/// Copies or moves `paths` into `dir`; a name already taken gets ` copy`.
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

/// Moves files to the Trash, with macOS's own `trash`.
#[tauri::command]
pub fn trash_entries(store: State<'_, Store>, project_id: String, paths: Vec<String>) -> Result<()> {
    let root = root(&store, &project_id)?;
    let targets = paths.iter().map(|p| inside(&root, p)).collect::<Result<Vec<_>>>()?;
    if targets.iter().any(|t| t == &root) {
        return Err("The project's folder itself cannot be deleted here.".into());
    }
    let output = Command::new("/usr/bin/trash")
        .args(&targets)
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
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
    fn rejects_bad_names() {
        assert!(checked_name("../x").is_err());
        assert!(checked_name("..").is_err());
        assert!(checked_name("ok.md").is_ok());
    }
}
