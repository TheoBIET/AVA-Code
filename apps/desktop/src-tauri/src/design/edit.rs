//! Typed changes to the canvas, applied all or nothing, with the cascades that keep it consistent.

use super::canvas::{Background, Canvas, Comment, Frame, ImageRef, Page, Proof, Reply, Section};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashSet;

/// `Option<Option<T>>` from JSON: absent keeps (outer `None`), `null` clears (`Some(None)`), a value sets.
fn double<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z: Option<i64>,
    #[serde(default, deserialize_with = "double", skip_serializing_if = "Option::is_none")]
    pub section: Option<Option<String>>,
    #[serde(default, deserialize_with = "double", skip_serializing_if = "Option::is_none")]
    pub variant: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagePatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z: Option<i64>,
    #[serde(default, deserialize_with = "double", skip_serializing_if = "Option::is_none")]
    pub section: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Change {
    AddPage {
        page: Page,
    },
    UpdatePage {
        id: String,
        name: String,
    },
    RemovePage {
        id: String,
    },
    AddSection {
        page: String,
        section: Section,
    },
    UpdateSection {
        id: String,
        set: SectionPatch,
    },
    RemoveSection {
        id: String,
    },
    AddFrame {
        page: String,
        frame: Frame,
    },
    UpdateFrame {
        id: String,
        set: FramePatch,
    },
    RemoveFrame {
        id: String,
    },
    AddImage {
        page: String,
        image: ImageRef,
    },
    UpdateImage {
        id: String,
        set: ImagePatch,
    },
    RemoveImage {
        id: String,
    },
    SetPick {
        section: String,
        frame: Option<String>,
    },
    AddComment {
        comment: Comment,
    },
    ReplyComment {
        id: String,
        reply: Reply,
    },
    ResolveComment {
        id: String,
        resolved: bool,
    },
    RemoveComment {
        id: String,
    },
    AddProof {
        proof: Proof,
    },
    UpdateProof {
        id: String,
        after: Option<String>,
        task: Option<String>,
    },
    SetBackground {
        background: Background,
    },
}

/// Applies the changes in order to a copy and validates it; the canvas given is never touched.
pub fn apply_batch(canvas: &Canvas, changes: &[Change]) -> Result<Canvas, String> {
    let mut c = canvas.clone();
    for change in changes {
        apply(&mut c, change)?;
    }
    c.validate()?;
    Ok(c)
}

/// The ids the changes add or change (what the caller reports back, and what the UI flashes).
pub fn touched(changes: &[Change]) -> Vec<String> {
    changes
        .iter()
        .filter_map(|c| match c {
            Change::AddPage { page } => Some(page.id.clone()),
            Change::AddSection { section, .. } => Some(section.id.clone()),
            Change::AddFrame { frame, .. } => Some(frame.id.clone()),
            Change::AddImage { image, .. } => Some(image.id.clone()),
            Change::AddComment { comment } => Some(comment.id.clone()),
            Change::AddProof { proof } => Some(proof.id.clone()),
            Change::UpdatePage { id, .. }
            | Change::UpdateSection { id, .. }
            | Change::UpdateFrame { id, .. }
            | Change::UpdateImage { id, .. }
            | Change::ReplyComment { id, .. }
            | Change::ResolveComment { id, .. }
            | Change::UpdateProof { id, .. } => Some(id.clone()),
            Change::SetPick { section, .. } => Some(section.clone()),
            Change::RemovePage { .. }
            | Change::RemoveSection { .. }
            | Change::RemoveFrame { .. }
            | Change::RemoveImage { .. }
            | Change::RemoveComment { .. }
            | Change::SetBackground { .. } => None,
        })
        .collect()
}

fn page_mut<'a>(c: &'a mut Canvas, id: &str) -> Result<&'a mut Page, String> {
    c.pages
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| format!("no page {id:?}"))
}

fn set<T>(slot: &mut T, v: &Option<T>)
where
    T: Clone,
{
    if let Some(v) = v {
        *slot = v.clone();
    }
}

fn set_opt(slot: &mut Option<String>, v: &Option<Option<String>>) {
    if let Some(v) = v {
        slot.clone_from(v);
    }
}

/// Removes frames (and so everything that hangs on them): picks, comments, proofs.
fn drop_frames(c: &mut Canvas, ids: &HashSet<String>) {
    for p in &mut c.pages {
        p.frames.retain(|f| !ids.contains(&f.id));
    }
    c.picks.retain(|_, f| !ids.contains(f));
    c.comments.retain(|x| !ids.contains(&x.frame));
    c.proofs.retain(|x| !ids.contains(&x.frame));
}

fn apply(c: &mut Canvas, change: &Change) -> Result<(), String> {
    match change {
        Change::AddPage { page } => c.pages.push(page.clone()),
        Change::UpdatePage { id, name } => page_mut(c, id)?.name.clone_from(name),
        Change::RemovePage { id } => {
            if c.pages.len() == 1 {
                return Err("the last page cannot be removed".into());
            }
            let page = c
                .pages
                .iter()
                .find(|p| &p.id == id)
                .ok_or_else(|| format!("no page {id:?}"))?;
            let frames: HashSet<String> = page.frames.iter().map(|f| f.id.clone()).collect();
            let sections: HashSet<String> = page.sections.iter().map(|s| s.id.clone()).collect();
            drop_frames(c, &frames);
            c.picks.retain(|s, _| !sections.contains(s));
            c.pages.retain(|p| &p.id != id);
        }
        Change::AddSection { page, section } => page_mut(c, page)?.sections.push(section.clone()),
        Change::UpdateSection { id, set: p } => {
            let s = c
                .pages
                .iter_mut()
                .flat_map(|pg| pg.sections.iter_mut())
                .find(|s| &s.id == id)
                .ok_or_else(|| format!("no section {id:?}"))?;
            set(&mut s.name, &p.name);
            set(&mut s.x, &p.x);
            set(&mut s.y, &p.y);
            set(&mut s.width, &p.width);
            set(&mut s.height, &p.height);
            set(&mut s.hidden, &p.hidden);
            set(&mut s.locked, &p.locked);
        }
        Change::RemoveSection { id } => {
            let page = c
                .pages
                .iter_mut()
                .find(|p| p.sections.iter().any(|s| &s.id == id))
                .ok_or_else(|| format!("no section {id:?}"))?;
            page.sections.retain(|s| &s.id != id);
            for f in &mut page.frames {
                if f.section.as_deref() == Some(id) {
                    f.section = None;
                }
            }
            for i in &mut page.images {
                if i.section.as_deref() == Some(id) {
                    i.section = None;
                }
            }
            c.picks.remove(id);
        }
        Change::AddFrame { page, frame } => page_mut(c, page)?.frames.push(frame.clone()),
        Change::UpdateFrame { id, set: p } => {
            let f = c
                .pages
                .iter_mut()
                .flat_map(|pg| pg.frames.iter_mut())
                .find(|f| &f.id == id)
                .ok_or_else(|| format!("no frame {id:?}"))?;
            set(&mut f.name, &p.name);
            set(&mut f.url, &p.url);
            set(&mut f.x, &p.x);
            set(&mut f.y, &p.y);
            set(&mut f.width, &p.width);
            set(&mut f.height, &p.height);
            set(&mut f.z, &p.z);
            set_opt(&mut f.section, &p.section);
            set_opt(&mut f.variant, &p.variant);
            // A frame moved out of its section is no longer that section's pick.
            if p.section.is_some() {
                let now = f.section.clone();
                c.picks.retain(|s, picked| picked != id || now.as_ref() == Some(s));
            }
            set(&mut f.installed, &p.installed);
            set(&mut f.hidden, &p.hidden);
            set(&mut f.locked, &p.locked);
            let is_main = f.twin_of.is_none();
            if let (true, Some(url)) = (is_main, &p.url) {
                for t in c
                    .pages
                    .iter_mut()
                    .flat_map(|pg| pg.frames.iter_mut())
                    .filter(|t| t.twin_of.as_deref() == Some(id))
                {
                    t.url.clone_from(url);
                }
            }
        }
        Change::RemoveFrame { id } => {
            if c.find_frame(id).is_none() {
                return Err(format!("no frame {id:?}"));
            }
            let mut gone: HashSet<String> = c.twins_of(id).iter().map(|f| f.id.clone()).collect();
            gone.insert(id.clone());
            drop_frames(c, &gone);
        }
        Change::AddImage { page, image } => page_mut(c, page)?.images.push(image.clone()),
        Change::UpdateImage { id, set: p } => {
            let i = c
                .pages
                .iter_mut()
                .flat_map(|pg| pg.images.iter_mut())
                .find(|i| &i.id == id)
                .ok_or_else(|| format!("no image {id:?}"))?;
            set(&mut i.name, &p.name);
            set(&mut i.x, &p.x);
            set(&mut i.y, &p.y);
            set(&mut i.width, &p.width);
            set(&mut i.height, &p.height);
            set(&mut i.z, &p.z);
            set_opt(&mut i.section, &p.section);
            set(&mut i.hidden, &p.hidden);
            set(&mut i.locked, &p.locked);
        }
        Change::RemoveImage { id } => {
            let page = c
                .pages
                .iter_mut()
                .find(|p| p.images.iter().any(|i| &i.id == id))
                .ok_or_else(|| format!("no image {id:?}"))?;
            page.images.retain(|i| &i.id != id);
        }
        Change::SetPick { section, frame } => match frame {
            Some(f) => {
                c.picks.insert(section.clone(), f.clone());
            }
            None => {
                c.picks.remove(section);
            }
        },
        Change::AddComment { comment } => c.comments.push(comment.clone()),
        Change::ReplyComment { id, reply } => comment_mut(c, id)?.replies.push(reply.clone()),
        Change::ResolveComment { id, resolved } => comment_mut(c, id)?.resolved = *resolved,
        Change::RemoveComment { id } => {
            if !c.comments.iter().any(|x| &x.id == id) {
                return Err(format!("no comment {id:?}"));
            }
            c.comments.retain(|x| &x.id != id);
        }
        Change::AddProof { proof } => c.proofs.push(proof.clone()),
        Change::UpdateProof { id, after, task } => {
            let p = c
                .proofs
                .iter_mut()
                .find(|p| &p.id == id)
                .ok_or_else(|| format!("no proof {id:?}"))?;
            if after.is_some() {
                p.after.clone_from(after);
            }
            if task.is_some() {
                p.task.clone_from(task);
            }
        }
        Change::SetBackground { background } => c.background = background.clone(),
    }
    Ok(())
}

fn comment_mut<'a>(c: &'a mut Canvas, id: &str) -> Result<&'a mut Comment, String> {
    c.comments
        .iter_mut()
        .find(|x| x.id == id)
        .ok_or_else(|| format!("no comment {id:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::canvas::test_frame;
    use serde_json::json;

    fn add_frame(id: &str) -> Change {
        Change::AddFrame {
            page: "p1".into(),
            frame: test_frame(id, 0.0, 0.0),
        }
    }

    fn base() -> Canvas {
        let mut c = Canvas::new();
        c.pages[0].id = "p1".into();
        c
    }

    fn comment(id: &str, frame: &str) -> Comment {
        Comment {
            id: id.into(),
            frame: frame.into(),
            ..Default::default()
        }
    }

    #[test]
    fn twins_follow_their_main_url_and_go_with_it() {
        let mut twin = test_frame("f2", 1500.0, 0.0);
        twin.twin_of = Some("f1".into());
        let sec = Section {
            id: "s1".into(),
            width: 3000.0,
            height: 1000.0,
            ..Default::default()
        };
        let c = apply_batch(
            &base(),
            &[
                Change::AddSection {
                    page: "p1".into(),
                    section: sec,
                },
                add_frame("f1"),
                Change::AddFrame {
                    page: "p1".into(),
                    frame: twin,
                },
                Change::UpdateFrame {
                    id: "f1".into(),
                    set: serde_json::from_value(json!({"section": "s1"})).unwrap(),
                },
                Change::SetPick {
                    section: "s1".into(),
                    frame: Some("f1".into()),
                },
                Change::AddComment {
                    comment: comment("c1", "f1"),
                },
                Change::AddComment {
                    comment: comment("c2", "f2"),
                },
            ],
        )
        .unwrap();
        let c2 = apply_batch(
            &c,
            &[Change::UpdateFrame {
                id: "f1".into(),
                set: serde_json::from_value(json!({"url": "/cart"})).unwrap(),
            }],
        )
        .unwrap();
        assert_eq!(c2.find_frame("f2").unwrap().1.url, "/cart");
        assert_eq!(c2.twins_of("f1").len(), 1);
        let c3 = apply_batch(&c2, &[Change::RemoveFrame { id: "f1".into() }]).unwrap();
        assert!(c3.find_frame("f2").is_none());
        assert!(c3.comments.is_empty());
        assert!(c3.picks.is_empty());
    }

    #[test]
    fn a_twin_of_a_twin_is_refused() {
        let mut twin = test_frame("f2", 0.0, 0.0);
        twin.twin_of = Some("f1".into());
        let c = apply_batch(
            &base(),
            &[
                add_frame("f1"),
                Change::AddFrame {
                    page: "p1".into(),
                    frame: twin,
                },
            ],
        )
        .unwrap();
        let mut t2 = test_frame("f3", 0.0, 0.0);
        t2.twin_of = Some("f2".into());
        let err = apply_batch(
            &c,
            &[Change::AddFrame {
                page: "p1".into(),
                frame: t2,
            }],
        )
        .unwrap_err();
        assert!(err.contains("twin"), "{err}");
    }

    #[test]
    fn a_failing_change_leaves_the_batch_unapplied() {
        let c = Canvas::new();
        let before = c.clone();
        let mut f = add_frame("f1");
        if let Change::AddFrame { page, .. } = &mut f {
            *page = c.pages[0].id.clone();
        }
        let r = apply_batch(&c, &[f, Change::RemoveFrame { id: "nope".into() }]);
        assert!(r.unwrap_err().contains("nope"));
        assert_eq!(c, before);
    }

    #[test]
    fn patch_null_clears_and_absent_keeps() {
        let mut f = test_frame("f1", 0.0, 0.0);
        f.variant = Some("A".into());
        let c = apply_batch(
            &base(),
            &[Change::AddFrame {
                page: "p1".into(),
                frame: f,
            }],
        )
        .unwrap();
        let upd = |v: serde_json::Value| Change::UpdateFrame {
            id: "f1".into(),
            set: serde_json::from_value(v).unwrap(),
        };
        let kept = apply_batch(&c, &[upd(json!({"name": "B"}))]).unwrap();
        let fr = kept.find_frame("f1").unwrap().1;
        assert_eq!((fr.name.as_str(), fr.variant.as_deref()), ("B", Some("A")));
        let cleared = apply_batch(&c, &[upd(json!({"variant": null}))]).unwrap();
        assert_eq!(cleared.find_frame("f1").unwrap().1.variant, None);
    }

    #[test]
    fn removing_a_section_leaves_its_frames_loose() {
        let mut f = test_frame("f1", 0.0, 0.0);
        f.section = Some("s1".into());
        let sec = Section {
            id: "s1".into(),
            width: 3000.0,
            height: 1000.0,
            ..Default::default()
        };
        let c = apply_batch(
            &base(),
            &[
                Change::AddSection {
                    page: "p1".into(),
                    section: sec,
                },
                Change::AddFrame {
                    page: "p1".into(),
                    frame: f,
                },
                Change::SetPick {
                    section: "s1".into(),
                    frame: Some("f1".into()),
                },
            ],
        )
        .unwrap();
        assert_eq!(c.picks.len(), 1);
        let c = apply_batch(&c, &[Change::RemoveSection { id: "s1".into() }]).unwrap();
        assert_eq!(c.find_frame("f1").unwrap().1.section, None);
        assert!(c.picks.is_empty());
    }

    #[test]
    fn the_last_page_stays_and_a_removed_page_takes_its_frames() {
        let c = apply_batch(&base(), &[add_frame("f1")]).unwrap();
        assert!(apply_batch(&c, &[Change::RemovePage { id: "p1".into() }]).is_err());
        let page = Page {
            id: "p2".into(),
            name: "Two".into(),
            ..Default::default()
        };
        let c = apply_batch(
            &c,
            &[
                Change::AddPage { page },
                Change::AddComment {
                    comment: comment("c1", "f1"),
                },
            ],
        )
        .unwrap();
        let c = apply_batch(&c, &[Change::RemovePage { id: "p1".into() }]).unwrap();
        assert!(c.comments.is_empty());
        assert_eq!(c.pages.len(), 1);
    }

    #[test]
    fn moving_a_picked_frame_out_of_its_section_drops_the_pick() {
        let mut f = test_frame("f1", 0.0, 0.0);
        f.section = Some("s1".into());
        let sections = ["s1", "s2"].map(|id| Change::AddSection {
            page: "p1".into(),
            section: Section {
                id: id.into(),
                width: 3000.0,
                height: 1000.0,
                ..Default::default()
            },
        });
        let mut batch = sections.to_vec();
        batch.extend([
            Change::AddFrame {
                page: "p1".into(),
                frame: f,
            },
            Change::SetPick {
                section: "s1".into(),
                frame: Some("f1".into()),
            },
        ]);
        let c = apply_batch(&base(), &batch).unwrap();
        let moved = |section: serde_json::Value| Change::UpdateFrame {
            id: "f1".into(),
            set: serde_json::from_value(json!({ "section": section })).unwrap(),
        };
        let out = apply_batch(&c, &[moved(json!(null))]).unwrap();
        assert!(out.picks.is_empty());
        let other = apply_batch(&c, &[moved(json!("s2"))]).unwrap();
        assert!(other.picks.is_empty());
        // Another change of the frame keeps it.
        let kept = apply_batch(&c, &[moved(json!("s1"))]).unwrap();
        assert_eq!(kept.picks.get("s1").map(String::as_str), Some("f1"));
    }

    #[test]
    fn removing_a_frame_takes_its_proofs_and_comments() {
        let c = apply_batch(
            &base(),
            &[
                add_frame("f1"),
                add_frame("f2"),
                Change::AddComment {
                    comment: comment("c1", "f1"),
                },
                Change::AddProof {
                    proof: Proof {
                        id: "pr1".into(),
                        frame: "f1".into(),
                        before: ".ava/design/captures/a-1.png".into(),
                        ..Default::default()
                    },
                },
                Change::AddProof {
                    proof: Proof {
                        id: "pr2".into(),
                        frame: "f2".into(),
                        before: ".ava/design/captures/b-1.png".into(),
                        ..Default::default()
                    },
                },
            ],
        )
        .unwrap();
        let c = apply_batch(&c, &[Change::RemoveFrame { id: "f1".into() }]).unwrap();
        assert!(c.comments.is_empty());
        assert_eq!(c.proofs.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["pr2"]);
    }

    #[test]
    fn touched_lists_added_and_changed_ids() {
        let t = touched(&[
            add_frame("f1"),
            Change::RemoveFrame { id: "x".into() },
            Change::ResolveComment {
                id: "c1".into(),
                resolved: true,
            },
        ]);
        assert_eq!(t, vec!["f1".to_string(), "c1".to_string()]);
    }
}
