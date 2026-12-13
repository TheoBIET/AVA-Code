//! Where new frames, their twins and new sections go on the canvas.

use super::canvas::{Canvas, DEFAULT_PRESET, Frame, Page, Section, default_twin, preset};
use super::edit::{Change, SectionPatch};
use serde::Deserialize;

/// Between a frame and its twin.
pub const GAP: f64 = 80.0;
/// Between two frame groups.
pub const GROUP_GAP: f64 = 120.0;
pub const SECTION_PAD: f64 = 64.0;
pub const SECTION_GAP: f64 = 160.0;

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewFrame {
    pub page: Option<String>,
    pub name: Option<String>,
    pub url: String,
    pub preset: Option<String>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub section: Option<String>,
    pub variant: Option<String>,
    /// A preset id, or "none".
    pub twin: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
}

fn page_of<'a>(canvas: &'a Canvas, id: Option<&str>) -> Result<&'a Page, String> {
    match id {
        Some(id) => canvas
            .pages
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| format!("no page {id:?}")),
        None => canvas.pages.first().ok_or_else(|| "the canvas has no page".into()),
    }
}

/// Boxes of everything on the page as (x, y, right, bottom).
fn boxes(page: &Page, section: Option<&str>) -> Vec<(f64, f64, f64, f64)> {
    let b = |x: f64, y: f64, w: f64, h: f64| (x, y, x + w, y + h);
    match section {
        Some(id) => page
            .frames
            .iter()
            .filter(|f| f.section.as_deref() == Some(id))
            .map(|f| b(f.x, f.y, f.width, f.height))
            .chain(
                page.images
                    .iter()
                    .filter(|i| i.section.as_deref() == Some(id))
                    .map(|i| b(i.x, i.y, i.width, i.height)),
            )
            .collect(),
        None => page
            .frames
            .iter()
            .map(|f| b(f.x, f.y, f.width, f.height))
            .chain(page.images.iter().map(|i| b(i.x, i.y, i.width, i.height)))
            .chain(page.sections.iter().map(|s| b(s.x, s.y, s.width, s.height)))
            .collect(),
    }
}

/// The changes that add a frame (and its twin) and the ids of the new frames, main first.
pub fn frame_changes(
    canvas: &Canvas,
    spec: &NewFrame,
    new_id: &mut dyn FnMut() -> String,
) -> Result<(Vec<Change>, Vec<String>), String> {
    let page = page_of(canvas, spec.page.as_deref())?;
    let base = match &spec.preset {
        Some(id) => preset(id).ok_or_else(|| format!("no preset {id:?}"))?,
        None => preset(DEFAULT_PRESET).expect("the default preset exists"),
    };
    let width = spec.width.unwrap_or(base.width);
    let height = spec.height.unwrap_or(base.height);
    let twin_preset = match spec.twin.as_deref() {
        Some("none") => None,
        Some(id) => Some(preset(id).ok_or_else(|| format!("no preset {id:?}"))?),
        None => default_twin(width).and_then(preset),
    };
    let section = match &spec.section {
        Some(id) => Some(
            page.sections
                .iter()
                .find(|s| &s.id == id)
                .ok_or_else(|| format!("no section {id:?} on page {:?}", page.id))?,
        ),
        None => None,
    };
    let items = boxes(page, section.map(|s| s.id.as_str()));
    let right = items.iter().map(|b| b.2).reduce(f64::max);
    let (auto_x, auto_y) = match section {
        Some(s) => (right.map_or(s.x + SECTION_PAD, |r| r + GROUP_GAP), s.y + SECTION_PAD),
        None => (
            right.map_or(0.0, |r| r + GROUP_GAP),
            items.iter().map(|b| b.1).reduce(f64::min).unwrap_or(0.0),
        ),
    };
    let (x, y) = (spec.x.unwrap_or(auto_x), spec.y.unwrap_or(auto_y));
    let name = spec.name.clone().unwrap_or_else(|| spec.url.clone());
    let main = Frame {
        id: new_id(),
        name: name.clone(),
        url: spec.url.clone(),
        x,
        y,
        width,
        height,
        section: section.map(|s| s.id.clone()),
        variant: spec.variant.clone(),
        ..Default::default()
    };
    let mut ids = vec![main.id.clone()];
    let mut group_right = x + width;
    let mut group_bottom = y + height;
    let mut changes = vec![Change::AddFrame {
        page: page.id.clone(),
        frame: main.clone(),
    }];
    if let Some(tp) = twin_preset {
        let twin = Frame {
            id: new_id(),
            name: format!("{name} · {}", tp.name),
            x: x + width + GAP,
            y,
            width: tp.width,
            height: tp.height,
            twin_of: Some(main.id.clone()),
            ..main
        };
        group_right = twin.x + twin.width;
        group_bottom = group_bottom.max(y + tp.height);
        ids.push(twin.id.clone());
        changes.push(Change::AddFrame {
            page: page.id.clone(),
            frame: twin,
        });
    }
    if let Some(s) = section {
        let need_w = group_right + SECTION_PAD - s.x;
        let need_h = group_bottom + SECTION_PAD - s.y;
        let patch = SectionPatch {
            width: (need_w > s.width).then_some(need_w),
            height: (need_h > s.height).then_some(need_h),
            ..Default::default()
        };
        if patch.width.is_some() || patch.height.is_some() {
            changes.push(Change::UpdateSection {
                id: s.id.clone(),
                set: patch,
            });
        }
    }
    Ok((changes, ids))
}

/// The change that adds a section, below the lowest item of the page unless `at` says where, and its id.
pub fn section_changes(
    canvas: &Canvas,
    page: Option<&str>,
    name: &str,
    at: Option<(f64, f64)>,
    new_id: &mut dyn FnMut() -> String,
) -> Result<(Vec<Change>, String), String> {
    let page = page_of(canvas, page)?;
    let items = boxes(page, None);
    let (x, y) = at.unwrap_or_else(|| {
        (
            items.iter().map(|b| b.0).reduce(f64::min).unwrap_or(0.0),
            items
                .iter()
                .map(|b| b.3)
                .reduce(f64::max)
                .map_or(0.0, |b| b + SECTION_GAP),
        )
    });
    let section = Section {
        id: new_id(),
        name: name.to_string(),
        x,
        y,
        width: 1600.0,
        height: 1100.0,
        ..Default::default()
    };
    let id = section.id.clone();
    Ok((
        vec![Change::AddSection {
            page: page.id.clone(),
            section,
        }],
        id,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::edit::apply_batch;

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("id{n}")
        }
    }

    fn frame<'a>(c: &'a Canvas, id: &str) -> &'a Frame {
        c.find_frame(id).unwrap().1
    }

    #[test]
    fn default_frame_is_desktop_with_a_phone_twin_beside_it() {
        let (changes, ids) = frame_changes(
            &Canvas::new(),
            &NewFrame {
                url: "/".into(),
                ..Default::default()
            },
            &mut ids(),
        )
        .unwrap();
        let c = apply_batch(&Canvas::new(), &changes).unwrap();
        let (main, twin) = (frame(&c, &ids[0]), frame(&c, &ids[1]));
        assert_eq!((main.width, main.height), (1440.0, 900.0));
        assert_eq!(
            (twin.width, twin.height, twin.twin_of.as_deref()),
            (390.0, 844.0, Some(ids[0].as_str()))
        );
        assert_eq!((twin.x, twin.y), (main.x + 1440.0 + GAP, main.y));
    }

    #[test]
    fn a_phone_frame_gets_a_desktop_twin_and_none_means_none() {
        let spec = NewFrame {
            url: "/".into(),
            preset: Some("phone".into()),
            ..Default::default()
        };
        let (changes, ids) = frame_changes(&Canvas::new(), &spec, &mut ids()).unwrap();
        let c = apply_batch(&Canvas::new(), &changes).unwrap();
        assert_eq!(ids.len(), 2);
        assert_eq!(frame(&c, &ids[1]).width, 1440.0);
        let spec = NewFrame {
            twin: Some("none".into()),
            ..spec
        };
        let (_, ids) = frame_changes(&Canvas::new(), &spec, &mut self::ids()).unwrap();
        assert_eq!(ids.len(), 1);
    }

    #[test]
    fn frames_added_to_a_section_go_right_and_grow_it() {
        let mut c = Canvas::new();
        let page = c.pages[0].id.clone();
        let sec = Section {
            id: "s1".into(),
            width: 1600.0,
            height: 1100.0,
            ..Default::default()
        };
        c = apply_batch(&c, &[Change::AddSection { page, section: sec }]).unwrap();
        let mut next = ids();
        let spec = NewFrame {
            url: "/".into(),
            section: Some("s1".into()),
            ..Default::default()
        };
        let (ch, first) = frame_changes(&c, &spec, &mut next).unwrap();
        c = apply_batch(&c, &ch).unwrap();
        let (ch, second) = frame_changes(&c, &spec, &mut next).unwrap();
        c = apply_batch(&c, &ch).unwrap();
        let first_twin = frame(&c, &first[1]);
        let main2 = frame(&c, &second[0]);
        assert_eq!(main2.x, first_twin.x + first_twin.width + GROUP_GAP);
        assert_eq!(main2.y, SECTION_PAD);
        let right = frame(&c, &second[1]).x + frame(&c, &second[1]).width;
        let s = &c.pages[0].sections[0];
        assert!(s.width >= right + SECTION_PAD);
        assert!(s.height >= 1100.0);
        assert_eq!(frame(&c, &second[0]).section.as_deref(), Some("s1"));
    }

    #[test]
    fn sections_stack_below_the_content() {
        let mut c = Canvas::new();
        let mut next = ids();
        let (ch, first) = section_changes(&c, None, "One", None, &mut next).unwrap();
        c = apply_batch(&c, &ch).unwrap();
        let (ch, second) = section_changes(&c, None, "Two", None, &mut next).unwrap();
        c = apply_batch(&c, &ch).unwrap();
        let sec = |id: &str| c.pages[0].sections.iter().find(|s| s.id == id).unwrap().clone();
        let (a, b) = (sec(&first), sec(&second));
        assert_eq!((a.width, a.height), (1600.0, 1100.0));
        assert_eq!(b.y, a.y + a.height + SECTION_GAP);
        assert_eq!(b.x, a.x);
    }
}
