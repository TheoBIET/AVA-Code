//! A project's website, and its favicon as the project's logo.
//!
//! The icon is fetched once, when the website is set, and kept in `ava.json` as a `data:` URL: the UI never loads
//! remote images (the CSP allows `data:`), and the logo stays when offline.

use std::time::Duration;

use base64::Engine;
use reqwest::Url;
use tauri::State;

use crate::projects::find;
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// Icons larger than this are skipped: a logo, not a download.
const MAX_ICON_BYTES: usize = 512 * 1024;

/// Links a website to the project, `None` or blank unlinks it. Answers at once: the logo comes from
/// [`fetch_project_icon`], which the UI calls next.
#[tauri::command]
pub fn set_project_website(store: State<'_, Store>, project_id: String, url: Option<String>) -> Result<Project> {
    let website = url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(normalize)
        .transpose()?;
    let website = website.map(|u| u.to_string());
    store.write(|d| {
        let project = find(d, &project_id)?;
        if project.website != website {
            project.icon = None;
        }
        project.website = website;
        Ok(project.clone())
    })
}

/// Fetches the favicon of the project's website as its logo. A failed fetch keeps the current logo.
#[tauri::command]
pub async fn fetch_project_icon(store: State<'_, Store>, project_id: String) -> Result<Project> {
    let website = store.read(|d| {
        d.projects
            .iter()
            .find(|p| p.id == project_id)
            .map(|p| p.website.clone())
    });
    let Some(website) = website else {
        return Err(format!("project {project_id} not found"));
    };
    let icon = match website.as_deref().map(Url::parse) {
        Some(Ok(url)) => fetch_icon(&url).await,
        _ => None,
    };
    store.write(|d| {
        let project = find(d, &project_id)?;
        // The website may have changed while the icon was on its way.
        if icon.is_some() && project.website == website {
            project.icon = icon;
        }
        Ok(project.clone())
    })
}

/// The icon of any site, for a link on the user's page; `None` when the site has none.
#[tauri::command]
pub async fn link_icon(url: String) -> Option<String> {
    let url = normalize(&url).ok()?;
    let site = url.join("/").ok()?;
    fetch_icon(&site).await
}

/// `acme.dev` and `https://acme.dev/` both give `https://acme.dev/`.
fn normalize(input: &str) -> Result<Url> {
    let with_scheme = if input.contains("://") {
        input.to_owned()
    } else {
        format!("https://{input}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| format!("“{input}” is not a website address."))?;
    match (url.scheme(), url.host_str()) {
        ("http" | "https", Some(host)) if host.contains('.') || host == "localhost" => Ok(url),
        _ => Err(format!("“{input}” is not a website address.")),
    }
}

/// The site's declared icon (the largest `apple-touch-icon` or `icon` link), else `/favicon.ico`, as a `data:` URL.
async fn fetch_icon(site: &Url) -> Option<String> {
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh) AVA Code")
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
        .ok()?;
    let mut candidates = Vec::new();
    if let Ok(page) = client.get(site.clone()).send().await
        && page.status().is_success()
    {
        let base = page.url().clone();
        if let Ok(html) = page.text().await {
            candidates.extend(icon_links(&html).into_iter().filter_map(|href| base.join(&href).ok()));
        }
    }
    candidates.extend(site.join("/favicon.ico").ok());
    for url in candidates {
        if let Some(icon) = download(&client, url).await {
            return Some(icon);
        }
    }
    None
}

async fn download(client: &reqwest::Client, url: Url) -> Option<String> {
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let declared = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or(v).trim().to_owned());
    let bytes = response.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > MAX_ICON_BYTES {
        return None;
    }
    let mime = sniff(&bytes).or(declared.filter(|m| m.starts_with("image/")))?;
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{data}"))
}

/// The image type from the first bytes; servers often send icons as `text/plain` or `application/octet-stream`.
pub(crate) fn sniff(bytes: &[u8]) -> Option<String> {
    let mime = if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if bytes.starts_with(&[0, 0, 1, 0]) {
        "image/x-icon"
    } else if bytes.starts_with(b"\xFF\xD8\xFF") {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if String::from_utf8_lossy(&bytes[..bytes.len().min(512)]).contains("<svg") {
        "image/svg+xml"
    } else {
        return None;
    };
    Some(mime.to_owned())
}

/// The `href`s of the page's icon `<link>`s, the best first: touch icons and larger sizes.
fn icon_links(html: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let mut links: Vec<(u32, String)> = Vec::new();
    let mut rest = 0;
    while let Some(start) = lower[rest..].find("<link") {
        let start = rest + start;
        let end = lower[start..].find('>').map_or(lower.len(), |e| start + e);
        let tag = &html[start..end];
        rest = end;
        let Some(rel) = attribute(tag, "rel").map(|r| r.to_ascii_lowercase()) else {
            continue;
        };
        let Some(href) = attribute(tag, "href") else { continue };
        let rels: Vec<&str> = rel.split_whitespace().collect();
        let score = if rels.contains(&"apple-touch-icon") || rels.contains(&"apple-touch-icon-precomposed") {
            1000
        } else if rels.contains(&"icon") {
            // `sizes="32x32"`: bigger is sharper.
            attribute(tag, "sizes")
                .and_then(|s| s.split(['x', 'X']).next()?.parse().ok())
                .unwrap_or(16)
        } else {
            continue;
        };
        links.push((score, href.to_owned()));
    }
    links.sort_by_key(|l| std::cmp::Reverse(l.0));
    links.into_iter().map(|(_, href)| href.replace("&amp;", "&")).collect()
}

/// An attribute's value in a tag, quoted or not.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(name) {
        let at = from + at;
        from = at + name.len();
        let before = lower[..at].chars().next_back();
        if before.is_some_and(|c| !c.is_whitespace()) {
            continue;
        }
        let Some(value) = lower[from..].trim_start().strip_prefix('=') else {
            continue;
        };
        // `to_ascii_lowercase` keeps byte offsets, so positions in `lower` hold in `tag`.
        let value = value.trim_start();
        let offset = tag.len() - value.len();
        return Some(match value.chars().next()? {
            q @ ('"' | '\'') => {
                let inner = &tag[offset + 1..];
                &inner[..inner.find(q)?]
            }
            _ => {
                let raw = &tag[offset..];
                &raw[..raw.find(|c: char| c.is_whitespace() || c == '/').unwrap_or(raw.len())]
            }
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_addresses() {
        assert_eq!(normalize("acme.dev").unwrap().as_str(), "https://acme.dev/");
        assert_eq!(
            normalize("http://acme.dev/shop").unwrap().as_str(),
            "http://acme.dev/shop"
        );
        assert!(normalize("not a site").is_err());
        assert!(normalize("ftp://acme.dev").is_err());
    }

    #[test]
    fn prefers_touch_icons_then_larger_icons() {
        let html = r#"<head>
            <link rel="stylesheet" href="/a.css">
            <link rel="icon" type="image/png" sizes="16x16" href="/16.png">
            <LINK REL="icon" sizes="32x32" href='/32.png'>
            <link href="/touch.png?v=1&amp;x=2" rel="apple-touch-icon">
        </head>"#;
        assert_eq!(icon_links(html), ["/touch.png?v=1&x=2", "/32.png", "/16.png"]);
    }

    #[test]
    fn sniffs_image_types() {
        assert_eq!(sniff(b"\x89PNG\r\n").as_deref(), Some("image/png"));
        assert_eq!(sniff(b"<?xml?><svg xmlns=").as_deref(), Some("image/svg+xml"));
        assert_eq!(sniff(b"<html>"), None);
    }

    /// A real site: `cargo test -- --ignored`.
    #[test]
    #[ignore = "network"]
    fn fetches_a_real_favicon() {
        let icon = tauri::async_runtime::block_on(fetch_icon(&normalize("github.com").unwrap()));
        assert!(icon.is_some_and(|i| i.starts_with("data:image/")));
    }
}
