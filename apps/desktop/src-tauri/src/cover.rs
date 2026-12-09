//! A project's cover, the banner above its overview: a pattern in a colour, or an image found on Openverse (openly
//! licensed images from Wikimedia Commons, Flickr and others; no key needed) or linked by its address.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::projects::find;
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Banner {
    /// One of the UI's patterns (`rings`, `dots`, …) in one of its colours (`auto` follows the project).
    Pattern { pattern: String, color: String },
    Image {
        url: String,
        /// Who made it, and where, as the licence asks.
        #[serde(default)]
        credit: Option<String>,
        #[serde(default)]
        credit_url: Option<String>,
    },
}

/// An Openverse search result.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    pub id: String,
    pub title: String,
    pub thumbnail: String,
    /// A size that suits a banner where the host offers one, else the original.
    pub url: String,
    pub creator: Option<String>,
    /// The image's page, with its licence.
    pub landing_url: Option<String>,
    pub license: String,
}

#[tauri::command]
pub fn set_project_banner(store: State<'_, Store>, project_id: String, banner: Option<Banner>) -> Result<Project> {
    if let Some(Banner::Image { url, .. }) = &banner
        && !(url.starts_with("https://") || url.starts_with("http://"))
    {
        return Err("An image address starts with https://.".to_owned());
    }
    store.write(|d| {
        let project = find(d, &project_id)?;
        project.banner = banner;
        Ok(project.clone())
    })
}

#[tauri::command]
pub async fn search_covers(query: String) -> Result<Vec<Cover>> {
    #[derive(Deserialize)]
    struct Response {
        results: Vec<Hit>,
    }
    #[derive(Deserialize)]
    struct Hit {
        id: String,
        #[serde(default)]
        title: Option<String>,
        url: String,
        thumbnail: String,
        #[serde(default)]
        creator: Option<String>,
        #[serde(default)]
        foreign_landing_url: Option<String>,
        #[serde(default)]
        license: String,
        #[serde(default)]
        license_version: Option<String>,
    }
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .user_agent("ava-desktop")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!(
        "https://api.openverse.org/v1/images/?q={}&page_size=30&aspect_ratio=wide&size=large&mature=false",
        encode(query)
    );
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Openverse did not answer: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Openverse answered {}.", response.status()));
    }
    let body: Response = response
        .json()
        .await
        .map_err(|e| format!("Openverse sent something unexpected: {e}"))?;
    Ok(body
        .results
        .into_iter()
        .map(|h| Cover {
            url: banner_size(&h.url),
            title: h.title.unwrap_or_default(),
            thumbnail: h.thumbnail,
            creator: h.creator,
            landing_url: h.foreign_landing_url,
            license: match h.license_version {
                Some(v) => format!("CC {} {v}", h.license.to_uppercase()),
                None => format!("CC {}", h.license.to_uppercase()),
            },
            id: h.id,
        })
        .collect())
}

/// Originals run to 6000 pixels: Wikimedia and Flickr serve smaller copies at a known address.
fn banner_size(url: &str) -> String {
    const WIKIMEDIA: &str = "https://upload.wikimedia.org/wikipedia/commons/";
    if let Some(rest) = url.strip_prefix(WIKIMEDIA)
        && let Some((dirs, file)) = rest.rsplit_once('/')
        && !file.to_lowercase().ends_with(".svg")
    {
        return format!("{WIKIMEDIA}thumb/{dirs}/{file}/1920px-{file}");
    }
    if url.contains("staticflickr.com/")
        && let Some(stem) = url.strip_suffix(".jpg")
    {
        // `_b` is 1024 pixels wide: the original's own suffix, if any, is dropped first.
        let stem = match stem.rsplit_once('_') {
            Some((head, size)) if size.len() == 1 => head,
            _ => stem,
        };
        return format!("{stem}_b.jpg");
    }
    url.to_owned()
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".to_owned(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_smaller_copies() {
        assert_eq!(
            banner_size("https://upload.wikimedia.org/wikipedia/commons/a/ac/Brook.jpg"),
            "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ac/Brook.jpg/1920px-Brook.jpg"
        );
        assert_eq!(
            banner_size("https://live.staticflickr.com/65535/123_abc_o.jpg"),
            "https://live.staticflickr.com/65535/123_abc_b.jpg"
        );
        assert_eq!(
            banner_size("https://farm1.staticflickr.com/2/123_abc.jpg"),
            "https://farm1.staticflickr.com/2/123_abc_b.jpg"
        );
        assert_eq!(banner_size("https://example.com/a.png"), "https://example.com/a.png");
    }

    #[test]
    fn reads_banners_as_the_ui_sends_them() {
        let pattern: Banner = serde_json::from_str(r#"{"kind":"pattern","pattern":"dots","color":"blue"}"#).unwrap();
        assert_eq!(
            pattern,
            Banner::Pattern {
                pattern: "dots".into(),
                color: "blue".into()
            }
        );
        let image: Banner =
            serde_json::from_str(r#"{"kind":"image","url":"https://x/y.jpg","creditUrl":"https://x"}"#).unwrap();
        assert_eq!(
            image,
            Banner::Image {
                url: "https://x/y.jpg".into(),
                credit: None,
                credit_url: Some("https://x".into())
            }
        );
    }
}
