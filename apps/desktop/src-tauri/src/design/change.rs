//! Changes to a design document (see the spec's "Changes: one pipeline for agents and hand edits"). Every edit, from
//! an agent or by hand, is a batch of changes applied all-or-nothing; the batch's inverse is built at the same time
//! and drives undo.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::model::{Doc, Node, NodeType, Page};

/// A theme: the light or the dark set of tokens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Light,
    Dark,
}

/// One change to a design. `Add`, `Set`, `Remove` and `Move` keep the tree consistent; `Put`, `Delete` and
/// `SetPages` are raw (no tree upkeep) and serve inverses and the diff of a file changed on disk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    /// Adds a node without children under the frame `parent`, or as a screen on `page` (the first page by default)
    /// when `parent` is `None`. `index` `None` appends.
    Add {
        node: Node,
        #[serde(default)]
        parent: Option<String>,
        #[serde(default)]
        page: Option<String>,
        #[serde(default)]
        index: Option<usize>,
    },
    /// Sets one attribute (its camelCase name in the file) of a node; `null` clears it.
    Set { id: String, attr: String, value: Value },
    /// Removes a node and everything inside it.
    Remove { id: String },
    /// Moves a node under the frame `parent`, or to the top level of `page` when `parent` is `None`.
    Move {
        id: String,
        #[serde(default)]
        parent: Option<String>,
        #[serde(default)]
        page: Option<String>,
        #[serde(default)]
        index: Option<usize>,
    },
    /// Stores a node as it is, replacing the one with its id if there is one.
    Put { node: Node },
    /// Removes exactly one node entry, leaving the lists that name it alone.
    Delete { id: String },
    /// Replaces the pages.
    SetPages { pages: Vec<Page> },
    /// Sets a token of one theme; `None` removes it.
    SetToken {
        mode: Mode,
        name: String,
        #[serde(default)]
        value: Option<String>,
    },
    /// Replaces the CSS files the theme is read from.
    SetThemeFiles { files: Vec<String> },
}

/// The attributes a `Set` can change, by their name in the file.
pub(crate) const ATTRS: &[&str] = &[
    "name",
    "x",
    "y",
    "width",
    "height",
    "sizing",
    "minWidth",
    "maxWidth",
    "minHeight",
    "maxHeight",
    "absolute",
    "visible",
    "locked",
    "opacity",
    "fills",
    "strokes",
    "radius",
    "shadows",
    "layout",
    "text",
    "font",
    "textAlign",
    "src",
    "fit",
    "icon",
    "iconStroke",
];

/// The fields a `Set` cannot change: a node's identity and its place in the tree (a `Move` changes that). Only the
/// tests list them; `Set` refuses them as fields that are not in `ATTRS`.
#[cfg(test)]
const FIXED: &[&str] = &["id", "type", "parent", "children"];

/// Applies `changes` in order to a copy of `doc`. Returns the new document and the inverse batch, in the order to
/// apply it. Nothing is applied when any change fails or when the result does not validate.
pub fn apply_batch(doc: &Doc, changes: &[Change]) -> Result<(Doc, Vec<Change>), String> {
    let mut next = doc.clone();
    // Each change's inverse, built from the document as it was right before that change.
    let mut inverses = Vec::with_capacity(changes.len());
    for change in changes {
        inverses.push(apply(&mut next, change)?);
    }
    // Intermediate states may be inconsistent (a subtree arrives as several changes); only the result must hold.
    next.validate()?;
    Ok((next, inverses.into_iter().rev().flatten().collect()))
}

/// The ids of the nodes a batch adds or changes, each once, in the order they first appear.
pub fn touched(changes: &[Change]) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for change in changes {
        let id = match change {
            Change::Add { node, .. } | Change::Put { node } => &node.id,
            Change::Set { id, .. } | Change::Move { id, .. } => id,
            _ => continue,
        };
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    ids
}

/// Applies one change and returns what undoes it. The undo is made of raw changes (`Put`, `Delete`, `SetPages`)
/// that restore the touched entries verbatim, so it holds whatever the change did.
fn apply(doc: &mut Doc, change: &Change) -> Result<Vec<Change>, String> {
    match change {
        Change::Add {
            node,
            parent,
            page,
            index,
        } => add(doc, node, parent.as_deref(), page.as_deref(), *index),
        Change::Set { id, attr, value } => set(doc, id, attr, value),
        Change::Remove { id } => remove(doc, id),
        Change::Move {
            id,
            parent,
            page,
            index,
        } => move_node(doc, id, parent.as_deref(), page.as_deref(), *index),
        Change::Put { node } => {
            let undo = match doc.nodes.insert(node.id.clone(), node.clone()) {
                Some(old) => Change::Put { node: old },
                None => Change::Delete { id: node.id.clone() },
            };
            Ok(vec![undo])
        }
        Change::Delete { id } => {
            let old = doc.nodes.remove(id).ok_or_else(|| gone(id))?;
            Ok(vec![Change::Put { node: old }])
        }
        Change::SetPages { pages } => {
            let old = std::mem::replace(&mut doc.pages, pages.clone());
            Ok(vec![Change::SetPages { pages: old }])
        }
        Change::SetToken { mode, name, value } => {
            if name.is_empty() {
                return Err("A token needs a name.".into());
            }
            let set = match mode {
                Mode::Light => &mut doc.tokens.light,
                Mode::Dark => &mut doc.tokens.dark,
            };
            let old = match value {
                Some(v) => set.insert(name.clone(), v.clone()),
                None => set.remove(name),
            };
            Ok(vec![Change::SetToken {
                mode: *mode,
                name: name.clone(),
                value: old,
            }])
        }
        Change::SetThemeFiles { files } => {
            let old = std::mem::replace(&mut doc.theme_files, files.clone());
            Ok(vec![Change::SetThemeFiles { files: old }])
        }
    }
}

fn add(
    doc: &mut Doc,
    node: &Node,
    parent: Option<&str>,
    page: Option<&str>,
    index: Option<usize>,
) -> Result<Vec<Change>, String> {
    if node.id.is_empty() {
        return Err("A new node needs an id.".into());
    }
    if doc.nodes.contains_key(&node.id) {
        return Err(format!("Node \"{}\" already exists.", node.id));
    }
    if !node.children.is_empty() {
        return Err(format!(
            "Node \"{}\" is added with children; add it empty, then add each child under it.",
            node.id
        ));
    }
    let mut node = node.clone();
    node.parent = parent.map(Into::into);
    let mut undo = vec![Change::Delete { id: node.id.clone() }];
    match parent {
        Some(parent) => {
            let frame = frame_mut(doc, parent)?;
            undo.push(Change::Put { node: frame.clone() });
            insert_at(&mut frame.children, index, node.id.clone());
        }
        None => {
            let at = page_index(doc, page)?;
            undo.push(Change::SetPages {
                pages: doc.pages.clone(),
            });
            if node.x.is_none() {
                node.x = Some(next_screen_x(doc, at));
            }
            if node.y.is_none() {
                node.y = Some(0.0);
            }
            insert_at(&mut doc.pages[at].children, index, node.id.clone());
        }
    }
    doc.nodes.insert(node.id.clone(), node);
    Ok(undo)
}

/// Where a new screen goes on a page: 80 px right of the rightmost screen, or at 0 on an empty page.
fn next_screen_x(doc: &Doc, page: usize) -> f64 {
    doc.pages[page]
        .children
        .iter()
        .filter_map(|id| doc.nodes.get(id))
        .map(|n| n.x.unwrap_or(0.0) + n.width.unwrap_or(0.0) + 80.0)
        .reduce(f64::max)
        .unwrap_or(0.0)
}

fn set(doc: &mut Doc, id: &str, attr: &str, value: &Value) -> Result<Vec<Change>, String> {
    let node = doc.nodes.get_mut(id).ok_or_else(|| gone(id))?;
    match attr {
        "id" | "type" => return Err(format!("The \"{attr}\" of a node cannot be changed.")),
        "parent" | "children" => {
            return Err(format!(
                "\"{attr}\" cannot be set; move the node to change where it sits."
            ));
        }
        _ if !ATTRS.contains(&attr) => {
            return Err(format!(
                "Unknown attribute \"{attr}\". Known attributes: {}.",
                ATTRS.join(", ")
            ));
        }
        _ => {}
    }
    let Value::Object(mut fields) = serde_json::to_value(&*node).map_err(|e| e.to_string())? else {
        return Err(format!("Node \"{id}\" does not serialize to an object."));
    };
    // Leaving the field out of the JSON gives it its default when parsed back.
    if value.is_null() {
        fields.remove(attr);
    } else {
        fields.insert(attr.into(), value.clone());
    }
    let updated: Node =
        serde_json::from_value(Value::Object(fields)).map_err(|e| format!("Cannot set \"{attr}\" of \"{id}\": {e}"))?;
    let old = std::mem::replace(node, updated);
    Ok(vec![Change::Put { node: old }])
}

fn remove(doc: &mut Doc, id: &str) -> Result<Vec<Change>, String> {
    let parent = doc.nodes.get(id).ok_or_else(|| gone(id))?.parent.clone();
    let mut undo = vec![detach(doc, id, parent.as_deref())?];
    for gone_id in doc.subtree(id) {
        if let Some(old) = doc.nodes.remove(&gone_id) {
            undo.push(Change::Put { node: old });
        }
    }
    Ok(undo)
}

fn move_node(
    doc: &mut Doc,
    id: &str,
    parent: Option<&str>,
    page: Option<&str>,
    index: Option<usize>,
) -> Result<Vec<Change>, String> {
    let node = doc.nodes.get(id).ok_or_else(|| gone(id))?;
    let old_parent = node.parent.clone();
    let mut undo = vec![Change::Put { node: node.clone() }];

    // Check the target before changing anything. The page only matters for a move to the top level; without one,
    // the node stays on the page it is on now.
    let page_at = match parent {
        Some(target) => {
            frame_mut(doc, target)?;
            if doc.subtree(id).iter().any(|n| n == target) {
                return Err(format!(
                    "Node \"{id}\" cannot move inside itself or one of its own children (\"{target}\")."
                ));
            }
            0
        }
        None => match current_page(doc, id) {
            Some(at) if page.is_none() => at,
            _ => page_index(doc, page)?,
        },
    };

    undo.push(detach(doc, id, old_parent.as_deref())?);
    match parent {
        Some(target) => {
            let frame = frame_mut(doc, target)?;
            // Moving within the same frame: its old list is already in the undo.
            if old_parent.as_deref() != Some(target) {
                undo.push(Change::Put { node: frame.clone() });
            }
            insert_at(&mut frame.children, index, id.into());
        }
        None => {
            // Leaving the top level already saved the pages; only a node coming out of a frame needs them saved.
            if old_parent.is_some() {
                undo.push(Change::SetPages {
                    pages: doc.pages.clone(),
                });
            }
            insert_at(&mut doc.pages[page_at].children, index, id.into());
        }
    }
    if let Some(node) = doc.nodes.get_mut(id) {
        node.parent = parent.map(Into::into);
    }
    Ok(undo)
}

/// Takes `id` out of its parent's children (or out of the pages for a screen) and returns what puts it back.
fn detach(doc: &mut Doc, id: &str, parent: Option<&str>) -> Result<Change, String> {
    match parent {
        Some(parent) => {
            let frame = doc.nodes.get_mut(parent).ok_or_else(|| gone(parent))?;
            let undo = Change::Put { node: frame.clone() };
            frame.children.retain(|c| c != id);
            Ok(undo)
        }
        None => {
            let undo = Change::SetPages {
                pages: doc.pages.clone(),
            };
            for page in &mut doc.pages {
                page.children.retain(|c| c != id);
            }
            Ok(undo)
        }
    }
}

/// The frame `id`, refusing a missing node and one that cannot hold others.
fn frame_mut<'a>(doc: &'a mut Doc, id: &str) -> Result<&'a mut Node, String> {
    let node = doc.nodes.get_mut(id).ok_or_else(|| gone(id))?;
    if node.r#type != NodeType::Frame {
        return Err(format!("Node \"{id}\" is not a frame, so it cannot hold other nodes."));
    }
    Ok(node)
}

/// The position of `page` among the pages, or of the first page when it is `None`.
fn page_index(doc: &Doc, page: Option<&str>) -> Result<usize, String> {
    match page {
        None if doc.pages.is_empty() => Err("The design has no pages.".into()),
        None => Ok(0),
        Some(page) => doc
            .pages
            .iter()
            .position(|p| p.id == page)
            .ok_or_else(|| format!("Page \"{page}\" does not exist.")),
    }
}

/// The position of the page that holds `id`, through the screen that contains it.
fn current_page(doc: &Doc, id: &str) -> Option<usize> {
    let screen = doc.screen_of(id)?;
    doc.pages.iter().position(|p| p.children.iter().any(|c| c == screen))
}

/// Inserts at `index`, or appends when it is `None` or past the end.
fn insert_at(list: &mut Vec<String>, index: Option<usize>, id: String) {
    let at = index.map_or(list.len(), |i| i.min(list.len()));
    list.insert(at, id);
}

fn gone(id: &str) -> String {
    format!("Node \"{id}\" no longer exists.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node(v: Value) -> Node {
        serde_json::from_value(v).unwrap()
    }

    /// A page with a screen `s` holding a frame `f` (with a rect `r`) and a text `t`.
    fn sample() -> Doc {
        let mut d = Doc::new();
        d.pages[0].children = vec!["s".into()];
        d.nodes = serde_json::from_value(json!({
            "s": { "id": "s", "type": "frame", "x": 0, "y": 0, "width": 390, "children": ["f", "t"] },
            "f": { "id": "f", "type": "frame", "parent": "s", "children": ["r"] },
            "r": { "id": "r", "type": "rect", "parent": "f" },
            "t": { "id": "t", "type": "text", "parent": "s", "text": "Hi" }
        }))
        .unwrap();
        d.validate().unwrap();
        d
    }

    fn set(id: &str, attr: &str, value: Value) -> Change {
        Change::Set {
            id: id.into(),
            attr: attr.into(),
            value,
        }
    }

    fn mv(id: &str, parent: Option<&str>, index: Option<usize>) -> Change {
        Change::Move {
            id: id.into(),
            parent: parent.map(Into::into),
            page: None,
            index,
        }
    }

    fn add(n: Value, parent: Option<&str>, index: Option<usize>) -> Change {
        Change::Add {
            node: node(n),
            parent: parent.map(Into::into),
            page: None,
            index,
        }
    }

    /// Applies a batch, checks that its inverse brings back `doc`, and returns the new document.
    fn apply_and_check_undo(doc: &Doc, changes: &[Change]) -> Doc {
        let (next, inverse) = apply_batch(doc, changes).unwrap();
        let (back, _) = apply_batch(&next, &inverse).unwrap();
        assert_eq!(&back, doc);
        next
    }

    #[test]
    fn add_then_inverse_restores() {
        let start = Doc::new();
        let next = apply_and_check_undo(
            &start,
            &[
                add(json!({ "id": "s", "type": "frame" }), None, None),
                add(json!({ "id": "a", "type": "text", "text": "A" }), Some("s"), None),
                add(json!({ "id": "b", "type": "rect" }), Some("s"), Some(0)),
            ],
        );
        assert_eq!(next.pages[0].children, ["s"]);
        assert_eq!(next.nodes["s"].children, ["b", "a"]);
        assert_eq!(next.nodes["a"].parent.as_deref(), Some("s"));
        assert_eq!(next.nodes["s"].x, Some(0.0));
        assert_eq!(next.nodes["s"].y, Some(0.0));
    }

    #[test]
    fn add_refuses_an_existing_id_and_children() {
        let e = apply_batch(&sample(), &[add(json!({ "id": "r", "type": "rect" }), Some("s"), None)]).unwrap_err();
        assert!(e.contains("already exists"), "{e}");
        let e = apply_batch(
            &sample(),
            &[add(
                json!({ "id": "n", "type": "frame", "children": ["r"] }),
                Some("s"),
                None,
            )],
        )
        .unwrap_err();
        assert!(e.contains("children"), "{e}");
    }

    #[test]
    fn add_past_the_end_appends() {
        let next = apply_and_check_undo(
            &sample(),
            &[add(json!({ "id": "n", "type": "rect" }), Some("s"), Some(99))],
        );
        assert_eq!(next.nodes["s"].children, ["f", "t", "n"]);
    }

    #[test]
    fn add_into_a_missing_or_non_frame_parent_refused() {
        let e = apply_batch(
            &sample(),
            &[add(json!({ "id": "n", "type": "rect" }), Some("zz"), None)],
        )
        .unwrap_err();
        assert!(e.contains("no longer exists"), "{e}");
        let e = apply_batch(&sample(), &[add(json!({ "id": "n", "type": "rect" }), Some("t"), None)]).unwrap_err();
        assert!(e.contains("not a frame"), "{e}");
    }

    #[test]
    fn set_changes_and_clears_an_attribute() {
        let d = sample();
        let next = apply_and_check_undo(&d, &[set("r", "opacity", json!(0.5)), set("s", "x", json!(12))]);
        assert_eq!(next.nodes["r"].opacity, 0.5);
        assert_eq!(next.nodes["s"].x, Some(12.0));
        let next = apply_and_check_undo(&d, &[set("s", "width", Value::Null)]);
        assert_eq!(next.nodes["s"].width, None);
    }

    #[test]
    fn set_unknown_attr_refused() {
        let e = apply_batch(&sample(), &[set("r", "colour", json!("red"))]).unwrap_err();
        assert!(e.contains("colour"), "{e}");
        assert!(e.contains("opacity") && e.contains("fills"), "{e}");
    }

    #[test]
    fn set_id_refused() {
        for attr in ["id", "type", "parent", "children"] {
            let e = apply_batch(&sample(), &[set("r", attr, json!("x"))]).unwrap_err();
            assert!(e.contains(attr), "{e}");
        }
    }

    #[test]
    fn set_on_a_missing_node_refused() {
        let e = apply_batch(&sample(), &[set("zz", "opacity", json!(1))]).unwrap_err();
        assert!(e.contains("no longer exists"), "{e}");
    }

    #[test]
    fn set_with_a_wrong_type_refused() {
        let e = apply_batch(&sample(), &[set("r", "opacity", json!("half"))]).unwrap_err();
        assert!(e.contains("opacity"), "{e}");
    }

    #[test]
    fn move_into_descendant_refused() {
        let e = apply_batch(&sample(), &[mv("s", Some("f"), None)]).unwrap_err();
        assert!(e.contains("inside itself"), "{e}");
        let e = apply_batch(&sample(), &[mv("f", Some("f"), None)]).unwrap_err();
        assert!(e.contains("inside itself"), "{e}");
    }

    #[test]
    fn move_into_text_refused() {
        let e = apply_batch(&sample(), &[mv("r", Some("t"), None)]).unwrap_err();
        assert!(e.contains("not a frame"), "{e}");
    }

    #[test]
    fn move_between_parents_and_undo() {
        let d = sample();
        let next = apply_and_check_undo(&d, &[mv("t", Some("f"), Some(0))]);
        assert_eq!(next.nodes["f"].children, ["t", "r"]);
        assert_eq!(next.nodes["s"].children, ["f"]);
        assert_eq!(next.nodes["t"].parent.as_deref(), Some("f"));
        // To the top level and back inside the same parent.
        let next = apply_and_check_undo(&d, &[mv("f", None, None), mv("t", Some("s"), Some(0))]);
        assert_eq!(next.pages[0].children, ["s", "f"]);
        assert_eq!(next.nodes["f"].parent, None);
        assert_eq!(next.nodes["s"].children, ["t"]);
    }

    /// Two pages: `p1` with screen `a`, `p2` with screens `b` (holding a rect `r`) and `c`.
    fn two_pages() -> Doc {
        let mut d = Doc::new();
        d.pages[0].children = vec!["a".into()];
        d.pages.push(Page {
            id: "p2".into(),
            name: "Two".into(),
            children: vec!["b".into(), "c".into()],
        });
        d.nodes = serde_json::from_value(json!({
            "a": { "id": "a", "type": "frame" },
            "b": { "id": "b", "type": "frame", "children": ["r"] },
            "r": { "id": "r", "type": "rect", "parent": "b" },
            "c": { "id": "c", "type": "frame" }
        }))
        .unwrap();
        d.validate().unwrap();
        d
    }

    #[test]
    fn reorder_a_screen_on_a_second_page() {
        let next = apply_and_check_undo(&two_pages(), &[mv("c", None, Some(0))]);
        assert_eq!(next.pages[0].children, ["a"]);
        assert_eq!(next.pages[1].children, ["c", "b"]);
    }

    #[test]
    fn unnest_on_a_second_page_stays_there() {
        let next = apply_and_check_undo(&two_pages(), &[mv("r", None, None)]);
        assert_eq!(next.pages[0].children, ["a"]);
        assert_eq!(next.pages[1].children, ["b", "c", "r"]);
        assert!(next.nodes["b"].children.is_empty());
        assert_eq!(next.nodes["r"].parent, None);
    }

    #[test]
    fn move_between_pages_with_a_page() {
        let change = Change::Move {
            id: "c".into(),
            parent: None,
            page: Some("page-1".into()),
            index: Some(0),
        };
        let next = apply_and_check_undo(&two_pages(), &[change]);
        assert_eq!(next.pages[0].children, ["c", "a"]);
        assert_eq!(next.pages[1].children, ["b"]);
    }

    #[test]
    fn remove_subtree_and_undo() {
        let d = sample();
        let next = apply_and_check_undo(&d, &[Change::Remove { id: "f".into() }]);
        assert!(!next.nodes.contains_key("f") && !next.nodes.contains_key("r"));
        assert_eq!(next.nodes["s"].children, ["t"]);
        let next = apply_and_check_undo(&d, &[Change::Remove { id: "s".into() }]);
        assert!(next.nodes.is_empty());
        assert!(next.pages[0].children.is_empty());
    }

    #[test]
    fn screen_without_position_goes_right() {
        let mut d = Doc::new();
        d.pages[0].children = vec!["a".into(), "b".into()];
        d.nodes = serde_json::from_value(json!({
            "a": { "id": "a", "type": "frame", "x": 0, "y": 0, "width": 390 },
            "b": { "id": "b", "type": "frame", "x": 0, "y": 900, "width": 390 }
        }))
        .unwrap();
        let next = apply_and_check_undo(&d, &[add(json!({ "id": "c", "type": "frame" }), None, None)]);
        assert_eq!(next.nodes["c"].x, Some(470.0));
        assert_eq!(next.nodes["c"].y, Some(0.0));
        assert_eq!(next.pages[0].children, ["a", "b", "c"]);
    }

    #[test]
    fn add_on_a_named_page() {
        let mut d = Doc::new();
        d.pages.push(Page {
            id: "p2".into(),
            name: "Two".into(),
            children: Vec::new(),
        });
        let change = Change::Add {
            node: node(json!({ "id": "c", "type": "frame", "x": 5, "y": 6 })),
            parent: None,
            page: Some("p2".into()),
            index: None,
        };
        let next = apply_and_check_undo(&d, &[change]);
        assert_eq!(next.pages[1].children, ["c"]);
        assert_eq!(next.nodes["c"].x, Some(5.0));
        let change = Change::Add {
            node: node(json!({ "id": "c", "type": "frame" })),
            parent: None,
            page: Some("nope".into()),
            index: None,
        };
        assert!(apply_batch(&d, &[change]).unwrap_err().contains("nope"));
    }

    #[test]
    fn batch_is_all_or_nothing() {
        let d = sample();
        let before = d.clone();
        let result = apply_batch(&d, &[set("r", "opacity", json!(0.5)), set("zz", "opacity", json!(0.5))]);
        assert!(result.is_err());
        assert_eq!(d, before);
        // A batch whose result does not validate fails as a whole too.
        let result = apply_batch(&d, &[set("r", "opacity", json!(0.5)), set("t", "text", Value::Null)]);
        assert!(result.unwrap_err().contains("no text"));
    }

    #[test]
    fn src_outside_assets_refused() {
        let mut d = Doc::new();
        d.pages[0].children = vec!["i".into()];
        d.nodes = serde_json::from_value(json!({ "i": { "id": "i", "type": "image" } })).unwrap();
        let e = apply_batch(&d, &[set("i", "src", json!("../../x.png"))]).unwrap_err();
        assert!(e.contains("image path"), "{e}");
        apply_and_check_undo(&d, &[set("i", "src", json!("design/assets/x.png"))]);
    }

    #[test]
    fn raw_changes_and_tokens_undo() {
        let d = sample();
        let next = apply_and_check_undo(
            &d,
            &[
                Change::Put {
                    node: node(json!({ "id": "r", "type": "ellipse", "parent": "f" })),
                },
                Change::SetToken {
                    mode: Mode::Dark,
                    name: "primary".into(),
                    value: Some("red".into()),
                },
                Change::SetToken {
                    mode: Mode::Light,
                    name: "radius".into(),
                    value: None,
                },
                Change::SetThemeFiles {
                    files: vec!["src/index.css".into()],
                },
            ],
        );
        assert_eq!(next.tokens.dark["primary"], "red");
        assert!(!next.tokens.light.contains_key("radius"));
        assert_eq!(next.theme_files, ["src/index.css"]);
        // A raw delete plus the parent's new list of children.
        let mut f = d.nodes["f"].clone();
        f.children.clear();
        apply_and_check_undo(&d, &[Change::Delete { id: "r".into() }, Change::Put { node: f }]);
    }

    #[test]
    fn known_attributes_cover_every_field() {
        let full = node(json!({
            "id": "a", "type": "image", "name": "n", "x": 1, "y": 1, "width": 1, "height": 1,
            "sizing": { "h": "fill" }, "minWidth": 1, "maxWidth": 1, "minHeight": 1, "maxHeight": 1,
            "absolute": true, "visible": false, "locked": true, "opacity": 0.5,
            "fills": [{ "color": "red" }], "strokes": [{ "color": "red", "width": 1 }], "radius": [1, 1, 1, 1],
            "shadows": [{ "color": "red" }], "layout": {}, "text": "t", "font": { "family": "f", "size": 1, "weight": 1 },
            "textAlign": "left", "src": "design/assets/a.png", "fit": "cover", "icon": "x", "iconStroke": 1,
            "children": ["b"]
        }));
        let Value::Object(map) = serde_json::to_value(&full).unwrap() else {
            panic!("a node serializes to an object");
        };
        let mut fields: Vec<&str> = map.keys().map(String::as_str).collect();
        let mut known: Vec<&str> = ATTRS.iter().chain(FIXED).copied().collect();
        fields.sort_unstable();
        known.sort_unstable();
        assert_eq!(fields, known);
    }

    #[test]
    fn changes_serialize_with_camel_case_ops() {
        let c = Change::SetPages { pages: Vec::new() };
        assert_eq!(
            serde_json::to_value(&c).unwrap(),
            json!({ "op": "setPages", "pages": [] })
        );
        let c: Change = serde_json::from_value(json!({ "op": "move", "id": "a", "parent": "b" })).unwrap();
        assert_eq!(c, mv("a", Some("b"), None));
        let c: Change =
            serde_json::from_value(json!({ "op": "setToken", "mode": "dark", "name": "x", "value": "1" })).unwrap();
        assert!(matches!(c, Change::SetToken { mode: Mode::Dark, .. }));
    }

    #[test]
    fn touched_lists_added_and_set_ids() {
        let ids = touched(&[
            add(json!({ "id": "n", "type": "rect" }), Some("s"), None),
            set("r", "opacity", json!(0.5)),
            set("n", "opacity", json!(0.5)),
            Change::Remove { id: "t".into() },
            mv("f", None, None),
            Change::Delete { id: "x".into() },
            Change::Put {
                node: node(json!({ "id": "p", "type": "rect" })),
            },
        ]);
        assert_eq!(ids, ["n", "r", "f", "p"]);
    }
}
