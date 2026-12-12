//! The diff between two versions of a design: when a design file changes on disk (an agent wrote it, `git checkout`),
//! the difference becomes one batch of raw changes, so the user can undo it like any other edit.

use std::collections::BTreeMap;

use super::change::{Change, Mode};
use super::model::Doc;

/// The raw changes that turn `old` into `new`: `SetPages` first, then a `Put` for each added or changed node and a
/// `Delete` for each removed one (both in id order), then the changed tokens (light, then dark, in name order) and
/// finally `SetThemeFiles`. The `version` is not compared; a different version is the parser's concern.
pub fn diff(old: &Doc, new: &Doc) -> Vec<Change> {
    let mut changes = Vec::new();
    if old.pages != new.pages {
        changes.push(Change::SetPages {
            pages: new.pages.clone(),
        });
    }
    for (id, node) in &new.nodes {
        if old.nodes.get(id) != Some(node) {
            changes.push(Change::Put { node: node.clone() });
        }
    }
    for id in old.nodes.keys() {
        if !new.nodes.contains_key(id) {
            changes.push(Change::Delete { id: id.clone() });
        }
    }
    token_changes(Mode::Light, &old.tokens.light, &new.tokens.light, &mut changes);
    token_changes(Mode::Dark, &old.tokens.dark, &new.tokens.dark, &mut changes);
    if old.theme_files != new.theme_files {
        changes.push(Change::SetThemeFiles {
            files: new.theme_files.clone(),
        });
    }
    changes
}

/// Adds a `SetToken` for each token of one theme that was added, changed (value) or removed (`None`).
fn token_changes(mode: Mode, old: &BTreeMap<String, String>, new: &BTreeMap<String, String>, out: &mut Vec<Change>) {
    let mut names: Vec<&String> = old.keys().chain(new.keys()).collect();
    names.sort();
    names.dedup();
    for name in names {
        let (before, after) = (old.get(name), new.get(name));
        if before != after {
            out.push(Change::SetToken {
                mode,
                name: name.clone(),
                value: after.cloned(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::change::apply_batch;
    use serde_json::json;

    fn base() -> Doc {
        let mut d = Doc::new();
        d.pages[0].children = vec!["s1".into()];
        d.nodes = serde_json::from_value(json!({
            "s1": { "id": "s1", "type": "frame", "children": ["t1", "r1"] },
            "t1": { "id": "t1", "type": "text", "parent": "s1", "text": "Hello" },
            "r1": { "id": "r1", "type": "rect", "parent": "s1" }
        }))
        .unwrap();
        d
    }

    fn changed() -> Doc {
        let mut d = Doc::new();
        d.pages[0].name = "Home".into();
        d.pages[0].children = vec!["s1".into(), "s2".into()];
        d.nodes = serde_json::from_value(json!({
            "s1": { "id": "s1", "type": "frame", "children": ["t1"] },
            "t1": { "id": "t1", "type": "text", "parent": "s1", "text": "Goodbye" },
            "s2": { "id": "s2", "type": "frame" }
        }))
        .unwrap();
        d.tokens.light.insert("primary".into(), "red".into());
        d.tokens.dark.remove("radius");
        d.theme_files = vec!["src/theme.css".into()];
        d
    }

    #[test]
    fn diff_of_equal_is_empty() {
        assert!(diff(&base(), &base()).is_empty());
    }

    #[test]
    fn diff_applied_gives_new() {
        let (old, new) = (base(), changed());
        let (got, _) = apply_batch(&old, &diff(&old, &new)).unwrap();
        assert_eq!(got, new);
    }

    #[test]
    fn inverse_of_diff_gives_old() {
        let (old, new) = (base(), changed());
        let (got, inverse) = apply_batch(&old, &diff(&old, &new)).unwrap();
        let (back, _) = apply_batch(&got, &inverse).unwrap();
        assert_eq!(back, old);
    }

    #[test]
    fn version_differences_are_ignored() {
        let mut new = base();
        new.version = 2;
        assert!(diff(&base(), &new).is_empty());
    }
}
