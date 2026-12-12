//! The companion: Codex-format pets (`pet.json` + a spritesheet), from the Codex pets folder and from petdex.dev's
//! public catalogue. One pet is the user's companion; every agent and session gets a favourite of its own. Time spent
//! with the companion is counted per day and per pet.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::logging::LogErr;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

const CATALOG_URL: &str = "https://petdex.dev/api/manifest/v2";
const CATALOG_TTL: Duration = Duration::from_secs(3600);
const PAGE: usize = 60;
const MAX_SPRITE: usize = 8 * 1024 * 1024;

/// What the user chose, kept in `ava.json`. Pets themselves live in the Codex pets folder.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Companion {
    /// Starred pets: the ones agents and sessions get theirs from.
    #[serde(default)]
    pub favourites: Vec<String>,
    /// The main companion.
    #[serde(default)]
    pub pet: Option<String>,
    /// `<project id>|<agent key>` → pet. The key is `member:<id>` or `session:<path>`.
    #[serde(default)]
    pub assigned: BTreeMap<String, String>,
    /// Day (`YYYY-MM-DD`, local) → pet → seconds spent with it.
    #[serde(default)]
    pub time: BTreeMap<String, BTreeMap<String, u64>>,
    /// Set once the favourites were filled from the Codex pets.
    #[serde(default)]
    pub seeded: bool,
    /// Where the desktop pet was left: its window's bottom right corner, in logical screen points.
    #[serde(default)]
    pub anchor: Option<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pet {
    pub slug: String,
    pub display_name: String,
    pub description: String,
    /// `codex` (in the Codex pets folder) or `petdex` (in the catalogue).
    pub source: String,
    pub thumb_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub total: usize,
    pub pets: Vec<Pet>,
}

fn valid_slug(slug: &str) -> bool {
    (1..=60).contains(&slug.len())
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_day(day: &str) -> bool {
    day.len() == 10
        && day.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}

fn thumb_url(slug: &str) -> String {
    format!("https://assets.petdex.dev/pets/{slug}/thumb.webp")
}

fn pets_dir() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::agents::home().join(".codex"))
        .join("pets")
}

fn read_pet(dir: &Path) -> Option<Pet> {
    let meta = std::fs::symlink_metadata(dir).ok()?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return None;
    }
    let slug = dir.file_name()?.to_str()?.to_owned();
    if !valid_slug(&slug) {
        return None;
    }
    let json: Value = serde_json::from_slice(&std::fs::read(dir.join("pet.json")).ok()?).ok()?;
    let text = |key: &str| json.get(key).and_then(Value::as_str).unwrap_or_default().to_owned();
    let name = text("displayName");
    Some(Pet {
        display_name: if name.is_empty() { slug.clone() } else { name },
        description: text("description"),
        source: "codex".into(),
        thumb_url: thumb_url(&slug),
        slug,
    })
}

fn installed_in(root: &Path) -> Vec<Pet> {
    let mut pets: Vec<Pet> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| read_pet(&e.path()))
        .collect();
    pets.sort_by(|a, b| a.slug.cmp(&b.slug));
    pets
}

/// The pets in the Codex pets folder.
#[tauri::command]
pub fn pets_installed() -> Vec<Pet> {
    installed_in(&pets_dir())
}

fn sprite_in(root: &Path, slug: &str) -> Result<Vec<u8>> {
    if !valid_slug(slug) {
        return Err("Not a pet name.".into());
    }
    let dir = root.join(slug);
    let json: Value = std::fs::read(dir.join("pet.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let rel = json
        .get("spritesheetPath")
        .and_then(Value::as_str)
        .unwrap_or("spritesheet.webp");
    let dir = dir
        .canonicalize()
        .map_err(|_| "That pet is not installed.".to_string())?;
    let file = dir
        .join(rel)
        .canonicalize()
        .map_err(|_| "That pet has no spritesheet.".to_string())?;
    if !file.starts_with(&dir) {
        return Err("The spritesheet is outside the pet's folder.".into());
    }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SPRITE {
        return Err("The spritesheet is too big.".into());
    }
    Ok(bytes)
}

/// A pet's spritesheet, as raw bytes: the page makes a blob of them. (A `data:` URL needed a `fetch` the CSP refuses.)
#[tauri::command]
pub fn pet_sprite(slug: String) -> Result<tauri::ipc::Response> {
    sprite_in(&pets_dir(), &slug).map(tauri::ipc::Response::new)
}

/// Shows a pet's folder in Finder.
#[tauri::command]
pub fn pet_reveal(slug: String) -> Result<()> {
    if !valid_slug(&slug) {
        return Err("Not a pet name.".into());
    }
    let dir = pets_dir().join(&slug);
    tauri_plugin_opener::reveal_item_in_dir(dir.join("pet.json")).map_err(|e| e.to_string())
}

// The catalogue --------------------------------------------------------------------------------------------------

#[derive(Clone)]
struct Row {
    slug: String,
    name: String,
    sprite: String,
    pet_json: String,
}

struct Manifest {
    base: String,
    rows: Vec<Row>,
}

static MANIFEST: Mutex<Option<(SystemTime, std::sync::Arc<Manifest>)>> = Mutex::new(None);

fn parse_manifest(text: &[u8]) -> Option<Manifest> {
    let json: Value = serde_json::from_slice(text).ok()?;
    let fields: Vec<&str> = json
        .get("fields")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let at = |name: &str| fields.iter().position(|f| *f == name);
    let (slug, name, sprite, pet_json) = (at("slug")?, at("displayName")?, at("spritesheet")?, at("petJson")?);
    let rows = json
        .get("pets")?
        .as_array()?
        .iter()
        .filter_map(|row| {
            let row = row.as_array()?;
            let text = |i: usize| row.get(i).and_then(Value::as_str).map(str::to_owned);
            let slug = text(slug)?;
            valid_slug(&slug).then(|| Row {
                name: text(name).unwrap_or_else(|| slug.clone()),
                sprite: text(sprite).unwrap_or_default(),
                pet_json: text(pet_json).unwrap_or_default(),
                slug,
            })
        })
        .collect();
    Some(Manifest {
        base: json
            .get("assetBase")
            .and_then(Value::as_str)
            .unwrap_or("https://assets.petdex.dev")
            .trim_end_matches('/')
            .to_owned(),
        rows,
    })
}

fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent("AVA-Code")
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

async fn manifest(app: &tauri::AppHandle) -> Result<std::sync::Arc<Manifest>> {
    if let Some((at, m)) = MANIFEST.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && at.elapsed().is_ok_and(|age| age < CATALOG_TTL)
    {
        return Ok(m.clone());
    }
    let file = app.path().app_data_dir().ok().map(|d| d.join("petdex-manifest.json"));
    let fresh_on_disk = file.as_ref().and_then(|f| {
        let age = std::fs::metadata(f).ok()?.modified().ok()?.elapsed().ok()?;
        (age < CATALOG_TTL).then(|| std::fs::read(f).ok()).flatten()
    });
    let bytes = match fresh_on_disk {
        Some(bytes) => bytes,
        None => {
            let fetched = async {
                let res = client()?.get(CATALOG_URL).send().await.map_err(|e| e.to_string())?;
                let res = res.error_for_status().map_err(|e| e.to_string())?;
                res.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string())
            }
            .await;
            match fetched {
                Ok(bytes) => {
                    if let Some(file) = &file {
                        if let Some(dir) = file.parent() {
                            let _ = std::fs::create_dir_all(dir);
                        }
                        std::fs::write(file, &bytes).log_err(format!("could not cache {}", file.display()));
                    }
                    bytes
                }
                // Offline: an old copy is better than nothing.
                Err(err) => file
                    .as_ref()
                    .and_then(|f| std::fs::read(f).ok())
                    .ok_or(format!("Could not reach petdex.dev: {err}"))?,
            }
        }
    };
    let parsed = std::sync::Arc::new(parse_manifest(&bytes).ok_or("petdex.dev sent a catalogue AVA cannot read.")?);
    *MANIFEST.lock().unwrap_or_else(|e| e.into_inner()) = Some((SystemTime::now(), parsed.clone()));
    Ok(parsed)
}

/// petdex.dev's pets, filtered by `query` (slug or name), 60 a page from `offset`.
#[tauri::command]
pub async fn petdex_catalog(app: tauri::AppHandle, query: String, offset: usize) -> Result<Catalog> {
    let m = manifest(&app).await?;
    let q = query.trim().to_lowercase();
    let hits: Vec<&Row> = m
        .rows
        .iter()
        .filter(|r| q.is_empty() || r.slug.contains(&q) || r.name.to_lowercase().contains(&q))
        .collect();
    Ok(Catalog {
        total: hits.len(),
        pets: hits
            .into_iter()
            .skip(offset)
            .take(PAGE)
            .map(|r| Pet {
                slug: r.slug.clone(),
                display_name: r.name.clone(),
                description: String::new(),
                source: "petdex".into(),
                thumb_url: thumb_url(&r.slug),
            })
            .collect(),
    })
}

async fn download(client: &reqwest::Client, url: &str) -> Result<Vec<u8>> {
    let res = client
        .get(url)
        .header("Referer", "https://petdex.dev/")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_SPRITE {
        return Err("That pet's files are too big.".into());
    }
    Ok(bytes.to_vec())
}

/// Does what `npx petdex install <slug>` does: `pet.json` and the spritesheet into the Codex pets folder. Then stars it.
#[tauri::command]
pub async fn petdex_install(app: tauri::AppHandle, store: State<'_, Store>, slug: String) -> Result<Companion> {
    if !valid_slug(&slug) {
        return Err("Not a pet name.".into());
    }
    let m = manifest(&app).await?;
    let row = m
        .rows
        .iter()
        .find(|r| r.slug == slug)
        .ok_or("petdex.dev has no such pet.")?;
    let client = client()?;
    let sheet = download(&client, &format!("{}/{}", m.base, row.sprite)).await?;
    let mut json: Value = serde_json::from_slice(&download(&client, &format!("{}/{}", m.base, row.pet_json)).await?)
        .map_err(|_| "That pet's description is not JSON.".to_string())?;
    let ext = if row.sprite.to_ascii_lowercase().ends_with(".png") {
        "png"
    } else {
        "webp"
    };
    let file = format!("spritesheet.{ext}");
    if let Some(object) = json.as_object_mut() {
        object.insert("spritesheetPath".into(), Value::String(file.clone()));
        object
            .entry("displayName")
            .or_insert_with(|| Value::String(row.name.clone()));
    }
    let dir = pets_dir().join(&slug);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(&file), sheet).map_err(|e| e.to_string())?;
    std::fs::write(
        dir.join("pet.json"),
        serde_json::to_vec_pretty(&json).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    set_favourite(app, store, slug, true)
}

// The user's choices ---------------------------------------------------------------------------------------------

fn seed(c: &mut Companion, installed: &[String]) {
    if c.seeded || installed.is_empty() {
        return;
    }
    c.favourites = installed.to_vec();
    if c.pet.is_none() {
        c.pet = installed.first().cloned();
    }
    c.seeded = true;
}

/// Gives `key` a favourite not yet used in that project, or one again when all are used.
fn pick(c: &mut Companion, project_id: &str, key: &str, random: usize) -> Option<String> {
    let id = format!("{project_id}|{key}");
    if let Some(slug) = c.assigned.get(&id)
        && c.favourites.contains(slug)
    {
        return Some(slug.clone());
    }
    c.assigned.remove(&id);
    let prefix = format!("{project_id}|");
    let used: Vec<&String> = c
        .assigned
        .iter()
        .filter(|(k, _)| k.starts_with(&prefix))
        .map(|(_, v)| v)
        .collect();
    let mut free: Vec<&String> = c.favourites.iter().filter(|f| !used.contains(f)).collect();
    if free.is_empty() {
        free = c.favourites.iter().collect();
    }
    let slug = free.get(random % free.len().max(1)).map(|s| (*s).clone())?;
    c.assigned.insert(id, slug.clone());
    Some(slug)
}

fn add_time(c: &mut Companion, day: &str, slug: &str, seconds: u64) -> Result<()> {
    if !valid_day(day) {
        return Err("A day is YYYY-MM-DD.".into());
    }
    if !valid_slug(slug) {
        return Err("Not a pet name.".into());
    }
    *c.time
        .entry(day.to_owned())
        .or_default()
        .entry(slug.to_owned())
        .or_default() += seconds.min(900);
    Ok(())
}

fn random() -> usize {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    usize::from(bytes[0]) << 8 | usize::from(bytes[1])
}

fn changed(app: &tauri::AppHandle, companion: &Companion) {
    let _ = app.emit("companion-changed", companion);
}

/// The companion's state. The first time, the favourites are the pets already installed for Codex.
#[tauri::command]
pub fn companion_state(app: tauri::AppHandle, store: State<'_, Store>) -> Result<Companion> {
    let installed: Vec<String> = installed_in(&pets_dir()).into_iter().map(|p| p.slug).collect();
    if store.read(|d| d.companion.seeded || installed.is_empty()) {
        return Ok(store.read(|d| d.companion.clone()));
    }
    let c = store.write(|d| {
        seed(&mut d.companion, &installed);
        Ok(d.companion.clone())
    })?;
    changed(&app, &c);
    Ok(c)
}

#[tauri::command]
pub fn set_companion_pet(app: tauri::AppHandle, store: State<'_, Store>, slug: String) -> Result<Companion> {
    if !valid_slug(&slug) {
        return Err("Not a pet name.".into());
    }
    let c = store.write(|d| {
        d.companion.pet = Some(slug);
        Ok(d.companion.clone())
    })?;
    changed(&app, &c);
    Ok(c)
}

#[tauri::command]
pub fn set_favourite(app: tauri::AppHandle, store: State<'_, Store>, slug: String, on: bool) -> Result<Companion> {
    if !valid_slug(&slug) {
        return Err("Not a pet name.".into());
    }
    let c = store.write(|d| {
        let c = &mut d.companion;
        c.favourites.retain(|f| *f != slug);
        if on {
            c.favourites.push(slug.clone());
            c.pet.get_or_insert(slug);
        }
        // Starring anything means the user has chosen: Codex's pets are not added again.
        c.seeded = true;
        Ok(c.clone())
    })?;
    changed(&app, &c);
    Ok(c)
}

/// The pet of an agent (`member:<id>`) or a session (`session:<path>`) in a project: its saved one, or a favourite not
/// used yet there. `None` when there is no favourite.
#[tauri::command]
pub fn pet_for(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    project_id: String,
    key: String,
) -> Result<Option<String>> {
    let (slug, c, fresh) = {
        let before = store.read(|d| d.companion.assigned.clone());
        let (slug, c) = store.write(|d| {
            let slug = pick(&mut d.companion, &project_id, &key, random());
            Ok((slug, d.companion.clone()))
        })?;
        (slug, c.clone(), c.assigned != before)
    };
    if fresh {
        changed(&app, &c);
    }
    Ok(slug)
}

/// Adds time spent with a pet; at most 15 minutes a call.
#[tauri::command]
pub fn track_companion_time(
    app: tauri::AppHandle,
    store: State<'_, Store>,
    day: String,
    slug: String,
    seconds: u64,
) -> Result<()> {
    let c = store.write(|d| {
        add_time(&mut d.companion, &day, &slug, seconds)?;
        Ok(d.companion.clone())
    })?;
    changed(&app, &c);
    Ok(())
}

// The desktop pet -----------------------------------------------------------------------------------------------

/// The companion's own window when it roams the desktop (`companion.roam`): transparent, borderless and above
/// everything, on every Space. The pet sits in its bottom right corner; the rest lets clicks through.
pub const WINDOW: &str = "companion";
/// The window's width and the room above the pet, in points. `CompanionWindow.tsx` lays the pet out the same way.
const WINDOW_W: f64 = 280.0;
const ABOVE: f64 = 84.0;
const PAD: f64 = 8.0;
/// The space kept between the pet and the screen's corner the first time.
const MARGIN: f64 = 16.0;

/// The pet's height in points, read by the cursor watch.
static PET_SIZE: Mutex<f64> = Mutex::new(96.0);
/// The anchor as it is now, before it is saved: a size change right after a drag must not jump back.
static ANCHOR: Mutex<Option<[f64; 2]>> = Mutex::new(None);
static WATCHING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static MOVES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn window_size(size: f64) -> (f64, f64) {
    (WINDOW_W, size + ABOVE + PAD)
}

/// The pet's box in the window, in points: x, y, width, height.
fn pet_box(size: f64) -> (f64, f64, f64, f64) {
    let (w, h) = window_size(size);
    let width = (size * 192.0 / 208.0).round();
    (w - PAD - width, h - PAD - size, width, size)
}

/// Bottom right of the screen the main window is on, inside the Dock and the menu bar.
fn default_anchor(app: &tauri::AppHandle) -> Option<[f64; 2]> {
    let main = app.get_webview_window("main");
    let monitor = main
        .as_ref()
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Some([
        (f64::from(area.position.x) + f64::from(area.size.width)) / scale - MARGIN,
        (f64::from(area.position.y) + f64::from(area.size.height)) / scale - MARGIN,
    ])
}

/// Whether a saved anchor is still on a screen (one may have been unplugged since).
fn on_a_screen(app: &tauri::AppHandle, [x, y]: [f64; 2]) -> bool {
    app.available_monitors().unwrap_or_default().iter().any(|m| {
        let scale = m.scale_factor();
        let (left, top) = (f64::from(m.position().x) / scale, f64::from(m.position().y) / scale);
        let (width, height) = (f64::from(m.size().width) / scale, f64::from(m.size().height) / scale);
        x > left + 40.0 && x <= left + width && y > top + 40.0 && y <= top + height
    })
}

/// Shows the pet on the desktop at `size` points high, where it was left (bottom right of the screen the first
/// time), or hides it.
#[tauri::command]
pub fn companion_window(app: tauri::AppHandle, store: State<'_, Store>, show: bool, size: f64) -> Result<()> {
    let existing = app.get_webview_window(WINDOW);
    if !show {
        if let Some(window) = existing {
            window.hide().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let size = if size.is_finite() {
        size.clamp(64.0, 160.0)
    } else {
        96.0
    };
    *PET_SIZE.lock().unwrap_or_else(|e| e.into_inner()) = size;
    let (w, h) = window_size(size);
    let saved = *ANCHOR.lock().unwrap_or_else(|e| e.into_inner());
    let anchor = saved
        .or_else(|| store.read(|d| d.companion.anchor))
        .filter(|a| on_a_screen(&app, *a))
        .or_else(|| default_anchor(&app))
        .unwrap_or([w + MARGIN, h + MARGIN]);
    let window = match existing {
        Some(window) => window,
        None => WebviewWindowBuilder::new(&app, WINDOW, WebviewUrl::App("index.html?window=companion".into()))
            .title("Companion")
            .inner_size(w, h)
            .position(anchor[0] - w, anchor[1] - h)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            // Never the key window: showing the pet must not take the keyboard from what the user types in.
            .focusable(false)
            .focused(false)
            .accept_first_mouse(true)
            .visible(false)
            .build()
            .map_err(|e| e.to_string())?,
    };
    window.set_size(LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    window
        .set_position(LogicalPosition::new(anchor[0] - w, anchor[1] - h))
        .map_err(|e| e.to_string())?;
    if !window.is_visible().unwrap_or(false) {
        // Clicks go through until the cursor is on the pet.
        let _ = window.set_ignore_cursor_events(true);
        window.show().map_err(|e| e.to_string())?;
    }
    watch_cursor(app);
    Ok(())
}

/// Lets clicks through the window except on the pet, and tells the pet when the cursor is on it: a window that
/// ignores the mouse gets no events, so the cursor is read from the system a few times a second.
fn watch_cursor(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let mut over: Option<bool> = None;
        while let Some(window) = app.get_webview_window(WINDOW) {
            if !window.is_visible().unwrap_or(false) {
                over = None;
                std::thread::sleep(Duration::from_millis(400));
                continue;
            }
            std::thread::sleep(Duration::from_millis(60));
            let (Ok(cursor), Ok(at), Ok(scale)) =
                (app.cursor_position(), window.outer_position(), window.scale_factor())
            else {
                continue;
            };
            let (x, y, width, height) = pet_box(*PET_SIZE.lock().unwrap_or_else(|e| e.into_inner()));
            let (cx, cy) = (
                (cursor.x - f64::from(at.x)) / scale,
                (cursor.y - f64::from(at.y)) / scale,
            );
            let now = cx >= x && cx < x + width && cy >= y && cy < y + height;
            if over != Some(now) {
                over = Some(now);
                let _ = window.set_ignore_cursor_events(!now);
                let _ = window.emit_to(WINDOW, "companion-hover", now);
            }
        }
        WATCHING.store(false, Ordering::SeqCst);
    });
}

/// The pet was dragged: its place is kept at once and saved once it stops moving.
pub fn companion_moved(window: &tauri::Window, at: tauri::PhysicalPosition<i32>) {
    use std::sync::atomic::Ordering;
    let (Ok(scale), Ok(size)) = (window.scale_factor(), window.outer_size()) else {
        return;
    };
    let anchor = [
        (f64::from(at.x) + f64::from(size.width)) / scale,
        (f64::from(at.y) + f64::from(size.height)) / scale,
    ];
    *ANCHOR.lock().unwrap_or_else(|e| e.into_inner()) = Some(anchor);
    let generation = MOVES.fetch_add(1, Ordering::SeqCst) + 1;
    let app = window.app_handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(500));
        if MOVES.load(Ordering::SeqCst) == generation {
            let store = app.state::<Store>();
            let saved = store.write(|d| {
                d.companion.anchor = Some(anchor);
                Ok(())
            });
            saved.log_err("could not save the companion's place");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn favourites(slugs: &[&str]) -> Companion {
        Companion {
            favourites: slugs.iter().map(|s| (*s).to_owned()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn seeds_the_favourites_once() {
        let mut c = Companion::default();
        seed(&mut c, &[]);
        assert!(!c.seeded);
        seed(&mut c, &["boba".into(), "boxcat".into()]);
        assert_eq!(c.favourites, ["boba", "boxcat"]);
        assert_eq!(c.pet.as_deref(), Some("boba"));
        c.favourites.clear();
        seed(&mut c, &["boxcat".into()]);
        assert!(c.favourites.is_empty());
    }

    #[test]
    fn a_pet_is_stable_and_unique_in_a_project() {
        let mut c = favourites(&["a", "b", "c"]);
        let first = pick(&mut c, "p", "member:1", 0).unwrap();
        assert_eq!(pick(&mut c, "p", "member:1", 2).unwrap(), first);
        let second = pick(&mut c, "p", "member:2", 0).unwrap();
        let third = pick(&mut c, "p", "member:3", 0).unwrap();
        let mut all = [first, second, third];
        all.sort();
        assert_eq!(all, ["a", "b", "c"]);
        // All used: repeats are allowed.
        assert!(pick(&mut c, "p", "member:4", 1).is_some());
        // Another project starts again.
        assert!(pick(&mut c, "q", "member:1", 0).is_some());
    }

    #[test]
    fn a_pet_no_longer_a_favourite_is_replaced() {
        let mut c = favourites(&["a", "b"]);
        assert_eq!(pick(&mut c, "p", "k", 0).as_deref(), Some("a"));
        c.favourites = vec!["b".into()];
        assert_eq!(pick(&mut c, "p", "k", 0).as_deref(), Some("b"));
        c.favourites.clear();
        assert_eq!(pick(&mut c, "p", "other", 0), None);
    }

    #[test]
    fn time_is_capped_and_checked() {
        let mut c = Companion::default();
        add_time(&mut c, "2026-12-09", "boba", 5000).unwrap();
        add_time(&mut c, "2026-12-09", "boba", 60).unwrap();
        assert_eq!(c.time["2026-12-09"]["boba"], 960);
        assert!(add_time(&mut c, "yesterday", "boba", 1).is_err());
        assert!(add_time(&mut c, "2026-12-09", "../boba", 1).is_err());
    }

    #[test]
    fn the_pet_sits_in_the_window_bottom_right() {
        let (w, h) = window_size(96.0);
        let (x, y, width, height) = pet_box(96.0);
        assert_eq!((width, height), (89.0, 96.0));
        assert_eq!((x + width + PAD, y + height + PAD), (w, h));
    }

    #[test]
    fn slugs_are_checked() {
        assert!(valid_slug("cache-capy"));
        assert!(!valid_slug(""));
        assert!(!valid_slug("Boba"));
        assert!(!valid_slug("a/b"));
        assert!(!valid_slug(&"a".repeat(61)));
    }

    #[test]
    fn reads_installed_pets_and_keeps_sprites_inside() {
        let root = std::env::temp_dir().join(format!("ava-pets-{}", uuid::Uuid::new_v4()));
        let pet = root.join("boba");
        std::fs::create_dir_all(&pet).unwrap();
        std::fs::write(
            pet.join("pet.json"),
            r#"{"displayName":"Boba","spritesheetPath":"spritesheet.webp"}"#,
        )
        .unwrap();
        std::fs::write(pet.join("spritesheet.webp"), b"RIFF").unwrap();
        std::fs::create_dir_all(root.join("Bad Name")).unwrap();
        std::fs::write(root.join("Bad Name/pet.json"), "{}").unwrap();
        let found = installed_in(&root);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].display_name, "Boba");
        assert_eq!(sprite_in(&root, "boba").unwrap(), b"RIFF");
        std::fs::write(pet.join("pet.json"), r#"{"spritesheetPath":"../../secret"}"#).unwrap();
        assert!(sprite_in(&root, "boba").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_the_manifest_by_its_fields() {
        let text = br#"{"assetBase":"https://x/","fields":["slug","displayName","kind","spritesheet","petJson"],
            "pets":[["boba","Boba","creature","a.webp","a.json"],["Bad!","x","y","","" ]]}"#;
        let m = parse_manifest(text).unwrap();
        assert_eq!(m.base, "https://x");
        assert_eq!(m.rows.len(), 1);
        assert_eq!(m.rows[0].sprite, "a.webp");
    }
}
