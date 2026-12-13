//! The design document: pages of frames, text, shapes, images and icons, stored as JSON (see the spec's "Document and
//! storage"). Nodes live in one flat map and point to each other by id; `validate` keeps those links consistent.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn is_true(v: &bool) -> bool {
    *v
}

fn is_false(v: &bool) -> bool {
    !*v
}

fn is_one(v: &f64) -> bool {
    *v == 1.0
}

fn is_default<T: Default + PartialEq>(v: &T) -> bool {
    *v == T::default()
}

/// A whole design file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Doc {
    pub version: u32,
    pub pages: Vec<Page>,
    #[serde(default)]
    pub nodes: BTreeMap<String, Node>,
    #[serde(default)]
    pub tokens: Tokens,
    /// CSS files of the project that the design's theme is read from.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub theme_files: Vec<String>,
}

/// A page: an ordered list of top-level nodes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub children: Vec<String>,
}

/// Design tokens per theme, named without the leading `--` (`background`, `radius`, …).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    #[serde(default)]
    pub light: BTreeMap<String, String>,
    #[serde(default)]
    pub dark: BTreeMap<String, String>,
}

/// The closed set of node types.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeType {
    Frame,
    Text,
    Rect,
    Ellipse,
    Image,
    Icon,
}

/// How a node's size along one axis is decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SizeMode {
    #[default]
    Fixed,
    Hug,
    Fill,
}

/// Horizontal and vertical size modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sizing {
    #[serde(default)]
    pub h: SizeMode,
    #[serde(default)]
    pub v: SizeMode,
}

/// One colour stop of a gradient; `at` runs from 0 to 1.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stop {
    pub color: String,
    pub at: f64,
}

/// A linear gradient.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gradient {
    pub angle: f64,
    pub stops: Vec<Stop>,
}

/// A fill: a colour (literal or `var(--token)`) or a gradient.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fill {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gradient: Option<Gradient>,
    #[serde(default = "default_one", skip_serializing_if = "is_one")]
    pub opacity: f64,
}

/// Where a stroke sits relative to the node's edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StrokeAlign {
    #[default]
    Inside,
    Center,
    Outside,
}

/// A stroke around a node.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stroke {
    pub color: String,
    pub width: f64,
    #[serde(default)]
    pub align: StrokeAlign,
}

/// A drop or inner shadow.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Shadow {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub blur: f64,
    #[serde(default)]
    pub spread: f64,
    pub color: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub inset: bool,
}

/// Whether a frame lays its children out with flexbox or leaves them where they are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LayoutMode {
    #[default]
    Flex,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Row,
    #[default]
    Column,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    #[default]
    Start,
    Center,
    End,
    Stretch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Justify {
    #[default]
    Start,
    Center,
    End,
    Between,
}

/// A frame's layout. `padding` is top, right, bottom, left.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    #[serde(default)]
    pub mode: LayoutMode,
    #[serde(default)]
    pub direction: Direction,
    #[serde(default)]
    pub gap: f64,
    #[serde(default)]
    pub padding: [f64; 4],
    #[serde(default)]
    pub align: Align,
    #[serde(default)]
    pub justify: Justify,
    #[serde(default, skip_serializing_if = "is_false")]
    pub wrap: bool,
}

/// A text node's font.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Font {
    pub family: String,
    pub size: f64,
    pub weight: u16,
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub letter_spacing: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageFit {
    Cover,
    Contain,
    Fill,
}

/// One element of the design. Every field but `id` and `type` is optional in the file; defaults are left out when
/// writing so files stay small and diffs stay readable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub r#type: NodeType,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// The containing frame; `None` for a page's top-level nodes.
    #[serde(default)]
    pub parent: Option<String>,
    /// Frames only. The order is the z-order and the flex order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "is_default")]
    pub sizing: Sizing,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_height: Option<f64>,
    /// Taken out of its parent's flex flow and placed by `x` and `y`.
    #[serde(default, skip_serializing_if = "is_false")]
    pub absolute: bool,
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub visible: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub locked: bool,
    #[serde(default = "default_one", skip_serializing_if = "is_one")]
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fills: Vec<Fill>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub strokes: Vec<Stroke>,
    /// Corner radii: top-left, top-right, bottom-right, bottom-left.
    #[serde(default, skip_serializing_if = "is_default")]
    pub radius: [f64; 4],
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shadows: Vec<Shadow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<Layout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<Font>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_align: Option<TextAlign>,
    /// An image's file, relative to the repository, under `design/assets/`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<ImageFit>,
    /// A `@getnothing/icons` icon's name (`shopping-cart`); a design made before it may hold a Lucide one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_stroke: Option<f64>,
}

/// The shadcn "neutral" theme, as oklch strings, for a design that has no theme of its own.
pub fn default_tokens() -> Tokens {
    let set = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    };
    Tokens {
        light: set(&[
            ("background", "oklch(1 0 0)"),
            ("foreground", "oklch(0.145 0 0)"),
            ("primary", "oklch(0.205 0 0)"),
            ("primary-foreground", "oklch(0.985 0 0)"),
            ("muted", "oklch(0.97 0 0)"),
            ("muted-foreground", "oklch(0.556 0 0)"),
            ("border", "oklch(0.922 0 0)"),
            ("accent", "oklch(0.97 0 0)"),
            ("destructive", "oklch(0.577 0.245 27.325)"),
            ("radius", "0.625rem"),
            ("font-sans", "ui-sans-serif, system-ui, sans-serif"),
        ]),
        dark: set(&[
            ("background", "oklch(0.145 0 0)"),
            ("foreground", "oklch(0.985 0 0)"),
            ("primary", "oklch(0.922 0 0)"),
            ("primary-foreground", "oklch(0.205 0 0)"),
            ("muted", "oklch(0.269 0 0)"),
            ("muted-foreground", "oklch(0.708 0 0)"),
            ("border", "oklch(1 0 0 / 10%)"),
            ("accent", "oklch(0.269 0 0)"),
            ("destructive", "oklch(0.704 0.191 22.216)"),
            ("radius", "0.625rem"),
            ("font-sans", "ui-sans-serif, system-ui, sans-serif"),
        ]),
    }
}

impl Default for Doc {
    fn default() -> Self {
        Self::new()
    }
}

impl Doc {
    /// An empty design: one blank page and the default tokens.
    pub fn new() -> Doc {
        Doc {
            version: 1,
            pages: vec![Page {
                id: "page-1".into(),
                name: "Page 1".into(),
                children: Vec::new(),
            }],
            nodes: BTreeMap::new(),
            tokens: default_tokens(),
            theme_files: Vec::new(),
        }
    }

    /// Checks that the links between pages and nodes agree and that the node's own fields make sense. The error names
    /// the node and the problem.
    pub fn validate(&self) -> Result<(), String> {
        if self.pages.is_empty() {
            return Err("The design has no pages.".into());
        }
        let mut page_ids = BTreeSet::new();
        for page in &self.pages {
            if !page_ids.insert(page.id.as_str()) {
                return Err(format!("Page id \"{}\" is used twice.", page.id));
            }
        }

        // Every place a node id is listed as a child, page lists included, counted once per listing.
        let mut listed: BTreeMap<&str, usize> = BTreeMap::new();

        for (key, node) in &self.nodes {
            if &node.id != key {
                return Err(format!(
                    "Node \"{key}\" is stored under a different id (\"{}\").",
                    node.id
                ));
            }
            if !node.children.is_empty() && node.r#type != NodeType::Frame {
                return Err(format!("Node \"{key}\" has children but is not a frame."));
            }
            for child_id in &node.children {
                let Some(child) = self.nodes.get(child_id) else {
                    return Err(format!(
                        "Node \"{key}\" lists a child \"{child_id}\" that does not exist."
                    ));
                };
                if child.parent.as_deref() != Some(key.as_str()) {
                    return Err(format!(
                        "Node \"{child_id}\" is listed as a child of \"{key}\" but its parent is {}.",
                        describe_parent(&child.parent)
                    ));
                }
                *listed.entry(child_id.as_str()).or_default() += 1;
            }
            if node.r#type == NodeType::Text && node.text.is_none() {
                return Err(format!("Text node \"{key}\" has no text."));
            }
            if let Some(src) = &node.src {
                check_asset_path(key, src)?;
            }
        }

        for page in &self.pages {
            for child_id in &page.children {
                let Some(child) = self.nodes.get(child_id) else {
                    return Err(format!(
                        "Page \"{}\" lists a node \"{child_id}\" that does not exist.",
                        page.id
                    ));
                };
                if child.parent.is_some() {
                    return Err(format!(
                        "Node \"{child_id}\" is listed on page \"{}\" but is nested in {}.",
                        page.id,
                        describe_parent(&child.parent)
                    ));
                }
                *listed.entry(child_id.as_str()).or_default() += 1;
            }
        }

        for (key, node) in &self.nodes {
            match listed.get(key.as_str()).copied().unwrap_or(0) {
                1 => {}
                0 => {
                    return Err(match &node.parent {
                        Some(p) => format!("Node \"{key}\" says its parent is \"{p}\" but \"{p}\" does not list it."),
                        None => format!("Node \"{key}\" is not on any page."),
                    });
                }
                n => {
                    return Err(format!(
                        "Node \"{key}\" is listed {n} times (in a page or a frame's children)."
                    ));
                }
            }
        }

        // Parent links can still form a loop that no page reaches, so walk up from every node.
        for key in self.nodes.keys() {
            let mut seen = BTreeSet::new();
            let mut at = key.as_str();
            while let Some(parent) = self.nodes.get(at).and_then(|n| n.parent.as_deref()) {
                if !seen.insert(at) {
                    return Err(format!("Node \"{key}\" is part of a cycle."));
                }
                at = parent;
            }
        }
        Ok(())
    }

    /// The top-level node (the screen) that contains `id`, or `id` itself when it is top-level.
    pub fn screen_of(&self, id: &str) -> Option<&str> {
        let mut at = self.nodes.get(id)?;
        // The bound stops a corrupt document with a cycle from looping forever.
        for _ in 0..=self.nodes.len() {
            match at.parent.as_deref() {
                None => return Some(at.id.as_str()),
                Some(parent) => at = self.nodes.get(parent)?,
            }
        }
        None
    }

    /// `id` and all its descendants, depth-first, `id` first, children in order.
    pub fn subtree(&self, id: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut stack = vec![id.to_string()];
        while let Some(current) = stack.pop() {
            let Some(node) = self.nodes.get(&current) else {
                continue;
            };
            // Guards against a cycle in a document that was not validated.
            if out.contains(&current) {
                continue;
            }
            stack.extend(node.children.iter().rev().cloned());
            out.push(current);
        }
        out
    }
}

fn describe_parent(parent: &Option<String>) -> String {
    match parent {
        Some(p) => format!("\"{p}\""),
        None => "none".into(),
    }
}

/// An image must point into `design/assets/` of the repository, never outside it.
fn check_asset_path(id: &str, src: &str) -> Result<(), String> {
    if src.starts_with('/') || src.starts_with('\\') || src.contains(':') {
        return Err(format!("Node \"{id}\" has an absolute image path \"{src}\"."));
    }
    if src.split(['/', '\\']).any(|part| part == "..") {
        return Err(format!("Node \"{id}\" has an image path with \"..\" (\"{src}\")."));
    }
    if !src.starts_with("design/assets/") {
        return Err(format!(
            "Node \"{id}\" has an image path outside design/assets/ (\"{src}\")."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc(nodes: serde_json::Value, page_children: &[&str]) -> Doc {
        let mut d = Doc::new();
        d.pages[0].children = page_children.iter().map(|s| s.to_string()).collect();
        d.nodes = serde_json::from_value(nodes).unwrap();
        d
    }

    fn err(d: &Doc) -> String {
        d.validate().unwrap_err()
    }

    #[test]
    fn new_doc_round_trips() {
        let d = Doc::new();
        let text = serde_json::to_string_pretty(&d).unwrap();
        let back: Doc = serde_json::from_str(&text).unwrap();
        assert_eq!(d, back);
        assert_eq!(back.pages.len(), 1);
        assert_eq!(back.pages[0].name, "Page 1");
        assert_eq!(back.tokens.light["background"], "oklch(1 0 0)");
        assert!(back.tokens.dark.contains_key("font-sans"));
        assert!(back.validate().is_ok());
    }

    #[test]
    fn spec_example_parses() {
        let text = r#"{
          "version": 1,
          "pages": [{ "id": "p1", "name": "App", "children": ["s1", "s2"] }],
          "nodes": {
            "s1": {
              "id": "s1", "type": "frame", "name": "Login", "parent": null,
              "x": 0, "y": 0, "width": 390, "height": 844,
              "layout": { "mode": "flex", "direction": "column", "gap": 16,
                "padding": [24, 24, 24, 24], "align": "stretch", "justify": "start", "wrap": false },
              "fills": [{ "color": "var(--background)" }],
              "radius": [0, 0, 0, 0],
              "children": ["t1"]
            },
            "t1": {
              "id": "t1", "type": "text", "parent": "s1", "text": "Welcome back",
              "font": { "family": "var(--font-sans)", "size": 24, "weight": 600, "lineHeight": 1.2 },
              "fills": [{ "color": "var(--foreground)" }],
              "sizing": { "h": "fill", "v": "hug" }
            },
            "s2": { "id": "s2", "type": "frame", "parent": null }
          }
        }"#;
        let d: Doc = serde_json::from_str(text).unwrap();
        assert!(d.validate().is_ok(), "{:?}", d.validate());
        // The example has no tokens: none is an empty theme.
        assert!(d.tokens.light.is_empty() && d.tokens.dark.is_empty());
        let t1 = &d.nodes["t1"];
        assert_eq!(t1.sizing.h, SizeMode::Fill);
        assert_eq!(t1.sizing.v, SizeMode::Hug);
        assert!(t1.visible);
        assert_eq!(t1.opacity, 1.0);
        assert_eq!(t1.font.as_ref().unwrap().line_height, Some(1.2));
        assert_eq!(d.nodes["s1"].layout.as_ref().unwrap().gap, 16.0);
    }

    #[test]
    fn defaults_are_left_out_when_writing() {
        let d = doc(json!({ "a": { "id": "a", "type": "rect" } }), &["a"]);
        let v = serde_json::to_value(&d.nodes["a"]).unwrap();
        assert_eq!(v, json!({ "id": "a", "type": "rect", "parent": null }));
    }

    #[test]
    fn validate_accepts_a_nested_document() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["b"] },
                "b": { "id": "b", "type": "text", "parent": "a", "text": "" },
                "i": { "id": "i", "type": "image", "src": "design/assets/x.png" }
            }),
            &["a", "i"],
        );
        assert!(d.validate().is_ok(), "{:?}", d.validate());
    }

    #[test]
    fn validate_rejects_parent_mismatch() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["b"] },
                "b": { "id": "b", "type": "rect" }
            }),
            &["a", "b"],
        );
        assert!(err(&d).contains("\"b\""));
        // A child that names a parent which does not list it.
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame" },
                "b": { "id": "b", "type": "rect", "parent": "a" }
            }),
            &["a"],
        );
        assert!(err(&d).contains("does not list it"));
    }

    #[test]
    fn validate_rejects_children_on_a_non_frame() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "rect", "children": ["b"] },
                "b": { "id": "b", "type": "rect", "parent": "a" }
            }),
            &["a"],
        );
        assert!(err(&d).contains("not a frame"));
    }

    #[test]
    fn validate_rejects_a_node_listed_twice() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["b", "b"] },
                "b": { "id": "b", "type": "rect", "parent": "a" }
            }),
            &["a"],
        );
        assert!(err(&d).contains("2 times"));
        let d = doc(json!({ "a": { "id": "a", "type": "frame" } }), &["a", "a"]);
        assert!(err(&d).contains("2 times"));
    }

    #[test]
    fn validate_rejects_a_cycle() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "parent": "b", "children": ["b"] },
                "b": { "id": "b", "type": "frame", "parent": "a", "children": ["a"] }
            }),
            &[],
        );
        assert!(err(&d).contains("cycle"));
    }

    #[test]
    fn validate_rejects_no_pages() {
        let mut d = Doc::new();
        d.pages.clear();
        assert!(err(&d).contains("no pages"));
    }

    #[test]
    fn validate_rejects_duplicate_page_ids() {
        let mut d = Doc::new();
        d.pages.push(d.pages[0].clone());
        assert!(err(&d).contains("page-1"));
        assert!(err(&d).contains("twice"));
    }

    #[test]
    fn validate_rejects_a_top_level_node_not_in_a_page() {
        let d = doc(json!({ "a": { "id": "a", "type": "frame" } }), &[]);
        assert!(err(&d).contains("not on any page"));
    }

    #[test]
    fn validate_rejects_a_nested_node_on_a_page() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["b"] },
                "b": { "id": "b", "type": "rect", "parent": "a" }
            }),
            &["a", "b"],
        );
        assert!(err(&d).contains("nested"));
    }

    #[test]
    fn validate_rejects_bad_image_paths() {
        for src in [
            "assets/x.png",
            "design/assets/../../secret.png",
            "/etc/passwd",
            "../design/assets/x.png",
            "design/other/x.png",
        ] {
            let d = doc(json!({ "a": { "id": "a", "type": "image", "src": src } }), &["a"]);
            assert!(err(&d).contains("image path"), "{src}");
        }
    }

    #[test]
    fn validate_rejects_text_without_text() {
        let d = doc(json!({ "a": { "id": "a", "type": "text" } }), &["a"]);
        assert!(err(&d).contains("no text"));
    }

    #[test]
    fn subtree_is_depth_first() {
        let d = doc(
            json!({
                "a": { "id": "a", "type": "frame", "children": ["b", "d"] },
                "b": { "id": "b", "type": "frame", "parent": "a", "children": ["c"] },
                "c": { "id": "c", "type": "rect", "parent": "b" },
                "d": { "id": "d", "type": "rect", "parent": "a" }
            }),
            &["a"],
        );
        assert_eq!(d.subtree("a"), ["a", "b", "c", "d"]);
        assert_eq!(d.subtree("b"), ["b", "c"]);
        assert_eq!(d.screen_of("c"), Some("a"));
        assert_eq!(d.screen_of("a"), Some("a"));
        assert_eq!(d.screen_of("zzz"), None);
    }
}
