//! Notes on elements of a page in the built-in browser, sent to an agent as one message. The picking happens in the
//! page (`src/lib/annotator.js`, run there through `browser_eval`); this writes what was picked as Markdown.

use std::collections::BTreeMap;

use serde::Deserialize;

/// An element of a page and what should change about it, as the page's picker describes it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Annotation {
    pub url: String,
    pub title: String,
    pub note: String,
    pub selector: String,
    pub tag: String,
    pub element_id: Option<String>,
    pub classes: Vec<String>,
    pub text: Option<String>,
    pub attributes: BTreeMap<String, String>,
    pub rect: Rect,
    /// The component that renders it, and where it is written (`src/Card.tsx:42`), when the page says so.
    pub component: Option<String>,
    pub source: Option<String>,
}

/// In page pixels, from the top left of the document.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The message for the agent: the page, then each note with the element it is about.
#[tauri::command]
pub fn annotations_message(annotations: Vec<Annotation>) -> String {
    message(&annotations)
}

fn message(annotations: &[Annotation]) -> String {
    let mut pages: Vec<(&str, &str)> = Vec::new();
    for a in annotations {
        if !pages.iter().any(|(url, _)| *url == a.url) {
            pages.push((&a.url, &a.title));
        }
    }
    let mut out = String::new();
    match pages.as_slice() {
        [] => return out,
        [(url, title)] => out.push_str(&format!(
            "Changes to make, picked on {} in AVA's browser:\n",
            page(url, title)
        )),
        _ => out.push_str(&format!(
            "Changes to make, picked on {} pages in AVA's browser:\n",
            pages.len()
        )),
    }
    for (url, title) in &pages {
        if pages.len() > 1 {
            out.push_str(&format!("\n## {}\n", page(url, title)));
        }
        for (i, a) in annotations.iter().enumerate().filter(|(_, a)| a.url == *url) {
            out.push_str(&format!("\n{}. {}\n", i + 1, flat(&a.note, 2000)));
            out.push_str(&format!("   - Element: {}\n", element(a)));
            out.push_str(&format!("   - Selector: {}\n", code(&a.selector)));
            if let Some(source) = a.source.as_deref().filter(|s| !s.is_empty()) {
                out.push_str(&format!("   - Source: {}\n", code(source)));
            }
            let r = a.rect;
            out.push_str(&format!(
                "   - Box: {}×{} at {}, {} (page pixels)\n",
                r.width.round(),
                r.height.round(),
                r.x.round(),
                r.y.round()
            ));
        }
    }
    out
}

fn page(url: &str, title: &str) -> String {
    let title = flat(title, 80);
    if title.is_empty() {
        url.to_owned()
    } else {
        format!("{url} ({title})")
    }
}

/// `<ProductCard> button.add "Add to cart", aria-label="Add Aurora lamp to cart"`.
fn element(a: &Annotation) -> String {
    let mut tag = a.tag.clone();
    match a.element_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => tag.push_str(&format!("#{id}")),
        None => a.classes.iter().take(3).for_each(|c| tag.push_str(&format!(".{c}"))),
    }
    let mut out = match a.component.as_deref().filter(|c| !c.is_empty()) {
        Some(component) => format!("<{component}> {}", code(&tag)),
        None => code(&tag),
    };
    let text = a.text.as_deref().map(|t| flat(t, 80)).unwrap_or_default();
    if !text.is_empty() {
        out.push_str(&format!(" \"{text}\""));
    }
    for (name, value) in &a.attributes {
        // The title often repeats the text; the rest says what the element is for.
        if name == "title" && flat(value, 80) == text {
            continue;
        }
        out.push_str(&format!(", {name}=\"{}\"", flat(value, 100)));
    }
    out
}

/// One line, at most `max` characters.
fn flat(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let mut cut: String = line.chars().take(max.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// Inline code that holds backticks too.
fn code(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest + 1);
    let pad = if text.starts_with('`') || text.ends_with('`') {
        " "
    } else {
        ""
    };
    format!("{fence}{pad}{text}{pad}{fence}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn button() -> Annotation {
        Annotation {
            url: "http://localhost:3000/".into(),
            title: "Halden Store".into(),
            note: "Use the accent colour,\n like the other primary buttons".into(),
            selector: "article:nth-of-type(2) > button.add".into(),
            tag: "button".into(),
            classes: vec!["add".into(), "primary".into()],
            text: Some("Add to cart".into()),
            attributes: BTreeMap::from([("aria-label".into(), "Add Aurora lamp to cart".into())]),
            rect: Rect {
                x: 412.4,
                y: 980.0,
                width: 120.0,
                height: 36.0,
            },
            component: Some("ProductCard".into()),
            source: Some("src/components/ProductCard.tsx:42".into()),
            ..Annotation::default()
        }
    }

    #[test]
    fn writes_one_page_as_a_numbered_list() {
        let heading = Annotation {
            note: "Shorter: “Lamps” is enough".into(),
            selector: "h1#title".into(),
            tag: "h1".into(),
            element_id: Some("title".into()),
            text: Some("All our lamps".into()),
            ..button()
        };
        let heading = Annotation {
            component: None,
            source: None,
            classes: vec![],
            attributes: BTreeMap::new(),
            ..heading
        };
        assert_eq!(
            message(&[button(), heading]),
            "Changes to make, picked on http://localhost:3000/ (Halden Store) in AVA's browser:\n\
             \n1. Use the accent colour, like the other primary buttons\n\
             \x20  - Element: <ProductCard> `button.add.primary` \"Add to cart\", aria-label=\"Add Aurora lamp to cart\"\n\
             \x20  - Selector: `article:nth-of-type(2) > button.add`\n\
             \x20  - Source: `src/components/ProductCard.tsx:42`\n\
             \x20  - Box: 120×36 at 412, 980 (page pixels)\n\
             \n2. Shorter: “Lamps” is enough\n\
             \x20  - Element: `h1#title` \"All our lamps\"\n\
             \x20  - Selector: `h1#title`\n\
             \x20  - Box: 120×36 at 412, 980 (page pixels)\n"
        );
    }

    #[test]
    fn groups_notes_by_page_and_keeps_their_numbers() {
        let checkout = Annotation {
            url: "http://localhost:3000/checkout".into(),
            title: String::new(),
            note: "Align the total right".into(),
            ..button()
        };
        let text = message(&[button(), checkout, button()]);
        assert!(text.starts_with("Changes to make, picked on 2 pages in AVA's browser:\n"));
        let home = text.find("## http://localhost:3000/ (Halden Store)").unwrap();
        let out = text.find("## http://localhost:3000/checkout\n").unwrap();
        assert!(home < text.find("\n1. ").unwrap() && text.find("\n3. ").unwrap() < out);
        assert!(out < text.find("\n2. Align the total right").unwrap());
        assert_eq!(message(&[]), "");
    }

    #[test]
    fn quotes_code_and_cuts_long_text() {
        assert_eq!(code("a > b"), "`a > b`");
        assert_eq!(code("x`y"), "``x`y``");
        assert_eq!(code("`x"), "`` `x ``");
        assert_eq!(flat("  one\n\ttwo  ", 20), "one two");
        assert_eq!(flat("abcdef", 4), "abc…");
    }

    /// The page's picker builds its selectors in JavaScript: run it with Node on a small document, when Node is here.
    #[test]
    fn page_picker_builds_short_unique_selectors() {
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/annotator.js");
        let harness = concat!(env!("CARGO_MANIFEST_DIR"), "/resources/annotator-test.mjs");
        let Ok(out) = std::process::Command::new("node").arg(harness).arg(script).output() else {
            eprintln!("No Node on this machine: the page picker's selectors are not tested.");
            return;
        };
        assert!(
            out.status.success(),
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }
}
