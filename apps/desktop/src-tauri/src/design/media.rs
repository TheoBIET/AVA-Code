//! The files beside the canvas: captures and thumbnails of frames (PNGs), image assets, and PNG exports. All of them
//! live below `.ava/design/` of the session's folder; the UI only ever names them by relative path.

use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use sha2::{Digest, Sha256};

use super::canvas::{ASSETS_DIR, CAPTURES_DIR};

type Result<T> = std::result::Result<T, String>;

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The largest image asset taken.
const MAX_ASSET: usize = 20 * 1024 * 1024;
/// The largest capture or thumbnail taken.
const MAX_CAPTURE: usize = 25 * 1024 * 1024;

/// `text` as a file name part: letters, digits, `-` and `_` only, at most 40 of them; `fallback` when nothing is left.
fn slug(text: &str, fallback: &str) -> String {
    let slug: String = text
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' })
        .take(40)
        .collect();
    let slug = slug.trim_matches('-');
    if slug.is_empty() {
        fallback.to_owned()
    } else {
        slug.to_owned()
    }
}

fn check_png(png: &[u8]) -> Result<()> {
    if png.starts_with(PNG_SIGNATURE) {
        Ok(())
    } else {
        Err("That is not a PNG image.".into())
    }
}

/// A capture or thumbnail the UI rendered: a PNG of at most 25 MB.
fn check_capture(png: &[u8]) -> Result<()> {
    check_png(png)?;
    if png.len() > MAX_CAPTURE {
        return Err("That capture is over 25 MB: capture a smaller part of the page.".into());
    }
    Ok(())
}

/// Writes a design file; `.ava/design/` is kept out of git first, so that a capture made before any canvas write is never
/// committed by an agent's `git add -A`.
fn put(root: &Path, dir: &str, name: &str, bytes: &[u8]) -> Result<String> {
    crate::isolation::exclude_entry(root, ".ava/design/");
    let folder = root.join(dir);
    std::fs::create_dir_all(&folder).map_err(|e| format!("Could not write {dir}: {e}"))?;
    std::fs::write(folder.join(name), bytes).map_err(|e| format!("Could not write {dir}/{name}: {e}"))?;
    Ok(format!("{dir}/{name}"))
}

/// Keeps a screenshot (`.ava/design/captures/<stem>-<8 hex>.png`) and gives its path below `root`.
pub fn save_capture(root: &Path, png: &[u8], stem: &str) -> Result<String> {
    check_capture(png)?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    put(
        root,
        CAPTURES_DIR,
        &format!("{}-{}.png", slug(stem, "capture"), &id[..8]),
        png,
    )
}

/// Keeps the thumbnail of a frame (`thumb-<frame id>.png`, replaced each time); it is never part of the canvas file.
pub fn save_thumbnail(root: &Path, frame_id: &str, png: &[u8]) -> Result<String> {
    check_capture(png)?;
    put(
        root,
        CAPTURES_DIR,
        &format!("thumb-{}.png", slug(frame_id, "frame")),
        png,
    )
}

/// The extension an image's bytes say it is: png, jpg, gif, webp by their magic bytes, svg by an `<svg` tag.
fn sniff(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(PNG_SIGNATURE) {
        Some("png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).to_lowercase();
        head.contains("<svg").then_some("svg")
    }
}

/// Keeps an image of the design (`.ava/design/assets/<sha256, 12 hex>.<ext>`): the same bytes are the same file.
pub fn save_asset(root: &Path, bytes: &[u8], _name: &str) -> Result<String> {
    if bytes.len() > MAX_ASSET {
        return Err("That image is over 20 MB.".into());
    }
    let ext = sniff(bytes).ok_or("That is not a png, jpeg, gif, webp or svg image.")?;
    let digest = Sha256::digest(bytes);
    let hex: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
    put(root, ASSETS_DIR, &format!("{hex}.{ext}"), bytes)
}

/// Keeps the image at `source` as an asset; only files below `home` are taken (the UI names a path, never reads it).
pub fn asset_from_path(root: &Path, source: &Path, home: &Path) -> Result<String> {
    if source.components().any(|c| c == Component::ParentDir) {
        return Err("That image is not in your home folder.".into());
    }
    let source = source
        .canonicalize()
        .map_err(|e| format!("Could not read the image: {e}"))?;
    let home = home.canonicalize().map_err(|e| format!("No home folder: {e}"))?;
    if !source.starts_with(&home) {
        return Err("That image is not in your home folder.".into());
    }
    let len = std::fs::metadata(&source).map_err(|e| e.to_string())?.len();
    if len > MAX_ASSET as u64 {
        return Err("That image is over 20 MB.".into());
    }
    let bytes = std::fs::read(&source).map_err(|e| format!("Could not read the image: {e}"))?;
    let name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    save_asset(root, &bytes, &name)
}

pub(crate) fn mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

/// The bytes of a capture, thumbnail or asset and its MIME type. Only files directly in the two design folders, by a
/// path below `root` without `..`.
pub fn read(root: &Path, relative: &str) -> Result<(Vec<u8>, &'static str)> {
    let path = Path::new(relative);
    let parts: Vec<_> = path.components().collect();
    let plain = parts.iter().all(|c| matches!(c, Component::Normal(_)));
    let dir = path.parent().and_then(Path::to_str).unwrap_or_default();
    if !plain || (dir != CAPTURES_DIR && dir != ASSETS_DIR) {
        return Err("That file is not part of the design.".into());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_lowercase();
    let mime = mime(&ext).ok_or("That file is not an image.")?;
    let bytes = std::fs::read(root.join(path)).map_err(|e| format!("Could not read {relative}: {e}"))?;
    Ok((bytes, mime))
}

/// The file as a `data:` URL, for a webview that cannot read the disk.
pub fn data_url(root: &Path, relative: &str) -> Result<String> {
    let (bytes, mime) = read(root, relative)?;
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Writes an exported PNG to `dir` as `<name>.png`, or `<name> 2.png`, `<name> 3.png`… when that name is taken.
pub fn export_png(png: &[u8], name: &str, dir: &Path) -> Result<PathBuf> {
    check_png(png)?;
    let name: String = name
        .chars()
        .map(|c| if c.is_control() || "/\\:".contains(c) { '-' } else { c })
        .collect();
    let name = name.trim().trim_start_matches('.');
    let name = if name.is_empty() { "frame" } else { name };
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not write to {}: {e}", dir.display()))?;
    let mut path = dir.join(format!("{name}.png"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{name} {n}.png"));
        n += 1;
    }
    std::fs::write(&path, png).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n0000";

    fn scratch(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("ava-media-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn media_paths_never_leave_the_design_folders() {
        let root = scratch("paths");
        std::fs::write(root.join("x"), b"x").unwrap();
        let capture = save_capture(&root, PNG, "home").unwrap();
        assert!(capture.starts_with(".ava/design/captures/home-") && capture.ends_with(".png"));
        assert_eq!(read(&root, &capture).unwrap(), (PNG.to_vec(), "image/png"));
        for bad in [
            "../x",
            ".ava/design/../../x",
            "/etc/passwd",
            "x",
            ".ava/design/assets/../captures/../../x",
        ] {
            assert!(read(&root, bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_capture_must_be_a_png_and_an_asset_an_image() {
        let root = scratch("kinds");
        assert!(save_capture(&root, b"GIF89a....", "x").is_err());
        assert!(save_asset(&root, b"hello", "a.png").is_err());
        assert!(save_thumbnail(&root, "f1", b"nope").is_err());
        let thumb = save_thumbnail(&root, "f1", PNG).unwrap();
        assert_eq!(thumb, ".ava/design/captures/thumb-f1.png");
        assert!(save_asset(&root, b"<svg xmlns=\"x\"/>", "a").unwrap().ends_with(".svg"));
        assert!(
            save_asset(&root, b"\xff\xd8\xff\xe0abc", "a")
                .unwrap()
                .ends_with(".jpg")
        );
        assert!(save_asset(&root, b"GIF89a..", "a").unwrap().ends_with(".gif"));
        assert!(
            save_asset(&root, b"RIFF\0\0\0\0WEBPVP8 ", "a")
                .unwrap()
                .ends_with(".webp")
        );
        assert!(save_asset(&root, b"<", "a").is_err());
    }

    #[test]
    fn a_capture_keeps_the_design_folder_out_of_git_and_is_capped() {
        let root = scratch("exclude");
        let status = crate::wsl::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&root)
            .status()
            .unwrap();
        assert!(status.success());
        save_capture(&root, PNG, "home").unwrap();
        let exclude = std::fs::read_to_string(root.join(".git/info/exclude")).unwrap_or_default();
        assert!(exclude.lines().any(|l| l.trim() == ".ava/design/"), "{exclude}");

        let mut big = PNG.to_vec();
        big.resize(MAX_CAPTURE + 1, 0);
        assert!(save_capture(&root, &big, "big").unwrap_err().contains("25 MB"));
        assert!(save_thumbnail(&root, "f1", &big).unwrap_err().contains("25 MB"));
    }

    #[test]
    fn the_same_image_twice_is_one_asset() {
        let root = scratch("dedupe");
        let a = save_asset(&root, PNG, "one.png").unwrap();
        let b = save_asset(&root, PNG, "two.png").unwrap();
        assert_eq!(a, b);
        assert!(a.starts_with(".ava/design/assets/") && a.ends_with(".png"));
        assert_eq!(std::fs::read_dir(root.join(".ava/design/assets")).unwrap().count(), 1);
        assert!(data_url(&root, &a).unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn assets_from_outside_home_are_refused() {
        let home = scratch("home");
        let outside = scratch("outside");
        let root = scratch("root");
        std::fs::write(home.join("pic.png"), PNG).unwrap();
        std::fs::write(outside.join("pic.png"), PNG).unwrap();
        assert!(asset_from_path(&root, &home.join("pic.png"), &home).is_ok());
        assert!(asset_from_path(&root, &outside.join("pic.png"), &home).is_err());
        assert!(asset_from_path(&root, &home.join("../x/../pic.png"), &home).is_err());
    }

    #[test]
    fn exports_never_overwrite() {
        let dir = scratch("export");
        assert_eq!(export_png(PNG, "Home", &dir).unwrap(), dir.join("Home.png"));
        assert_eq!(export_png(PNG, "Home", &dir).unwrap(), dir.join("Home 2.png"));
        assert_eq!(export_png(PNG, "a/b", &dir).unwrap(), dir.join("a-b.png"));
        assert!(export_png(b"nope", "Home", &dir).is_err());
    }
}
