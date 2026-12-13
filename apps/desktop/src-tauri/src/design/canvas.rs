//! The canvas model: pages of sections, frames (live routes of the running app) and images, plus comments, picks and
//! proofs. Pure data and validation; the file is `.ava/design/canvas.json` of the project.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const CANVAS_FILE: &str = ".ava/design/canvas.json";
pub const CAPTURES_DIR: &str = ".ava/design/captures";
pub const ASSETS_DIR: &str = ".ava/design/assets";
pub const VERSION: u32 = 1;

const MAX_FRAMES: usize = 400;
pub const MAX_NAME: usize = 120;
pub const MAX_VARIANT: usize = 24;
pub const MAX_BODY: usize = 10_000;
pub const MAX_URL: usize = 2048;

fn is_false(b: &bool) -> bool {
    !*b
}

fn version() -> u32 {
    VERSION
}

/// The canvas colour: AVA's own, a light or dark grey, or a custom `#rrggbb`.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Background {
    #[default]
    Auto,
    Light,
    Dark,
    Custom(String),
}

impl TryFrom<String> for Background {
    type Error = String;
    fn try_from(s: String) -> Result<Self, String> {
        match s.as_str() {
            "auto" => Ok(Background::Auto),
            "light" => Ok(Background::Light),
            "dark" => Ok(Background::Dark),
            _ => {
                let hex = s.strip_prefix('#').unwrap_or("");
                if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    Ok(Background::Custom(s))
                } else {
                    Err(format!("background {s:?} must be auto, light, dark or #rrggbb"))
                }
            }
        }
    }
}

impl From<Background> for String {
    fn from(b: Background) -> String {
        match b {
            Background::Auto => "auto".into(),
            Background::Light => "light".into(),
            Background::Dark => "dark".into(),
            Background::Custom(c) => c,
        }
    }
}

// serde's `try_from`/`into` need the type itself to carry the attributes, so the enum is mirrored by a wrapper-free
// impl below.
impl Serialize for Background {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&String::from(self.clone()))
    }
}

impl<'de> Deserialize<'de> for Background {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Background::try_from(s).map_err(serde::de::Error::custom)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Canvas {
    #[serde(default = "version")]
    pub version: u32,
    #[serde(default)]
    pub background: Background,
    #[serde(default)]
    pub pages: Vec<Page>,
    /// Section id to the frame picked in it.
    #[serde(default)]
    pub picks: BTreeMap<String, String>,
    #[serde(default)]
    pub comments: Vec<Comment>,
    #[serde(default)]
    pub proofs: Vec<Proof>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub sections: Vec<Section>,
    pub frames: Vec<Frame>,
    pub images: Vec<ImageRef>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Section {
    pub id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Frame {
    pub id: String,
    pub name: String,
    pub url: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub twin_of: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ImageRef {
    pub id: String,
    pub name: String,
    pub file: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub z: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(skip_serializing_if = "is_false")]
    pub locked: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What a comment points at in the page: the element's facts, with its box in document coordinates.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Anchor {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    pub owners: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub rect: Rect,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Comment {
    pub id: String,
    pub frame: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<Anchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capture: Option<String>,
    pub author: String,
    pub body: String,
    pub at: u64,
    pub replies: Vec<Reply>,
    #[serde(skip_serializing_if = "is_false")]
    pub resolved: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Reply {
    pub id: String,
    pub author: String,
    pub body: String,
    pub at: u64,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Proof {
    pub id: String,
    pub frame: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub before: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub author: String,
    pub at: u64,
}

pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub width: f64,
    pub height: f64,
}

pub const PRESETS: [Preset; 4] = [
    Preset {
        id: "desktop",
        name: "Desktop",
        width: 1440.0,
        height: 900.0,
    },
    Preset {
        id: "laptop",
        name: "Laptop",
        width: 1280.0,
        height: 800.0,
    },
    Preset {
        id: "tablet",
        name: "Tablet",
        width: 834.0,
        height: 1194.0,
    },
    Preset {
        id: "phone",
        name: "Phone",
        width: 390.0,
        height: 844.0,
    },
];

pub const DEFAULT_PRESET: &str = "desktop";

pub fn preset(id: &str) -> Option<&'static Preset> {
    PRESETS.iter().find(|p| p.id == id)
}

/// The preset a new frame's twin gets: a phone beside a wide frame, a desktop beside a narrow one.
pub fn default_twin(width: f64) -> Option<&'static str> {
    if width >= 1024.0 {
        Some("phone")
    } else if width <= 480.0 {
        Some("desktop")
    } else {
        None
    }
}

impl Default for Canvas {
    fn default() -> Self {
        Canvas::new()
    }
}

impl Canvas {
    pub fn new() -> Canvas {
        Canvas {
            version: VERSION,
            background: Background::Auto,
            pages: vec![Page {
                id: "page-1".into(),
                name: "Page 1".into(),
                ..Default::default()
            }],
            picks: BTreeMap::new(),
            comments: Vec::new(),
            proofs: Vec::new(),
        }
    }

    /// The frame's index in its page's list, and the frame.
    pub fn find_frame(&self, id: &str) -> Option<(usize, &Frame)> {
        self.pages
            .iter()
            .find_map(|p| p.frames.iter().enumerate().find(|(_, f)| f.id == id))
    }

    pub fn twins_of(&self, id: &str) -> Vec<&Frame> {
        self.pages
            .iter()
            .flat_map(|p| p.frames.iter())
            .filter(|f| f.twin_of.as_deref() == Some(id))
            .collect()
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.pages.is_empty() {
            return Err("the canvas needs at least one page".into());
        }
        let mut seen = HashSet::new();
        let mut claim = |kind: &str, id: &str| -> Result<(), String> {
            if id.is_empty() {
                return Err(format!("a {kind} has no id"));
            }
            if !seen.insert(id.to_string()) {
                return Err(format!("id {id:?} is used twice ({kind})"));
            }
            Ok(())
        };
        let mut frames = 0;
        for page in &self.pages {
            claim("page", &page.id)?;
            name_ok("page", &page.id, &page.name)?;
            for s in &page.sections {
                claim("section", &s.id)?;
                name_ok("section", &s.id, &s.name)?;
                size_ok("section", &s.id, s.width, s.height, 0.0, 20000.0)?;
            }
            for f in &page.frames {
                frames += 1;
                claim("frame", &f.id)?;
                name_ok("frame", &f.id, &f.name)?;
                size_ok("frame", &f.id, f.width, f.height, 200.0, 4096.0)?;
                url_ok(&f.id, &f.url)?;
                if f.variant.as_ref().is_some_and(|v| v.chars().count() > MAX_VARIANT) {
                    return Err(format!("frame {:?}: variant is longer than {MAX_VARIANT}", f.id));
                }
                if let Some(s) = &f.section
                    && !page.sections.iter().any(|x| &x.id == s)
                {
                    return Err(format!("frame {:?}: section {s:?} is not on its page", f.id));
                }
                if let Some(main_id) = &f.twin_of {
                    let main =
                        page.frames.iter().find(|m| &m.id == main_id).ok_or_else(|| {
                            format!("frame {:?}: twin of {main_id:?}, which is not on its page", f.id)
                        })?;
                    if main.twin_of.is_some() {
                        return Err(format!("frame {:?}: a twin cannot be the main of a twin", f.id));
                    }
                    if main.url != f.url {
                        return Err(format!("frame {:?}: a twin has the url of its main", f.id));
                    }
                }
            }
            for i in &page.images {
                claim("image", &i.id)?;
                name_ok("image", &i.id, &i.name)?;
                size_ok("image", &i.id, i.width, i.height, 0.0, 20000.0)?;
                if !asset_ok(&i.file) {
                    return Err(format!(
                        "image {:?}: file must be in {ASSETS_DIR} as png, jpg, gif, webp or svg",
                        i.id
                    ));
                }
                if let Some(s) = &i.section
                    && !page.sections.iter().any(|x| &x.id == s)
                {
                    return Err(format!("image {:?}: section {s:?} is not on its page", i.id));
                }
            }
        }
        if frames > MAX_FRAMES {
            return Err(format!("the canvas holds at most {MAX_FRAMES} frames"));
        }
        for (section, frame) in &self.picks {
            let on_page = self.pages.iter().any(|p| p.sections.iter().any(|s| &s.id == section));
            if !on_page {
                return Err(format!("pick: no section {section:?}"));
            }
            match self.find_frame(frame) {
                Some((_, f)) if f.section.as_deref() == Some(section) => {}
                _ => return Err(format!("pick: frame {frame:?} is not in section {section:?}")),
            }
        }
        for c in &self.comments {
            claim("comment", &c.id)?;
            if self.find_frame(&c.frame).is_none() {
                return Err(format!("comment {:?}: no frame {:?}", c.id, c.frame));
            }
            if let Some(cap) = &c.capture {
                capture_ok("comment", &c.id, cap)?;
            }
            if c.body.len() > MAX_BODY {
                return Err(format!("comment {:?}: body is longer than {MAX_BODY}", c.id));
            }
            for r in &c.replies {
                claim("reply", &r.id)?;
                if r.body.len() > MAX_BODY {
                    return Err(format!("reply {:?}: body is longer than {MAX_BODY}", r.id));
                }
            }
        }
        for p in &self.proofs {
            claim("proof", &p.id)?;
            if self.find_frame(&p.frame).is_none() {
                return Err(format!("proof {:?}: no frame {:?}", p.id, p.frame));
            }
            capture_ok("proof", &p.id, &p.before)?;
            if let Some(a) = &p.after {
                capture_ok("proof", &p.id, a)?;
            }
        }
        Ok(())
    }
}

fn name_ok(kind: &str, id: &str, name: &str) -> Result<(), String> {
    if name.chars().count() > MAX_NAME {
        return Err(format!("{kind} {id:?}: name is longer than {MAX_NAME}"));
    }
    Ok(())
}

fn size_ok(kind: &str, id: &str, w: f64, h: f64, min: f64, max: f64) -> Result<(), String> {
    let good = |v: f64| v.is_finite() && v > 0.0 && v >= min && v <= max;
    if good(w) && good(h) {
        return Ok(());
    }
    if min > 0.0 {
        Err(format!(
            "{kind} {id:?}: width and height must be between {min} and {max}"
        ))
    } else {
        Err(format!(
            "{kind} {id:?}: width and height must be above 0 and at most {max}"
        ))
    }
}

fn url_ok(id: &str, url: &str) -> Result<(), String> {
    let bad = !url.starts_with('/')
        || url.starts_with("//")
        || url.len() > MAX_URL
        || url.chars().any(|c| c.is_whitespace() || c.is_control());
    if bad {
        return Err(format!(
            "frame {id:?}: url must be a path starting with a single / (no spaces, at most {MAX_URL} bytes)"
        ));
    }
    Ok(())
}

fn file_in(dir: &str, file: &str, exts: &[&str]) -> bool {
    let Some(rest) = file.strip_prefix(dir).and_then(|r| r.strip_prefix('/')) else {
        return false;
    };
    let Some((stem, ext)) = rest.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && exts.contains(&ext)
}

fn capture_ok(kind: &str, id: &str, file: &str) -> Result<(), String> {
    if file_in(CAPTURES_DIR, file, &["png"]) {
        Ok(())
    } else {
        Err(format!("{kind} {id:?}: capture must be a png in {CAPTURES_DIR}"))
    }
}

fn asset_ok(file: &str) -> bool {
    file_in(ASSETS_DIR, file, &["png", "jpg", "jpeg", "gif", "webp", "svg"])
}

#[cfg(test)]
pub(crate) fn test_frame(id: &str, x: f64, y: f64) -> Frame {
    Frame {
        id: id.into(),
        name: id.into(),
        url: "/".into(),
        x,
        y,
        width: 1440.0,
        height: 900.0,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_frame(f: Frame) -> Canvas {
        let mut c = Canvas::new();
        c.pages[0].frames.push(f);
        c
    }

    #[test]
    fn a_new_canvas_has_one_page_and_validates() {
        let c = Canvas::new();
        assert_eq!(c.pages.len(), 1);
        c.validate().unwrap();
    }

    #[test]
    fn background_reads_and_writes_its_four_forms() {
        for s in ["\"auto\"", "\"light\"", "\"dark\"", "\"#26272b\""] {
            let b: Background = serde_json::from_str(s).unwrap();
            assert_eq!(serde_json::to_string(&b).unwrap(), s);
        }
        assert!(serde_json::from_str::<Background>("\"red\"").is_err());
        assert!(serde_json::from_str::<Background>("\"#12345\"").is_err());
    }

    #[test]
    fn an_old_file_without_optional_fields_loads() {
        let c: Canvas = serde_json::from_str(r#"{"pages":[{"id":"p","name":"Page 1"}]}"#).unwrap();
        assert_eq!(c.background, Background::Auto);
        c.validate().unwrap();
    }

    #[test]
    fn validate_refuses_bad_urls_sizes_and_paths() {
        let bad_url = |u: &str| {
            let mut f = test_frame("f1", 0.0, 0.0);
            f.url = u.into();
            with_frame(f).validate().unwrap_err()
        };
        assert!(bad_url("https://evil.example/x").contains("must be a path"));
        assert!(bad_url("//x").contains("must be a path"));
        assert!(bad_url("/a b").contains("must be a path"));

        let mut f = test_frame("f1", 0.0, 0.0);
        f.width = 100.0;
        assert!(with_frame(f).validate().unwrap_err().contains("200"));

        let mut c = with_frame(test_frame("f1", 0.0, 0.0));
        c.comments.push(Comment {
            id: "c1".into(),
            frame: "f1".into(),
            capture: Some("../../.ssh/id_rsa".into()),
            ..Default::default()
        });
        assert!(c.validate().unwrap_err().contains(".ava/design/captures"));

        let mut c = Canvas::new();
        c.pages[0].images.push(ImageRef {
            id: "i1".into(),
            file: "/etc/passwd".into(),
            width: 10.0,
            height: 10.0,
            ..Default::default()
        });
        assert!(c.validate().unwrap_err().contains(".ava/design/assets"));

        let mut c = with_frame(test_frame("f1", 0.0, 0.0));
        c.pages[0].sections.push(Section {
            id: "f1".into(),
            width: 10.0,
            height: 10.0,
            ..Default::default()
        });
        assert!(c.validate().unwrap_err().contains("f1"));
    }

    #[test]
    fn validate_accepts_good_paths_and_refuses_twin_chains() {
        let mut c = with_frame(test_frame("f1", 0.0, 0.0));
        c.comments.push(Comment {
            id: "c1".into(),
            frame: "f1".into(),
            capture: Some(".ava/design/captures/a_b-1.png".into()),
            ..Default::default()
        });
        c.validate().unwrap();
        let mut t = test_frame("f2", 0.0, 0.0);
        t.twin_of = Some("f1".into());
        c.pages[0].frames.push(t);
        c.validate().unwrap();
        let mut t2 = test_frame("f3", 0.0, 0.0);
        t2.twin_of = Some("f2".into());
        c.pages[0].frames.push(t2);
        assert!(c.validate().unwrap_err().contains("twin"));
    }

    #[test]
    fn presets_and_default_twins() {
        assert_eq!(preset("phone").unwrap().width, 390.0);
        assert!(preset("nope").is_none());
        assert_eq!(default_twin(1440.0), Some("phone"));
        assert_eq!(default_twin(390.0), Some("desktop"));
        assert_eq!(default_twin(834.0), None);
    }
}
