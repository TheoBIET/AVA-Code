//! The admin console (`apps/console`), built into the binary: `index.html` at `/` and under `/console/`, its files
//! under `/assets/`. A server built without the console (its `dist` missing) keeps the plain HTML pages.

use axum::body::Body;
use axum::extract::Path;
use axum::http::header::{
    CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS,
};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};

#[derive(rust_embed::Embed)]
#[folder = "../console/dist"]
#[allow_missing = true]
struct Console;

/// The console's own: scripts and styles from the server only, avatars from GitHub.
const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
                   img-src 'self' https://avatars.githubusercontent.com data:; connect-src 'self'; \
                   frame-ancestors 'none'; form-action 'self'; base-uri 'none'";

/// Whether this build carries the console.
pub fn built() -> bool {
    Console::get("index.html").is_some()
}

fn kind(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "json" | "map" => "application/json",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn file(path: &str, cache: &'static str) -> Response {
    let Some(content) = Console::get(path) else {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    };
    let mut response = Response::new(Body::from(content.data.into_owned()));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(kind(path)));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    if path.ends_with(".html") {
        headers.insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    }
    response
}

/// The console's page, for every route of its own: it reads the path itself.
pub async fn index() -> Response {
    file("index.html", "no-cache")
}

/// A built file: named by its hash, so cached for good.
pub async fn asset(Path(path): Path<String>) -> Response {
    file(&format!("assets/{path}"), "public, max-age=31536000, immutable")
}

/// A file at the console's root (its icon).
pub async fn root_file(Path(name): Path<String>) -> Response {
    if name.contains('/') || !name.contains('.') {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    file(&name, "public, max-age=3600")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn types_by_extension() {
        assert_eq!(kind("assets/index-abc.js"), "text/javascript; charset=utf-8");
        assert_eq!(kind("index.html"), "text/html; charset=utf-8");
        assert_eq!(kind("x"), "application/octet-stream");
    }
}
