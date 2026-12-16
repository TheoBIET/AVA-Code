//! Changing an element of the canvas by hand, in the project's own code: where it is written (`jsx.rs` reads the
//! files), and writing its new classes or text there. A write is one step of the canvas's history (`open.rs`), so ⌘Z
//! takes it back like any other.

use std::fs;
use std::path::{Component, Path, PathBuf};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};

use super::jsx::{self, ClassEdit, Classes, Picked, Score, Site};
use super::open::{CanvasState, Canvases, CodeEdit};
use super::shown_root;
use crate::store::Store;

type Result<T> = std::result::Result<T, String>;

/// No hand-written component is longer; a bundle checked in is.
const MAX_FILE: u64 = 1_000_000;
/// Places told when several fit the element as well as each other.
const MAX_PLACES: usize = 6;
/// Folders whose JSON holds the app's texts.
const TEXTS: [&str; 7] = [
    "messages",
    "locales",
    "locale",
    "i18n",
    "lang",
    "translations",
    "dictionaries",
];

/// Where an element is written.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    /// Below the root.
    pub file: String,
    pub line: usize,
    /// The element's offset in the file whose content has this hash.
    pub start: usize,
    pub hash: String,
    /// As written: `div`, `Button`.
    pub name: String,
    pub component: Option<String>,
    /// How many times the code uses that component: what is changed in it shows in each.
    pub uses: usize,
    /// The classes it always has.
    pub classes: Vec<String>,
    /// Its classes are written there, so they can change.
    pub editable: bool,
    /// A use of this component, whose own classes are put together elsewhere: a change is written on this use only.
    pub instance: Option<String>,
    pub text: Option<TextPlace>,
}

/// Where an element's text is written: in its JSX, or in a file of translations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPlace {
    pub file: String,
    pub hash: String,
    /// The offset of the element, or of the string in a file of translations.
    pub start: usize,
    pub value: String,
}

fn hash(text: &str) -> String {
    Sha256::digest(text)
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The project's files git would show.
fn files(root: &Path) -> Vec<String> {
    let listed = crate::sessions::git(root, &["ls-files", "-co", "--exclude-standard"]).unwrap_or_default();
    listed.lines().map(str::to_owned).collect()
}

fn read(root: &Path, file: &str) -> Option<String> {
    let path = root.join(file);
    let small = fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE);
    small.then(|| fs::read_to_string(path).ok()).flatten()
}

/// A file the UI names: below the root, and one of those this module writes.
fn inside(root: &Path, file: &str) -> Result<PathBuf> {
    let path = Path::new(file);
    let plain = path.components().all(|c| matches!(c, Component::Normal(_)));
    let known = path.extension().is_some_and(|e| e == "tsx" || e == "jsx") || of_texts(file);
    let full = root.join(path);
    let real = |p: &Path| fs::canonicalize(p).map_err(|_| format!("{file} does not exist anymore."));
    if !plain || !known || !real(&full)?.starts_with(real(root)?) {
        return Err(format!("{file} is not a file of this project."));
    }
    Ok(full)
}

/// How many times `name` is used as an element in `source`.
fn uses(source: &str, name: &str) -> usize {
    let tag = format!("<{name}");
    let ends = |rest: &str| !rest.starts_with(|c: char| c.is_alphanumeric() || c == '_' || c == '.' || c == '$');
    source
        .match_indices(&tag)
        .filter(|(i, _)| ends(&source[i + tag.len()..]))
        .count()
}

fn place(file: &str, source: &str, site: &Site, uses: usize) -> Place {
    let hash = hash(source);
    Place {
        file: file.to_owned(),
        line: site.line,
        start: site.start,
        name: site.name.clone(),
        component: site.component.clone(),
        uses,
        classes: site.classes.always(),
        editable: site.classes != Classes::Elsewhere,
        instance: None,
        text: site.text.as_ref().map(|t| TextPlace {
            file: file.to_owned(),
            hash: hash.clone(),
            start: site.start,
            value: t.value.clone(),
        }),
        hash,
    }
}

/// Where the picked element is written, the best first; several when nothing tells them apart.
pub fn find(root: &Path, picked: &Picked) -> Vec<Place> {
    let files = files(root);
    let sources: Vec<(&str, String)> = files
        .par_iter()
        .filter(|f| f.ends_with(".tsx") || f.ends_with(".jsx"))
        .filter(|f| ![".test.", ".spec.", ".stories."].iter().any(|s| f.contains(s)))
        .filter_map(|f| Some((f.as_str(), read(root, f)?)))
        .collect();
    let mut found: Vec<(Score, usize, Site)> = sources
        .par_iter()
        .enumerate()
        .filter(|(_, (_, source))| may_hold(source, picked))
        .flat_map_iter(|(n, (file, source))| {
            let sites = jsx::sites(source, Path::new(file));
            let scored: Vec<(Score, usize, Site)> = (0..sites.len())
                .filter_map(|i| Some((jsx::score(&sites, i, picked)?, n, sites[i].clone())))
                .collect();
            scored
        })
        .collect();
    // Told by its classes alone, only the one element of the project that has them all will do: a change written in
    // another is worse than none.
    let alone = !found.iter().any(|f| f.0.told) && found.iter().filter(|f| f.0.same).count() == 1;
    found.retain(|f| f.0.told || (alone && f.0.same));
    found.sort_by(|a, b| b.0.value.total_cmp(&a.0.value).then(a.1.cmp(&b.1)));
    let best = found.first().map_or(0.0, |f| f.0.value);
    let mut places: Vec<Place> = found
        .iter()
        .take_while(|(score, ..)| best - score.value < 1.0)
        .take(MAX_PLACES)
        .map(|(_, n, site)| {
            let (file, source) = &sources[*n];
            let uses = site
                .component
                .as_deref()
                .map_or(1, |name| sources.par_iter().map(|(_, s)| uses(s, name)).sum());
            place(file, source, site, uses)
        })
        .collect();
    // Its classes put together in its component (`cva`, a `Comp` chosen at run time): this use of it can still say
    // its own.
    // Written in a component used elsewhere too: this use of it is offered as well, to change it alone.
    let shared = places.first().is_some_and(|p| p.editable && p.uses > 1);
    if (shared || places.first().is_none_or(|p| !p.editable))
        && let Some(uses) = instances(&sources, picked)
    {
        if shared {
            places.extend(uses);
        } else {
            places = uses;
        }
    }
    if let Some(text) = &picked.text
        && let Some(first) = places.first_mut()
        && first.text.is_none()
    {
        let user = sources.iter().find(|(f, _)| *f == first.file);
        first.text = user.and_then(|(f, source)| translation(root, &files, text, (f, source)));
    }
    places
}

/// The uses of the picked element's component written in the component that renders it (`<Button>` in `Hero`), the
/// best first, for the nearest component that has some; several when nothing tells them apart.
fn instances(sources: &[(&str, String)], picked: &Picked) -> Option<Vec<Place>> {
    // Only the components it is the outermost element of: what a use of them says goes to that element.
    for pair in picked.names.windows(2).take(picked.root) {
        let [component, owner] = pair else { continue };
        let tag = format!("<{component}");
        let mut found: Vec<(f64, usize, Site)> = sources
            .par_iter()
            .enumerate()
            .filter(|(_, (_, source))| source.contains(&tag))
            .flat_map_iter(|(n, (file, source))| {
                let sites = jsx::sites(source, Path::new(file));
                let scored: Vec<(f64, usize, Site)> = (0..sites.len())
                    .filter_map(|i| {
                        Some((
                            jsx::instance_score(&sites, i, picked, component, owner)?,
                            n,
                            sites[i].clone(),
                        ))
                    })
                    .collect();
                scored
            })
            .collect();
        if found.is_empty() {
            continue;
        }
        found.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        let best = found[0].0;
        let places = found
            .iter()
            .take_while(|(score, ..)| best - score < 1.0)
            .take(MAX_PLACES)
            .map(|(_, n, site)| {
                let (file, source) = &sources[*n];
                Place {
                    instance: Some(component.clone()),
                    ..place(file, source, site, 1)
                }
            })
            .collect();
        return Some(places);
    }
    None
}

/// Whether a file is worth parsing: it has the element's tag or component, and one of its classes when it has some.
fn may_hold(source: &str, picked: &Picked) -> bool {
    let Some(seen) = picked.trail.first() else {
        return false;
    };
    let tag = format!("<{}", seen.tag);
    let named = source.contains(&tag) || picked.names.iter().any(|n| source.contains(&format!("<{n}")));
    named && (seen.classes.is_empty() || seen.classes.iter().any(|c| source.contains(c.as_str())))
}

/// A file of the app's translations: a JSON or a script in a folder named for them.
fn of_texts(file: &str) -> bool {
    let kind = [".json", ".ts", ".js"].iter().any(|e| file.ends_with(e));
    kind && !file.contains(".test.") && file.split('/').rev().skip(1).any(|d| TEXTS.contains(&d))
}

/// The one string of the app's translations that is `text` as the code in `user` names it: by the keys it gives to
/// its functions, and what they are under. None when several are: which one is not known.
fn translation(root: &Path, files: &[String], text: &str, user: (&str, &str)) -> Option<TextPlace> {
    let mut found: Vec<(String, TextPlace)> = files
        .par_iter()
        .filter(|f| of_texts(f))
        .filter_map(|f| Some((f, read(root, f)?)))
        .flat_map_iter(|(file, source)| {
            let hash = hash(&source);
            let same = jsx::phrases(&source, Path::new(file))
                .into_iter()
                .filter(|p| p.value == text);
            let places: Vec<(String, TextPlace)> = same
                .map(|p| {
                    let place = TextPlace {
                        file: file.clone(),
                        hash: hash.clone(),
                        start: p.at.start,
                        value: p.value,
                    };
                    (p.key, place)
                })
                .collect();
            places
        })
        .collect();
    if found.len() > 1 {
        let said = jsx::keys(user.1, Path::new(user.0));
        let ends = |key: &str, with: &str| key == with || key.ends_with(&format!(".{with}"));
        found.retain(|(key, _)| said.iter().any(|s| ends(key, s)));
        if found.len() > 1 {
            found.retain(|(key, _)| {
                let under = |a: &String| said.iter().any(|b| a != b && ends(key, &format!("{a}.{b}")));
                said.iter().any(under)
            });
        }
    }
    (found.len() == 1).then(|| found.remove(0).1)
}

/// What a write asks for.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Write {
    Classes { edit: ClassEdit },
    Text { text: String },
}

/// The file's content before and after, and where the element is in it afterwards.
fn changed(root: &Path, file: &str, at: (&str, usize), write: &Write) -> Result<(String, String)> {
    let path = inside(root, file)?;
    let before = fs::read_to_string(&path).map_err(|e| format!("Could not read {file}: {e}"))?;
    let (known, start) = at;
    if hash(&before) != known {
        return Err(format!("{file} changed since: select the element again."));
    }
    let after = if of_texts(file) {
        let Write::Text { text } = write else {
            return Err("There are no classes in a file of texts.".into());
        };
        let found = jsx::phrases(&before, &path);
        let phrase = found
            .iter()
            .find(|p| p.at.start == start)
            .ok_or("The text is not there anymore.")?;
        jsx::with_phrase(&before, phrase.at.clone(), text)
    } else {
        let sites = jsx::sites(&before, &path);
        let site = sites
            .iter()
            .find(|s| s.start == start)
            .ok_or("The element is not there anymore.")?;
        match write {
            Write::Classes { edit } => jsx::with_classes(&before, site, edit)?,
            Write::Text { text } => jsx::with_text(&before, site, text)?,
        }
    };
    Ok((before, after))
}

/// What a write answers: the canvas's state (its history has one more step) and the element as it is now written.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Written {
    pub state: CanvasState,
    pub hash: String,
    pub classes: Vec<String>,
}

#[tauri::command]
pub async fn design_source_find(
    store: State<'_, Store>,
    project_id: String,
    root: String,
    picked: Picked,
) -> Result<Vec<Place>> {
    let root = shown_root(&store, &project_id, &root)?;
    crate::github::blocking(move || Ok(find(&root, &picked))).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn design_source_write(
    app: AppHandle,
    store: State<'_, Store>,
    canvases: State<'_, Canvases>,
    project_id: String,
    root: String,
    file: String,
    hash: String,
    start: usize,
    label: String,
    write: Write,
) -> Result<Written> {
    let root = shown_root(&store, &project_id, &root)?;
    write_in(&canvases, Some(&app), &root, &file, (&hash, start), &label, &write)
}

fn write_in(
    canvases: &Canvases,
    app: Option<&AppHandle>,
    root: &Path,
    file: &str,
    at: (&str, usize),
    label: &str,
    write: &Write,
) -> Result<Written> {
    let (before, after) = changed(root, file, at, write)?;
    let hash = hash(&after);
    let sites = jsx::sites(&after, Path::new(file));
    let classes = sites
        .iter()
        .find(|s| s.start == at.1)
        .map_or_else(Vec::new, |s| s.classes.always());
    let state = canvases.code(
        app,
        root,
        "you",
        label,
        CodeEdit {
            file: file.to_owned(),
            before,
            after,
        },
    )?;
    Ok(Written { state, hash, classes })
}

#[cfg(test)]
mod tests {
    use super::super::jsx::Seen;
    use super::*;

    const CARD: &str = "export function Card() {\n  const t = useTranslations();\n  return (\n    <section \
                        className=\"flex p-4\">\n      <h2 className=\"text-lg\">{t('title')}</h2>\n    \
                        </section>\n  );\n}\n";

    fn project(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("ava-source-{name}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("messages")).unwrap();
        fs::write(root.join("src/card.tsx"), CARD).unwrap();
        fs::write(
            root.join("src/page.tsx"),
            "export const Page = () => <main className=\"grid\"><Card /><Card /><Cards /></main>;\n",
        )
        .unwrap();
        fs::write(
            root.join("messages/en.json"),
            "{\n  \"title\": \"Next matches\",\n  \"old\": { \"other\": \"Next matches\" }\n}\n",
        )
        .unwrap();
        crate::sessions::git(&root, &["init", "-q"]).unwrap();
        root
    }

    fn seen(tag: &str, classes: &[&str]) -> Seen {
        Seen {
            tag: tag.into(),
            classes: classes.iter().map(|c| (*c).to_owned()).collect(),
        }
    }

    fn title() -> Picked {
        Picked {
            trail: vec![seen("h2", &["text-lg"]), seen("section", &["flex", "p-4"])],
            names: vec!["Card".into(), "Page".into()],
            text: Some("Next matches".into()),
            // Inside the Card, not its outermost element: a use of the Card cannot style it.
            root: 0,
        }
    }

    #[test]
    fn an_element_is_found_with_its_uses_and_its_translated_text() {
        let root = project("find");
        let places = find(&root, &title());
        assert_eq!(places.len(), 1, "{places:?}");
        let place = &places[0];
        assert_eq!((place.file.as_str(), place.line, place.uses), ("src/card.tsx", 5, 2));
        assert_eq!(place.classes, ["text-lg"]);
        assert!(place.editable);
        let text = place.text.as_ref().unwrap();
        assert_eq!(
            (text.file.as_str(), text.value.as_str()),
            ("messages/en.json", "Next matches")
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn the_outermost_element_of_a_shared_component_is_offered_on_one_use_too() {
        let root = project("instances");
        let section = Picked {
            trail: vec![seen("section", &["flex", "p-4"])],
            names: vec!["Card".into(), "Page".into()],
            text: None,
            root: 1,
        };
        let places = find(&root, &section);
        let found: Vec<(&str, usize, Option<&str>)> = places
            .iter()
            .map(|p| (p.file.as_str(), p.line, p.instance.as_deref()))
            .collect();
        assert_eq!(
            found,
            [
                ("src/card.tsx", 4, None),
                ("src/page.tsx", 1, Some("Card")),
                ("src/page.tsx", 1, Some("Card")),
            ]
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_write_is_a_step_of_the_canvas_s_history() {
        let root = project("write");
        let canvases = Canvases::default();
        let place = find(&root, &title()).remove(0);
        let write = Write::Classes {
            edit: ClassEdit {
                remove: vec!["text-lg".into()],
                add: vec!["text-xl".into()],
            },
        };
        let on_disk = || fs::read_to_string(root.join("src/card.tsx")).unwrap();
        let done = write_in(
            &canvases,
            None,
            &root,
            &place.file,
            (&place.hash, place.start),
            "Change the text size",
            &write,
        )
        .unwrap();
        assert_eq!(on_disk(), CARD.replace("text-lg", "text-xl"));
        assert_eq!(done.classes, ["text-xl"]);
        assert!(done.state.can_undo);
        // Once more from what it answered, then both taken back and put again.
        let again = Write::Classes {
            edit: ClassEdit {
                remove: vec![],
                add: vec!["max-md:text-sm".into()],
            },
        };
        write_in(
            &canvases,
            None,
            &root,
            &place.file,
            (&done.hash, place.start),
            "x",
            &again,
        )
        .unwrap();
        canvases.undo(None, &root, "you").unwrap();
        assert_eq!(on_disk(), CARD.replace("text-lg", "text-xl"));
        canvases.undo(None, &root, "you").unwrap();
        assert_eq!(on_disk(), CARD);
        canvases.redo(None, &root, "you").unwrap();
        assert_eq!(on_disk(), CARD.replace("text-lg", "text-xl"));
        // Someone else changed the file: nothing of theirs is lost.
        fs::write(root.join("src/card.tsx"), "// mine\n").unwrap();
        let e = canvases.undo(None, &root, "you").unwrap_err();
        assert!(e.contains("src/card.tsx"), "{e}");
        assert_eq!(on_disk(), "// mine\n");
        let stale = write_in(
            &canvases,
            None,
            &root,
            &place.file,
            (&done.hash, place.start),
            "x",
            &write,
        );
        assert!(stale.unwrap_err().contains("changed since"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_translated_text_is_written_in_its_file() {
        let root = project("text");
        let text = find(&root, &title()).remove(0).text.unwrap();
        let write = Write::Text {
            text: "Coming \"up\"".into(),
        };
        let canvases = Canvases::default();
        write_in(
            &canvases,
            None,
            &root,
            &text.file,
            (&text.hash, text.start),
            "Change the text",
            &write,
        )
        .unwrap();
        let new = fs::read_to_string(root.join("messages/en.json")).unwrap();
        assert_eq!(
            new,
            "{\n  \"title\": \"Coming \\\"up\\\"\",\n  \"old\": { \"other\": \"Next matches\" }\n}\n"
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn only_the_project_s_own_files_are_written() {
        let root = project("inside");
        for file in ["../x.tsx", "/etc/x.tsx", "src/card.css", "src/gone.tsx"] {
            assert!(inside(&root, file).is_err(), "{file}");
        }
        assert!(inside(&root, "src/card.tsx").is_ok());
        fs::remove_dir_all(root).ok();
    }

    /// On a real project: `AVA_SOURCE_ROOT=… AVA_SOURCE_PICKED=picked.json cargo test -- --ignored real_project`.
    #[test]
    #[ignore = "needs a project"]
    fn real_project() {
        let root = PathBuf::from(std::env::var("AVA_SOURCE_ROOT").unwrap());
        let file = std::env::var("AVA_SOURCE_PICKED").unwrap();
        let all: Vec<Picked> = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
        for picked in all {
            let started = std::time::Instant::now();
            println!(
                "{:?}\n  {:#?}\n  {:?}",
                picked.trail[0],
                find(&root, &picked),
                started.elapsed()
            );
        }
    }
}
