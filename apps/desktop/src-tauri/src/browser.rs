//! The browser in the Code tab, as in Orca: each browser tab is a native webview laid over the page where the tab's
//! content goes, moved and resized as the page lays out, hidden when another tab shows. And a small static server, so
//! an HTML file of the project opens over http (scripts, modules and relative links then work).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, Url, WebviewUrl};

use crate::logging::LogErr;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// What a browser tab tells the page: where it is, its title, whether it is loading, a link that asked for a new tab.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
enum BrowserEvent {
    Url { label: String, url: String, loading: bool },
    Title { label: String, title: String },
    NewTab { label: String, url: String },
}

fn search_prefix(engine: &str) -> &'static str {
    match engine {
        "google" => "https://www.google.com/search?q=",
        "brave" => "https://search.brave.com/search?q=",
        "kagi" => "https://kagi.com/search?q=",
        "bing" => "https://www.bing.com/search?q=",
        _ => "https://duckduckgo.com/?q=",
    }
}

fn parse_url(url: &str, search_engine: Option<&str>) -> Result<Url> {
    let url = url.trim();
    let full = if url.contains("://") || url.starts_with("about:") {
        url.to_owned()
    } else if url.starts_with("localhost") || url.starts_with("127.0.0.1") {
        format!("http://{url}")
    } else if url.contains('.') && !url.contains(' ') {
        format!("https://{url}")
    } else {
        format!(
            "{}{}",
            search_prefix(search_engine.unwrap_or("duckduckgo")),
            encode(url)
        )
    };
    let parsed = Url::parse(&full).map_err(|e| format!("{url} is not an address: {e}"))?;
    match parsed.scheme() {
        "http" | "https" | "about" => Ok(parsed),
        other => Err(format!("{other}: addresses do not open here.")),
    }
}

fn search_engine(app: &AppHandle) -> Option<String> {
    let path = app.try_state::<crate::user_settings::SettingsPath>()?;
    crate::user_settings::value(&path.0, "browser.searchEngine").and_then(|v| v.as_str().map(str::to_owned))
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn webview(app: &AppHandle, label: &str) -> Result<tauri::Webview> {
    app.get_webview(label)
        .ok_or_else(|| "This browser tab has closed.".into())
}

/// Opens a browser tab's webview at `x, y` (logical pixels in the window), `width` by `height`; `radius` rounds its
/// corners, for a page shown on a plate.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_open(
    app: AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    radius: Option<f64>,
) -> Result<String> {
    if !label.starts_with("browser-") {
        return Err("A browser tab's label starts with browser-.".into());
    }
    if let Some(existing) = app.get_webview(&label) {
        return Ok(existing.url().map(|u| u.to_string()).unwrap_or_default());
    }
    let engine = search_engine(&app);
    let url = parse_url(&url, engine.as_deref())?;
    let window = app.get_window("main").ok_or("The window is gone.")?;
    let (load_app, title_app, new_app) = (app.clone(), app.clone(), app.clone());
    let (load_label, title_label, new_label) = (label.clone(), label.clone(), label.clone());
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(url.clone()))
        .on_page_load(move |_, payload| {
            let _ = load_app.emit(
                "browser",
                BrowserEvent::Url {
                    label: load_label.clone(),
                    url: payload.url().to_string(),
                    loading: matches!(payload.event(), PageLoadEvent::Started),
                },
            );
        })
        .on_document_title_changed(move |_, title| {
            let _ = title_app.emit(
                "browser",
                BrowserEvent::Title {
                    label: title_label.clone(),
                    title,
                },
            );
        })
        // A link for a new window opens in a new tab.
        .on_new_window(move |url, _| {
            let _ = new_app.emit(
                "browser",
                BrowserEvent::NewTab {
                    label: new_label.clone(),
                    url: url.to_string(),
                },
            );
            NewWindowResponse::Deny
        })
        .devtools(true);
    let view = window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map_err(|e| format!("Could not open the browser: {e}"))?;
    if let Some(radius) = radius.filter(|r| *r > 0.0) {
        round_corners(&view, radius);
    }
    Ok(url.to_string())
}

/// A native view ignores the page's CSS: its own layer is rounded and clips the page.
#[cfg(target_os = "macos")]
fn round_corners<R: tauri::Runtime>(view: &tauri::Webview<R>, radius: f64) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let _ = view.with_webview(move |platform| {
        // SAFETY: on macOS the platform view is the WKWebView, an NSView; the calls run on the main thread.
        unsafe {
            let Some(view) = platform.inner().cast::<AnyObject>().as_ref() else {
                return;
            };
            let _: () = msg_send![view, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![view, layer];
            if let Some(layer) = layer.as_ref() {
                let _: () = msg_send![layer, setCornerRadius: radius];
                let _: () = msg_send![layer, setMasksToBounds: true];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn round_corners<R: tauri::Runtime>(_view: &tauri::Webview<R>, _radius: f64) {}

/// Moves and resizes a browser tab, and shows or hides it. Hiding answers whether the page had the keyboard: the
/// keyboard then goes back to AVA's own page (a dialog opened over the browser gets the keys), and the page can ask for
/// it back with `browser_go`'s `focus` once the dialog has closed.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_bounds(
    app: AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<bool> {
    let view = webview(&app, &label)?;
    if visible {
        view.set_bounds(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width.max(1.0), height.max(1.0)).into(),
        })
        .map_err(|e| e.to_string())?;
        view.show().map_err(|e| e.to_string())?;
        return Ok(false);
    }
    let focused = has_keyboard(&view).await;
    view.hide().map_err(|e| e.to_string())?;
    if focused && let Some(main) = app.get_webview("main") {
        main.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(focused)
}

/// Whether the page has the keyboard: the window's first responder is its view or inside it.
#[cfg(target_os = "macos")]
async fn has_keyboard<R: tauri::Runtime>(view: &tauri::Webview<R>) -> bool {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    let (send, receive) = tokio::sync::oneshot::channel::<bool>();
    let asked = view.with_webview(move |platform| {
        // SAFETY: the platform view is the WKWebView, an NSView; this runs on the main thread.
        let answer = unsafe {
            (|| {
                let view = platform.inner().cast::<AnyObject>().as_ref()?;
                let window: *mut AnyObject = msg_send![view, window];
                let responder: *mut AnyObject = msg_send![window.as_ref()?, firstResponder];
                let responder = responder.as_ref()?;
                if std::ptr::eq(responder, view) {
                    return Some(true);
                }
                let ns_view = AnyClass::get(c"NSView")?;
                let is_view: Bool = msg_send![responder, isKindOfClass: ns_view];
                if !is_view.as_bool() {
                    return Some(false);
                }
                let inside: Bool = msg_send![responder, isDescendantOf: view];
                Some(inside.as_bool())
            })()
        };
        let _ = send.send(answer.unwrap_or(false));
    });
    if asked.is_err() {
        return false;
    }
    matches!(
        tokio::time::timeout(std::time::Duration::from_millis(300), receive).await,
        Ok(Ok(true))
    )
}

#[cfg(not(target_os = "macos"))]
async fn has_keyboard<R: tauri::Runtime>(_view: &tauri::Webview<R>) -> bool {
    false
}

/// A still picture of the page as it shows, a JPEG as a `data:` address, or null when the system gives none in time.
/// The page shows it in the view's place while something AVA draws (a menu, a dialog) is over it: the native view,
/// drawn above AVA's page, is hidden meanwhile. `width` is the view's width in points: the picture is taken at that
/// width (at the screen's scale), never larger.
#[tauri::command]
pub async fn browser_snapshot(app: AppHandle, label: String, width: f64) -> Result<Option<String>> {
    use base64::Engine;
    let view = webview(&app, &label)?;
    #[cfg(debug_assertions)]
    let started = std::time::Instant::now();
    let (send, receive) = tokio::sync::oneshot::channel::<Option<Vec<u8>>>();
    snapshot(&view, width, send);
    let jpeg = match tokio::time::timeout(std::time::Duration::from_millis(400), receive).await {
        Ok(Ok(Some(jpeg))) => jpeg,
        _ => return Ok(None),
    };
    #[cfg(debug_assertions)]
    eprintln!(
        "browser snapshot of {label}: {} ms, {} KB",
        started.elapsed().as_millis(),
        jpeg.len() / 1024
    );
    Ok(Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    )))
}

/// WKWebView's `takeSnapshotWithConfiguration:completionHandler:`, its image then encoded as a JPEG.
#[cfg(target_os = "macos")]
fn snapshot<R: tauri::Runtime>(
    view: &tauri::Webview<R>,
    width: f64,
    send: tokio::sync::oneshot::Sender<Option<Vec<u8>>>,
) {
    use block2::RcBlock;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};

    let send = Mutex::new(Some(send));
    let _ = view.with_webview(move |platform| {
        // SAFETY: the platform view is the WKWebView; this runs on the main thread, and WebKit calls the completion
        // handler there too, once.
        unsafe {
            let reply = move |jpeg: Option<Vec<u8>>| {
                if let Some(send) = send.lock().unwrap_or_else(|e| e.into_inner()).take() {
                    let _ = send.send(jpeg);
                }
            };
            let (Some(view), Some(class), Some(number)) = (
                platform.inner().cast::<AnyObject>().as_ref(),
                AnyClass::get(c"WKSnapshotConfiguration"),
                AnyClass::get(c"NSNumber"),
            ) else {
                reply(None);
                return;
            };
            let config: Option<Retained<AnyObject>> = msg_send![class, new];
            if let Some(config) = config.as_deref() {
                // What is on screen now: no waiting for the next paint.
                let _: () = msg_send![config, setAfterScreenUpdates: Bool::NO];
                if width > 0.0 {
                    let points: *mut AnyObject = msg_send![number, numberWithDouble: width];
                    let _: () = msg_send![config, setSnapshotWidth: points];
                }
            }
            let done = RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                reply(image.as_ref().and_then(|image| image_io::jpeg(image)));
            });
            let _: () = msg_send![view, takeSnapshotWithConfiguration: config.as_deref(), completionHandler: &*done];
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn snapshot<R: tauri::Runtime>(
    _view: &tauri::Webview<R>,
    _width: f64,
    send: tokio::sync::oneshot::Sender<Option<Vec<u8>>>,
) {
    let _ = send.send(None);
}

/// An NSImage to JPEG through its CGImage and ImageIO: no TIFF in between.
#[cfg(target_os = "macos")]
mod image_io {
    use std::ffi::c_void;

    use objc2::encode::{Encode, Encoding, RefEncode};
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::NSString;

    /// Core Graphics' image, only ever behind a pointer.
    #[repr(C)]
    pub struct CGImage {
        _private: [u8; 0],
    }
    // SAFETY: an opaque struct, encoded as `^{CGImage=}`, as AppKit declares it.
    unsafe impl RefEncode for CGImage {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
    }

    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    struct CGSize {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    struct CGRect {
        origin: CGPoint,
        size: CGSize,
    }
    // SAFETY: the layout and encoding of Core Graphics' CGRect on 64-bit platforms.
    unsafe impl Encode for CGRect {
        const ENCODING: Encoding = Encoding::Struct(
            "CGRect",
            &[
                Encoding::Struct("CGPoint", &[Encoding::Double, Encoding::Double]),
                Encoding::Struct("CGSize", &[Encoding::Double, Encoding::Double]),
            ],
        );
    }
    // SAFETY: as above, behind a pointer.
    unsafe impl RefEncode for CGRect {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
    }

    #[link(name = "ImageIO", kind = "framework")]
    unsafe extern "C" {
        fn CGImageDestinationCreateWithData(
            data: *mut c_void,
            kind: *const c_void,
            count: usize,
            options: *const c_void,
        ) -> *mut c_void;
        fn CGImageDestinationAddImage(destination: *mut c_void, image: *mut CGImage, properties: *const c_void);
        fn CGImageDestinationFinalize(destination: *mut c_void) -> bool;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(object: *const c_void);
    }

    /// # Safety
    /// On the main thread, with `image` an NSImage.
    pub unsafe fn jpeg(image: &AnyObject) -> Option<Vec<u8>> {
        objc2::rc::autoreleasepool(|_| unsafe {
            let nothing: *const CGRect = std::ptr::null();
            let none: *mut AnyObject = std::ptr::null_mut();
            let cg: *mut CGImage = msg_send![image, CGImageForProposedRect: nothing, context: none, hints: none];
            if cg.is_null() {
                return None;
            }
            // NSMutableData, NSString and NSDictionary are the CF types ImageIO takes (toll-free bridged).
            let data: *mut AnyObject = msg_send![AnyClass::get(c"NSMutableData")?, data];
            let data = data.as_ref()?;
            let kind = NSString::from_str("public.jpeg");
            let quality: *mut AnyObject = msg_send![AnyClass::get(c"NSNumber")?, numberWithDouble: 0.8_f64];
            let key = NSString::from_str("kCGImageDestinationLossyCompressionQuality");
            let options: *mut AnyObject =
                msg_send![AnyClass::get(c"NSDictionary")?, dictionaryWithObject: quality, forKey: &*key];
            let destination = CGImageDestinationCreateWithData(
                std::ptr::from_ref(data).cast_mut().cast(),
                std::ptr::from_ref(&*kind).cast(),
                1,
                std::ptr::null(),
            );
            if destination.is_null() {
                return None;
            }
            CGImageDestinationAddImage(destination, cg, options.cast_const().cast());
            let written = CGImageDestinationFinalize(destination);
            CFRelease(destination.cast_const());
            if !written {
                return None;
            }
            let length: usize = msg_send![data, length];
            let bytes: *const c_void = msg_send![data, bytes];
            (!bytes.is_null() && length > 0).then(|| std::slice::from_raw_parts(bytes.cast::<u8>(), length).to_vec())
        })
    }
}

/// Back, forward, reload, stop, devtools, the keyboard back to the page, or going to an address.
#[tauri::command]
pub fn browser_go(app: AppHandle, label: String, action: String, url: Option<String>) -> Result<()> {
    let view = webview(&app, &label)?;
    let result = match action.as_str() {
        "back" => view.eval("history.back()"),
        "forward" => view.eval("history.forward()"),
        "reload" => view.reload(),
        "stop" => view.eval("window.stop()"),
        "devtools" => {
            view.open_devtools();
            Ok(())
        }
        "focus" => view.set_focus(),
        "navigate" => {
            let engine = search_engine(&app);
            view.navigate(parse_url(url.as_deref().unwrap_or_default(), engine.as_deref())?)
        }
        other => return Err(format!("Unknown browser action {other}.")),
    };
    result.map_err(|e| e.to_string())
}

/// Runs `body`, the body of a function, in a browser tab's page and gives back what it returns (as JSON; null for
/// nothing or a page that did not answer in time). A thrown error comes back as `{ "error": … }`.
#[tauri::command]
pub async fn browser_eval(app: AppHandle, label: String, body: String) -> Result<serde_json::Value> {
    let view = webview(&app, &label)?;
    // Always a string back: the webview's own conversion fails on values JSON cannot hold.
    let script = format!(
        "(() => {{ try {{ const r = (() => {{ {body}\n}})(); return JSON.stringify(r === undefined ? null : r); }} \
         catch (e) {{ return JSON.stringify({{ error: String(e) }}); }} }})()"
    );
    let (send, receive) = tokio::sync::oneshot::channel::<String>();
    let send = Mutex::new(Some(send));
    view.eval_with_callback(script, move |raw| {
        if let Some(send) = send.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = send.send(raw);
        }
    })
    .map_err(|e| e.to_string())?;
    let raw = match tokio::time::timeout(std::time::Duration::from_secs(3), receive).await {
        Ok(Ok(raw)) => raw,
        _ => return Ok(serde_json::Value::Null),
    };
    Ok(decode_eval(&raw))
}

/// The page's answer: a JSON string holding the JSON of the value.
fn decode_eval(raw: &str) -> serde_json::Value {
    serde_json::from_str::<String>(raw)
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or(serde_json::Value::Null)
}

#[tauri::command]
pub fn browser_close(app: AppHandle, label: String) -> Result<()> {
    if let Some(view) = app.get_webview(&label) {
        view.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The folders served over http, each on a port of its own, for as long as AVA runs.
#[derive(Default)]
pub struct Servers(Mutex<HashMap<PathBuf, u16>>);

/// The address of a file of the project (its current folder), served over http on this Mac only.
#[tauri::command]
pub fn serve_file(
    store: State<'_, Store>,
    servers: State<'_, Servers>,
    project_id: String,
    path: String,
) -> Result<String> {
    let root = crate::files::root(&store, &project_id)?;
    crate::files::inside(&root, &path)?;
    let mut map = servers.0.lock().unwrap_or_else(|e| e.into_inner());
    let port = match map.get(&root) {
        Some(port) => *port,
        None => {
            let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Could not start a server: {e}"))?;
            let port = listener.local_addr().map_err(|e| e.to_string())?.port();
            let served = root.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let root = served.clone();
                    std::thread::spawn(move || {
                        let _ = answer(stream, &root);
                    });
                }
            });
            map.insert(root, port);
            port
        }
    };
    let encoded: Vec<String> = path.split('/').map(encode_segment).collect();
    Ok(format!("http://127.0.0.1:{port}/{}", encoded.join("/")))
}

fn encode_segment(segment: &str) -> String {
    segment
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(b) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The file a request asks for, never outside the folder: a folder gives its index.html.
fn resolve(root: &Path, target: &str) -> Option<PathBuf> {
    let path = decode(target.split(['?', '#']).next().unwrap_or(""));
    let mut file = root.to_path_buf();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            part => file.push(part),
        }
    }
    if file.is_dir() {
        file.push("index.html");
    }
    file.is_file().then_some(file)
}

fn mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "pdf" => "application/pdf",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

fn answer(stream: TcpStream, root: &Path) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    // The headers, read and dropped.
    let mut header = String::new();
    while reader.read_line(&mut header)? > 2 {
        header.clear();
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let mut stream = stream;
    if method != "GET" && method != "HEAD" {
        return write!(
            stream,
            "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    }
    match resolve(root, target).and_then(|file| std::fs::read(&file).ok().map(|body| (file, body))) {
        Some((file, body)) => {
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                mime(&file),
                body.len()
            )?;
            if method == "GET" {
                stream.write_all(&body)?;
            }
        }
        None => {
            let body = b"Not found";
            write!(
                stream,
                "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )?;
            stream.write_all(body)?;
        }
    }
    stream.flush()
}

/// Whether a navigation leaves the app: the web, mail or a phone number. The app's own page (`tauri://`, the dev
/// server on localhost) and local servers stay in.
fn leaves_app(url: &Url) -> bool {
    match url.scheme() {
        "mailto" | "tel" => true,
        "http" | "https" => !matches!(
            url.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]" | "tauri.localhost" | "ipc.localhost")
        ),
        _ => false,
    }
}

/// The last guard for links AVA does not control: the app's own pages (the window and the pet's) never navigate off
/// the app; such a link opens in the system browser instead. The built-in browser's webviews go anywhere.
pub fn external_links<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("external-links")
        .on_navigation(|webview, url| {
            let ours = webview.label() == "main" || webview.label() == crate::companion::WINDOW;
            if !ours || !leaves_app(url) {
                return true;
            }
            tauri_plugin_opener::open_url(url.as_str(), None::<&str>).log_err(format!("could not open {url}"));
            false
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_app_in_and_sends_the_web_out() {
        let leaves = |url: &str| leaves_app(&Url::parse(url).unwrap());
        assert!(leaves("https://www.virustotal.com/gui/file/abc"));
        assert!(leaves("mailto:hello@halden.dev"));
        assert!(!leaves("tauri://localhost/index.html"));
        assert!(!leaves("http://localhost:1430/"));
        assert!(!leaves("http://127.0.0.1:9129/dashboard"));
        assert!(!leaves("about:blank"));
    }

    #[test]
    fn reads_what_a_page_script_returns() {
        assert_eq!(
            decode_eval(r#""[{\"kind\":\"exit\"}]""#),
            serde_json::json!([{ "kind": "exit" }])
        );
        assert_eq!(decode_eval(r#""null""#), serde_json::Value::Null);
        assert_eq!(decode_eval(""), serde_json::Value::Null);
    }

    #[test]
    fn reads_addresses() {
        assert_eq!(parse_url("example.com", None).unwrap().as_str(), "https://example.com/");
        assert_eq!(
            parse_url("localhost:3000", None).unwrap().as_str(),
            "http://localhost:3000/"
        );
        assert!(
            parse_url("rust traits", None)
                .unwrap()
                .as_str()
                .starts_with("https://duckduckgo.com/?q=rust+traits")
        );
        assert!(parse_url("file:///etc/passwd", None).is_err());
    }

    #[test]
    fn serves_only_inside_the_folder() {
        let dir = std::env::temp_dir().join(format!("ava-serve-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("site")).unwrap();
        std::fs::write(dir.join("site/index.html"), "hi").unwrap();
        std::fs::write(dir.join("a b.css"), "x").unwrap();
        assert_eq!(resolve(&dir, "/site/"), Some(dir.join("site/index.html")));
        assert_eq!(resolve(&dir, "/a%20b.css?v=1"), Some(dir.join("a b.css")));
        assert_eq!(resolve(&dir, "/../etc/passwd"), None);
        assert_eq!(resolve(&dir, "/missing.html"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
