//! A project's pages: the Overview's tabs after the overview itself, dashboards of blocks on Home's grid (profile.rs's
//! blocks, and the task blocks only a project has). A page is a YAML document, kept in the project's folder as
//! `.ava/pages/<slug>.yaml` so it is versioned with the repository and people and agents can edit it as a file; a
//! project without a folder keeps its pages in `ava.json`. Agents read and write them through `ava-pages`
//! (`page_*` tools, `mcp` below).

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::board::Caller;
use crate::profile::{Block, Origin};
use crate::store::{Project, Store};

type Result<T> = std::result::Result<T, String>;

/// Where a project's pages live in its folder.
pub const PAGES_DIR: &str = ".ava/pages";
/// Told to the UI when an agent changes a project's pages: the project's id.
pub const EVENT: &str = "ava://pages";
const MAX_PAGES: usize = 40;
const MAX_TITLE: usize = 80;
const MAX_SLUG: usize = 48;
const COLUMNS: u8 = 6;
/// The grids a page's blocks lay out on: 6 columns (or fewer), or a finer 12 or 24 for a Grafana dashboard's panels.
pub const GRIDS: [u8; 3] = [6, 12, 24];

/// A page's columns as the grid takes them: 2 to 6, or 12 or 24.
pub fn grid_columns(columns: u8) -> u8 {
    if GRIDS.contains(&columns) {
        columns
    } else {
        columns.clamp(2, COLUMNS)
    }
}

/// A page as its file holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageDoc {
    pub title: String,
    /// Who arranged it last: the user in AVA, or an agent through `ava-pages`.
    #[serde(default)]
    pub origin: Origin,
    /// The template it started from (`weekly`, `sprintPlanning`…).
    #[serde(default)]
    pub template: Option<String>,
    #[serde(default = "columns")]
    pub columns: u8,
    /// When it was made (ms since the epoch): the tabs follow it.
    #[serde(default)]
    pub created: u64,
    /// The window its monitoring blocks show (`6h`), unless a block says its own; the time picker starts there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range: Option<String>,
    /// How often its monitoring blocks read again (`1m`), unless a block says its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<String>,
    /// The Grafana dashboard it was imported from: importing it again updates this page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grafana: Option<GrafanaOrigin>,
    /// The data sources its blocks name (a Grafana dashboard's), each mapped to one of the project's sources.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub datasources: Vec<PageSource>,
    /// Its variables (Grafana's dashboard variables): pickers at the top, put into the queries that use them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub variables: Vec<crate::metrics_vars::Variable>,
    #[serde(default)]
    pub blocks: Vec<Block>,
}

fn columns() -> u8 {
    COLUMNS
}

/// The Grafana dashboard a page was imported from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrafanaOrigin {
    pub uid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<u64>,
}

/// A data source a page's blocks name (by `uid`: a Grafana dashboard's data source, `${DS_…}` input or variable),
/// and the project's source that reads for it. Through a Grafana source, `grafanaUid` is the data source of that
/// Grafana its queries go to (the `uid` itself when unset).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSource {
    pub uid: String,
    /// Grafana's plugin id: `grafana-postgresql-datasource`, `prometheus`, `loki`…
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The project's source (its id) that reads for it; none yet when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grafana_uid: Option<String>,
}

/// A page and its name in the project (`weekly` for `.ava/pages/weekly.yaml`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub slug: String,
    #[serde(flatten)]
    pub doc: PageDoc,
    /// Why its file can't be read: it shows empty, with the reason, until the file is fixed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Its file, when the project has a folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
}

/// Where a project's pages are.
enum Place {
    Folder(PathBuf),
    Data,
}

fn place(project: &Project) -> Place {
    project
        .path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .map_or(Place::Data, Place::Folder)
}

fn project_of(store: &Store, id: &str) -> Result<Project> {
    store
        .read(|d| d.projects.iter().find(|p| p.id == id).cloned())
        .ok_or_else(crate::projects::not_found)
}

// The pages.

/// The project's pages, in the order they were made.
pub fn list(store: &Store, project_id: &str) -> Result<Vec<Page>> {
    let project = project_of(store, project_id)?;
    let mut pages = match place(&project) {
        Place::Folder(root) => read_dir(&root),
        Place::Data => project.pages,
    };
    pages.sort_by(|a, b| a.doc.created.cmp(&b.doc.created).then_with(|| a.slug.cmp(&b.slug)));
    Ok(pages)
}

pub fn get(store: &Store, project_id: &str, slug: &str) -> Result<Page> {
    list(store, project_id)?
        .into_iter()
        .find(|p| p.slug == slug)
        .ok_or_else(|| format!("There is no page “{slug}”: see page_list."))
}

/// Writes a page, a new one or over the one of its slug, cleaned; `origin` says who arranged it.
pub fn save(store: &Store, project_id: &str, page: Page, origin: Origin) -> Result<Page> {
    let project = project_of(store, project_id)?;
    let existing = list(store, project_id)?;
    let before = existing.iter().find(|p| p.slug == page.slug);
    if before.is_none() && existing.len() >= MAX_PAGES {
        return Err(format!("A project holds {MAX_PAGES} pages at most."));
    }
    let mut page = clean(page)?;
    page.doc.origin = origin;
    page.doc.created = before
        .map(|p| p.doc.created)
        .filter(|c| *c > 0)
        .or(Some(page.doc.created).filter(|c| *c > 0))
        .unwrap_or_else(crate::projects::now);
    match place(&project) {
        Place::Folder(root) => {
            write_file(&root, &page)?;
            page.file = Some(file_of(&root, &page.slug).to_string_lossy().into_owned());
        }
        Place::Data => {
            let stored = Page {
                error: None,
                file: None,
                ..page.clone()
            };
            store.write(|d| {
                let project = d
                    .projects
                    .iter_mut()
                    .find(|p| p.id == project_id)
                    .ok_or_else(crate::projects::not_found)?;
                match project.pages.iter_mut().find(|p| p.slug == stored.slug) {
                    Some(old) => *old = stored,
                    None => project.pages.push(stored),
                }
                Ok(())
            })?;
        }
    }
    Ok(page)
}

/// A new page from a template, its slug made from its title.
pub fn create(store: &Store, project_id: &str, title: &str, template: &str, origin: Origin) -> Result<Page> {
    let mut doc = template_doc(template).ok_or_else(|| {
        format!(
            "There is no template “{template}”: {}.",
            TEMPLATES.iter().map(|t| t.id).collect::<Vec<_>>().join(", ")
        )
    })?;
    let title = title.trim();
    if !title.is_empty() {
        doc.title = title.to_owned();
    }
    let taken: Vec<String> = list(store, project_id)?.into_iter().map(|p| p.slug).collect();
    let slug = free_slug(&doc.title, &taken);
    save(
        store,
        project_id,
        Page {
            slug,
            doc,
            error: None,
            file: None,
        },
        origin,
    )
}

pub fn delete(store: &Store, project_id: &str, slug: &str) -> Result<()> {
    check_slug(slug)?;
    let project = project_of(store, project_id)?;
    match place(&project) {
        Place::Folder(root) => {
            let mut gone = false;
            for ext in ["yaml", "yml"] {
                let path = root.join(PAGES_DIR).join(format!("{slug}.{ext}"));
                if path.is_file() {
                    fs::remove_file(&path).map_err(|e| format!("Could not delete {}: {e}", path.display()))?;
                    gone = true;
                }
            }
            if gone {
                Ok(())
            } else {
                Err(format!("There is no page “{slug}”."))
            }
        }
        Place::Data => store.write(|d| {
            let project = d
                .projects
                .iter_mut()
                .find(|p| p.id == project_id)
                .ok_or_else(crate::projects::not_found)?;
            let before = project.pages.len();
            project.pages.retain(|p| p.slug != slug);
            if project.pages.len() == before {
                return Err(format!("There is no page “{slug}”."));
            }
            Ok(())
        }),
    }
}

/// The title trimmed, the columns in the grid, the blocks checked as the grid takes them.
fn clean(mut page: Page) -> Result<Page> {
    check_slug(&page.slug)?;
    page.doc.title = page.doc.title.trim().to_owned();
    if page.doc.title.is_empty() {
        return Err("A page needs a title.".into());
    }
    if page.doc.title.chars().count() > MAX_TITLE {
        return Err(format!("A page's title is {MAX_TITLE} characters at most."));
    }
    page.doc.columns = grid_columns(page.doc.columns);
    page.doc.template = page.doc.template.map(|t| t.trim().to_owned()).filter(|t| !t.is_empty());
    clean_monitoring(&mut page.doc)?;
    crate::profile::clean_page_blocks(&mut page.doc.blocks, page.doc.columns)?;
    page.error = None;
    Ok(page)
}

/// A page's window, refresh, sources and variables, checked.
pub fn clean_monitoring(doc: &mut PageDoc) -> Result<()> {
    let trimmed = |v: Option<String>| v.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    doc.range = match trimmed(doc.range.take()) {
        Some(range) => Some(crate::metrics::clean_range(&range)?),
        None => None,
    };
    doc.refresh = match trimmed(doc.refresh.take()) {
        Some(refresh) => crate::metrics::clean_refresh(&refresh)?,
        None => None,
    };
    let mut seen: Vec<String> = Vec::new();
    doc.datasources.retain_mut(|d| {
        d.uid = d.uid.trim().to_owned();
        d.kind = trimmed(d.kind.take());
        d.name = trimmed(d.name.take());
        d.source = trimmed(d.source.take());
        d.grafana_uid = trimmed(d.grafana_uid.take());
        let fresh = !d.uid.is_empty() && !seen.contains(&d.uid);
        seen.push(d.uid.clone());
        fresh
    });
    crate::metrics_vars::clean(&mut doc.variables)
}

/// A slug is a file's name: lowercase letters, digits and dashes.
fn check_slug(slug: &str) -> Result<()> {
    let fine = !slug.is_empty()
        && slug.len() <= MAX_SLUG
        && !slug.starts_with('-')
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if fine {
        Ok(())
    } else {
        Err(format!(
            "“{slug}” is not a page's name: lowercase letters, digits and dashes, {MAX_SLUG} at most."
        ))
    }
}

/// The title as a slug (`Sprint review` → `sprint-review`), numbered when taken.
pub fn free_slug(title: &str, taken: &[String]) -> String {
    let mut base = String::new();
    for c in title.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c);
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    let mut base: String = base.trim_end_matches('-').chars().take(MAX_SLUG - 4).collect();
    base = base.trim_end_matches('-').to_owned();
    if base.is_empty() {
        base = "page".into();
    }
    let mut slug = base.clone();
    let mut n = 2;
    while taken.contains(&slug) {
        slug = format!("{base}-{n}");
        n += 1;
    }
    slug
}

// The files.

fn file_of(root: &Path, slug: &str) -> PathBuf {
    root.join(PAGES_DIR).join(format!("{slug}.yaml"))
}

/// The pages in the folder's `.ava/pages/`; a file that can't be read is a page that says why.
fn read_dir(root: &Path) -> Vec<Page> {
    let Ok(entries) = fs::read_dir(root.join(PAGES_DIR)) else {
        return Vec::new();
    };
    let mut pages = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(slug) = path
            .extension()
            .filter(|e| *e == "yaml" || *e == "yml")
            .and_then(|_| path.file_stem())
            .and_then(|s| s.to_str())
            .map(str::to_owned)
        else {
            continue;
        };
        if check_slug(&slug).is_err() || pages.iter().any(|p: &Page| p.slug == slug) {
            continue;
        }
        let file = Some(path.to_string_lossy().into_owned());
        let read = fs::read_to_string(&path)
            .map_err(|e| e.to_string())
            .and_then(|text| from_yaml(&text))
            .and_then(|doc| {
                clean(Page {
                    slug: slug.clone(),
                    doc,
                    error: None,
                    file: None,
                })
            });
        pages.push(match read {
            Ok(page) => Page { file, ..page },
            Err(e) => Page {
                slug: slug.clone(),
                doc: PageDoc {
                    title: slug.clone(),
                    origin: Origin::User,
                    template: None,
                    columns: COLUMNS,
                    created: entry
                        .metadata()
                        .and_then(|m| m.created())
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map_or(0, |d| d.as_millis() as u64),
                    range: None,
                    refresh: None,
                    grafana: None,
                    datasources: Vec::new(),
                    variables: Vec::new(),
                    blocks: Vec::new(),
                },
                error: Some(e),
                file,
            },
        });
    }
    pages
}

/// Writes the page's file through a temporary file renamed into place; `.ava/pages/` shows to git (an older AVA kept
/// the whole `.ava/` out of it).
fn write_file(root: &Path, page: &Page) -> Result<()> {
    let path = file_of(root, &page.slug);
    let failed = |e: std::io::Error| format!("Could not write {}: {e}", path.display());
    let dir = root.join(PAGES_DIR);
    fs::create_dir_all(&dir).map_err(failed)?;
    crate::isolation::narrow_exclude(root, ".ava/", ".ava/design/");
    let text = to_yaml(&page.doc)?;
    let temp = dir.join(format!(".{}.yaml.{}.tmp", page.slug, std::process::id()));
    fs::write(&temp, text).map_err(failed)?;
    if let Err(e) = fs::rename(&temp, &path) {
        let _ = fs::remove_file(&temp);
        return Err(failed(e));
    }
    // A `.yml` of the same page would shadow or double it.
    let _ = fs::remove_file(root.join(PAGES_DIR).join(format!("{}.yml", page.slug)));
    Ok(())
}

// YAML.

/// The page as YAML: what is unset (empty lists, `hidden: false`, nulls) left out, so it reads as written by hand.
pub fn to_yaml(doc: &PageDoc) -> Result<String> {
    let mut value = serde_json::to_value(doc).map_err(|e| e.to_string())?;
    prune(&mut value);
    let body = yaml_serde::to_string(&value).map_err(|e| e.to_string())?;
    Ok(format!(
        "# An AVA page: the project's Overview shows it as a tab. Agents edit it with the ava-pages tools.\n{body}"
    ))
}

pub fn prune(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for v in map.values_mut() {
                prune(v);
            }
            map.retain(|_, v| match v {
                Value::Null | Value::Bool(false) => false,
                Value::Array(a) => !a.is_empty(),
                Value::Object(o) => !o.is_empty(),
                _ => true,
            });
        }
        Value::Array(list) => list.iter_mut().for_each(prune),
        _ => {}
    }
}

/// A page from YAML, written by hand or by an agent: a block without an id gets one, without a size its kind's.
pub fn from_yaml(text: &str) -> Result<PageDoc> {
    let mut value: Value = yaml_serde::from_str(text).map_err(|e| format!("The YAML can't be read: {e}"))?;
    let map = value
        .as_object_mut()
        .ok_or("A page is a YAML mapping: title, columns and blocks.")?;
    if let Some(blocks) = map.get_mut("blocks").and_then(Value::as_array_mut) {
        let mut used: Vec<String> = blocks
            .iter()
            .filter_map(|b| b.get("id").and_then(Value::as_str).map(str::to_owned))
            .collect();
        let mut n = 1;
        for block in blocks.iter_mut() {
            let Some(block) = block.as_object_mut() else {
                return Err("Each block is a mapping with a kind.".into());
            };
            if block.get("id").and_then(Value::as_str).is_none() {
                while used.contains(&format!("b{n}")) {
                    n += 1;
                }
                used.push(format!("b{n}"));
                block.insert("id".into(), json!(format!("b{n}")));
            }
            let kind = block.get("kind").and_then(Value::as_str).unwrap_or_default();
            let (w, h) = default_size(kind);
            block.entry("w").or_insert(json!(w));
            block.entry("h").or_insert(json!(h));
        }
    }
    serde_json::from_value(value).map_err(|e| format!("The page can't be read: {e}"))
}

// The kinds of blocks and the templates.

/// A kind of block a page takes, for agents: what it shows and the fields it reads.
pub struct KindInfo {
    pub kind: &'static str,
    pub about: &'static str,
    pub size: (u8, u8),
}

pub const KINDS: [KindInfo; 22] = [
    KindInfo {
        kind: "taskList",
        about: "The tasks that pass `filter`, as rows, most pressing first.",
        size: (3, 2),
    },
    KindInfo {
        kind: "taskChart",
        about: "The tasks that pass `filter` grouped by `field` (status, type, priority, service, tag, member, size, \
                version, doneWeek), as a `chart` (bar or donut), counting tasks or their points (`measure`).",
        size: (3, 2),
    },
    KindInfo {
        kind: "taskCount",
        about: "How many tasks pass `filter` (or their points, `measure: points`), under `title`.",
        size: (1, 1),
    },
    KindInfo {
        kind: "services",
        about: "The project's services: their repository, open work and the checks of their open pull or merge requests.",
        size: (3, 2),
    },
    KindInfo {
        kind: "metricSeries",
        about: "The project's metrics (its metrics source, a Prometheus API) over time, a line a series: `queries` \
                (expr: PromQL, legend: `{{label}}`), `unit`, `thresholds`, `range` (6h), `refresh` (30s), `min`, `max`.",
        size: (3, 2),
    },
    KindInfo {
        kind: "metricStat",
        about: "One number from `queries`' first series, summed up by `reduce` (last, mean, max, min, sum, first), \
                coloured by `thresholds`, with its trend.",
        size: (1, 1),
    },
    KindInfo {
        kind: "metricGauge",
        about: "One value of `queries` on an arc from `min` to `max` (0 to 100 by default), coloured by `thresholds`.",
        size: (1, 1),
    },
    KindInfo {
        kind: "metricTable",
        about: "The series of `queries` now (an instant query), a row each: their labels and value.",
        size: (3, 2),
    },
    KindInfo {
        kind: "note",
        about: "Markdown, in `text`.",
        size: (2, 1),
    },
    KindInfo {
        kind: "heading",
        about: "A section title across the page, in `text`.",
        size: (6, 1),
    },
    KindInfo {
        kind: "link",
        about: "A link to `url`, with its preview.",
        size: (2, 1),
    },
    KindInfo {
        kind: "links",
        about: "A list of `links` (label, url).",
        size: (2, 2),
    },
    KindInfo {
        kind: "image",
        about: "A picture at `url` (https), with `text` as its caption.",
        size: (2, 2),
    },
    KindInfo {
        kind: "quote",
        about: "A line in `text`, by `title`.",
        size: (2, 1),
    },
    KindInfo {
        kind: "repo",
        about: "A GitHub repository, `url: owner/name`.",
        size: (2, 1),
    },
    KindInfo {
        kind: "stack",
        about: "Blocks stacked on one tile, in `items`.",
        size: (2, 1),
    },
    KindInfo {
        kind: "activity",
        about: "The time spent on the project a day, over 7 or 30 days.",
        size: (4, 2),
    },
    KindInfo {
        kind: "shipped",
        about: "Tasks done a day, over the last one or two weeks.",
        size: (2, 1),
    },
    KindInfo {
        kind: "heatmap",
        about: "The year's days on the project, as a heatmap.",
        size: (4, 1),
    },
    KindInfo {
        kind: "hours",
        about: "When in the day the work happens.",
        size: (2, 1),
    },
    KindInfo {
        kind: "codeLanguages",
        about: "The languages edited in the Code tab.",
        size: (2, 1),
    },
    KindInfo {
        kind: "time",
        about: "The time spent on the project.",
        size: (2, 1),
    },
];

fn default_size(kind: &str) -> (u8, u8) {
    KINDS.iter().find(|k| k.kind == kind).map_or((2, 1), |k| k.size)
}

pub struct TemplateInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub about: &'static str,
}

pub const TEMPLATES: [TemplateInfo; 5] = [
    TemplateInfo {
        id: "weekly",
        label: "Weekly",
        about: "The week at a glance: what is in progress, in review and shipped, and the week's notes.",
    },
    TemplateInfo {
        id: "sprintPlanning",
        label: "Sprint planning",
        about: "What is ready, the backlog, and the open work by service and by person.",
    },
    TemplateInfo {
        id: "sprintReview",
        label: "Sprint review",
        about: "What shipped in the last two weeks, the velocity in points a week, and what to change.",
    },
    TemplateInfo {
        id: "servicesHealth",
        label: "Services health",
        about: "Each service's state, its open bugs and the open work by status.",
    },
    TemplateInfo {
        id: "blank",
        label: "Blank",
        about: "An empty page to fill with blocks.",
    },
];

/// The statuses of open work: started or ready, not the backlog, drafts or what is done.
const OPEN: [&str; 5] = ["todo", "inProgress", "inTesting", "inReview", "waitingForMerge"];
const STARTED: [&str; 4] = ["inProgress", "inTesting", "inReview", "waitingForMerge"];

struct B {
    kind: &'static str,
    w: u8,
    h: u8,
    title: Option<&'static str>,
    text: Option<&'static str>,
    filter: Value,
    field: Option<&'static str>,
    chart: Option<&'static str>,
    measure: Option<&'static str>,
}

const fn b(kind: &'static str, w: u8, h: u8) -> B {
    B {
        kind,
        w,
        h,
        title: None,
        text: None,
        filter: Value::Null,
        field: None,
        chart: None,
        measure: None,
    }
}

impl B {
    fn title(mut self, title: &'static str) -> Self {
        self.title = Some(title);
        self
    }
    fn text(mut self, text: &'static str) -> Self {
        self.text = Some(text);
        self
    }
    fn filter(mut self, filter: Value) -> Self {
        self.filter = filter;
        self
    }
    fn chart(mut self, field: &'static str, chart: &'static str) -> Self {
        self.field = Some(field);
        self.chart = Some(chart);
        self
    }
    fn points(mut self) -> Self {
        self.measure = Some("points");
        self
    }
}

fn blocks(list: Vec<B>) -> Vec<Block> {
    list.into_iter()
        .enumerate()
        .map(|(i, b)| Block {
            id: format!("b{}", i + 1),
            kind: b.kind.into(),
            w: b.w,
            h: b.h,
            title: b.title.map(str::to_owned),
            text: b.text.map(str::to_owned),
            filter: match b.filter {
                Value::Object(map) => Some(map),
                _ => None,
            },
            field: b.field.map(str::to_owned),
            chart: b.chart.map(str::to_owned),
            measure: b.measure.map(str::to_owned),
            ..Block::default()
        })
        .collect()
}

/// A template's page, untitled blocks and all (`created` is set when it is saved).
pub fn template_doc(id: &str) -> Option<PageDoc> {
    let info = TEMPLATES.iter().find(|t| t.id == id)?;
    let list = match id {
        "weekly" => vec![
            b("taskCount", 1, 1)
                .title("In progress")
                .filter(json!({ "statuses": ["inProgress"] })),
            b("taskCount", 1, 1)
                .title("In review")
                .filter(json!({ "statuses": ["inTesting", "inReview", "waitingForMerge"] })),
            b("taskCount", 1, 1)
                .title("Shipped")
                .filter(json!({ "statuses": ["done"], "doneWithin": 7 })),
            b("taskCount", 1, 1)
                .title("Overdue")
                .filter(json!({ "dues": ["overdue"] })),
            b("note", 2, 1)
                .title("Notes")
                .text("Decisions, blockers and the focus for next week."),
            b("taskList", 3, 2)
                .title("In progress")
                .filter(json!({ "statuses": STARTED })),
            b("taskList", 3, 2)
                .title("Shipped this week")
                .filter(json!({ "statuses": ["done"], "doneWithin": 7 })),
            b("activity", 4, 2).title("Time on the project"),
            b("shipped", 2, 2),
        ],
        "sprintPlanning" => vec![
            b("taskCount", 1, 1)
                .title("Ready")
                .filter(json!({ "statuses": ["todo"] })),
            b("taskCount", 1, 1)
                .title("Points ready")
                .filter(json!({ "statuses": ["todo"] }))
                .points(),
            b("taskCount", 1, 1)
                .title("Backlog")
                .filter(json!({ "statuses": ["backlog"] })),
            b("taskCount", 1, 1)
                .title("Urgent or high")
                .filter(json!({ "statuses": OPEN, "priorities": ["urgent", "high"] })),
            b("note", 2, 1)
                .title("Sprint goal")
                .text("What this sprint is for, in a sentence."),
            b("taskList", 3, 2)
                .title("Ready")
                .filter(json!({ "statuses": ["todo"] })),
            b("taskList", 3, 2)
                .title("Backlog")
                .filter(json!({ "statuses": ["backlog"] })),
            b("taskChart", 3, 2)
                .title("Open work by service")
                .filter(json!({ "statuses": OPEN }))
                .chart("service", "bar")
                .points(),
            b("taskChart", 3, 2)
                .title("Open work by person")
                .filter(json!({ "statuses": OPEN }))
                .chart("member", "donut"),
        ],
        "sprintReview" => vec![
            b("taskCount", 1, 1)
                .title("Shipped")
                .filter(json!({ "statuses": ["done"], "doneWithin": 14 })),
            b("taskCount", 1, 1)
                .title("Points shipped")
                .filter(json!({ "statuses": ["done"], "doneWithin": 14 }))
                .points(),
            b("taskCount", 1, 1)
                .title("Bugs fixed")
                .filter(json!({ "statuses": ["done"], "types": ["bug"], "doneWithin": 14 })),
            b("taskCount", 1, 1)
                .title("Still in progress")
                .filter(json!({ "statuses": STARTED })),
            b("note", 2, 1).title("Retro").text("What went well, what to change."),
            b("taskChart", 4, 2)
                .title("Velocity, points a week")
                .filter(json!({ "statuses": ["done"] }))
                .chart("doneWeek", "bar")
                .points(),
            b("taskChart", 2, 2)
                .title("Shipped by type")
                .filter(json!({ "statuses": ["done"], "doneWithin": 14 }))
                .chart("type", "donut"),
            b("taskList", 6, 2)
                .title("Shipped this sprint")
                .filter(json!({ "statuses": ["done"], "doneWithin": 14 })),
        ],
        "servicesHealth" => vec![
            b("services", 6, 2),
            b("taskChart", 3, 2)
                .title("Open bugs by service")
                .filter(json!({ "statuses": OPEN, "types": ["bug"] }))
                .chart("service", "bar"),
            b("taskChart", 3, 2)
                .title("Open work by status")
                .filter(json!({ "statuses": OPEN }))
                .chart("status", "donut"),
            b("taskList", 6, 2)
                .title("Open bugs")
                .filter(json!({ "statuses": OPEN, "types": ["bug"] })),
        ],
        _ => Vec::new(),
    };
    Some(PageDoc {
        title: info.label.to_owned(),
        origin: Origin::User,
        template: Some(info.id.to_owned()),
        columns: COLUMNS,
        created: 0,
        range: None,
        refresh: None,
        grafana: None,
        datasources: Vec::new(),
        variables: Vec::new(),
        blocks: blocks(list),
    })
}

// The UI's commands.

/// A template as the "New page" menu lists it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: &'static str,
    pub label: &'static str,
    pub about: &'static str,
}

#[tauri::command]
pub fn page_templates() -> Vec<Template> {
    TEMPLATES
        .iter()
        .map(|t| Template {
            id: t.id,
            label: t.label,
            about: t.about,
        })
        .collect()
}

/// A template's page, to put a page's blocks back as its template had them.
#[tauri::command]
pub fn page_template(template: String) -> Result<PageDoc> {
    template_doc(&template).ok_or_else(|| format!("There is no template “{template}”."))
}

#[tauri::command]
pub fn project_pages(store: State<'_, Store>, project_id: String) -> Result<Vec<Page>> {
    list(&store, &project_id)
}

#[tauri::command]
pub fn create_project_page(
    store: State<'_, Store>,
    project_id: String,
    title: String,
    template: String,
) -> Result<Page> {
    create(&store, &project_id, &title, &template, Origin::User)
}

#[tauri::command]
pub fn save_project_page(store: State<'_, Store>, project_id: String, page: Page) -> Result<Page> {
    save_from_ui(&store, &project_id, page)
}

/// The UI's save: a file that can't be read is never written over with the empty page AVA shows for it, so what was
/// written by hand stays until it is fixed (or deleted, or rewritten by an agent that read it with page_read).
fn save_from_ui(store: &Store, project_id: &str, page: Page) -> Result<Page> {
    if let Some(broken) = list(store, project_id)?
        .into_iter()
        .find(|p| p.slug == page.slug && p.error.is_some())
    {
        return Err(format!(
            "{} can't be read, so AVA leaves it as it is: fix it, or delete the page.",
            broken.file.as_deref().unwrap_or(&broken.slug)
        ));
    }
    save(store, project_id, page, Origin::User)
}

#[tauri::command]
pub fn delete_project_page(store: State<'_, Store>, project_id: String, slug: String) -> Result<()> {
    delete(&store, &project_id, &slug)
}

// The tools of `ava-pages`.

/// The pages' tools start with it: their calls go here.
pub const PREFIX: &str = "page_";

pub fn tools() -> Vec<Value> {
    let project = json!({
        "type": "string",
        "description": "The project's id or name; default: the project you were launched in.",
    });
    let slug = json!({
        "type": "string",
        "description": "The page's name, its file's: `weekly` for `.ava/pages/weekly.yaml`.",
    });
    vec![
        json!({
            "name": "page_list",
            "description": "The project's Overview pages (its tabs after the overview): slug, title, blocks, who \
                arranged it last and its file.",
            "inputSchema": { "type": "object", "properties": { "project": project } },
        }),
        json!({
            "name": "page_read",
            "description": "A page as YAML: title, columns (2 to 6, or 12 or 24), blocks (id, kind, w, h, title, text, filter, \
                field, chart, measure). Edit it and give it back to page_write.",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "slug": slug },
                "required": ["slug"],
            },
        }),
        json!({
            "name": "page_write",
            "description": "Creates or replaces a page from YAML (as page_read gives it), or makes one from a \
                template (`template`, see page_kinds). Without a slug, a new page named after its title. Blocks \
                without an id or a size get one. The user sees it at once in the Overview's tabs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "slug": slug,
                    "yaml": { "type": "string", "description": "The whole page, as YAML." },
                    "template": { "type": "string", "description": "Instead of yaml: weekly, sprintPlanning, \
                        sprintReview, servicesHealth or blank." },
                    "title": { "type": "string", "description": "With a template: the page's title." },
                },
            },
        }),
        json!({
            "name": "page_delete",
            "description": "Deletes a page (its file, when the project has a folder).",
            "inputSchema": {
                "type": "object",
                "properties": { "project": project, "slug": slug },
                "required": ["slug"],
            },
        }),
        json!({
            "name": "page_import_grafana",
            "description": "Makes a page of a Grafana dashboard's JSON (as Grafana exports it): panels become blocks \
                (time series, stat, gauge, table, text; others a note that says what they were), gridPos the grid, \
                targets their queries as written (PromQL, SQL…), the dashboard's variables the page's. Each data \
                source it names is mapped to one of the project's sources (a Grafana source first, else one of the \
                same type). Importing the same dashboard again updates its page. Answers with the page's YAML and \
                what did not come across.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": project,
                    "json": { "type": "string", "description": "The dashboard's JSON." },
                    "title": { "type": "string", "description": "The page's title; default: the dashboard's." },
                    "update": { "type": "boolean", "description": "Update the page made from the same dashboard \
                        before (default true); false makes a new page." },
                },
                "required": ["json"],
            },
        }),
        json!({
            "name": "page_kinds",
            "description": "The kinds of blocks a page takes (what each shows, its usual size), the task filter's \
                keys, and the templates.",
            "inputSchema": { "type": "object", "properties": {} },
        }),
    ]
}

pub fn call(name: &str, args: &Value, app: &AppHandle, caller: &Caller) -> Result<String> {
    let store = app.state::<Store>();
    let answer = run(name, args, &store, caller)?;
    if let Some(project) = answer.changed.as_deref() {
        let _ = app.emit(EVENT, project);
    }
    Ok(answer.text)
}

struct Answer {
    text: String,
    /// The project whose pages changed.
    changed: Option<String>,
}

fn run(name: &str, args: &Value, store: &Store, caller: &Caller) -> Result<Answer> {
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    let project = || -> Result<String> {
        match text("project") {
            Some(key) => store.read(|d| crate::board::position(&d.projects, key).map(|i| d.projects[i].id.clone())),
            None => caller.project.clone().ok_or_else(|| {
                "Say which project: the project argument (an id or a name), or start the agent from AVA.".into()
            }),
        }
    };
    let read = |text: String| Answer { text, changed: None };
    let writable = |project: &str| store.read(|d| crate::design::mcp::may_change(d, caller, project, "pages"));
    match name {
        "page_list" => {
            let pages = list(store, &project()?)?;
            let rows: Vec<Value> = pages
                .iter()
                .map(|p| {
                    json!({
                        "slug": p.slug,
                        "title": p.doc.title,
                        "blocks": p.doc.blocks.len(),
                        "origin": p.doc.origin,
                        "file": p.file.as_deref().unwrap_or("(in AVA's data: the project has no folder)"),
                        "error": p.error,
                    })
                })
                .collect();
            Ok(read(serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())?))
        }
        "page_read" => {
            let slug = text("slug").ok_or("Give the page's slug: see page_list.")?;
            let page = get(store, &project()?, slug)?;
            if let Some(error) = &page.error {
                let file = page.file.as_deref().unwrap_or_default();
                let raw = fs::read_to_string(file).unwrap_or_default();
                return Ok(read(format!("# {file} can't be read: {error}\n{raw}")));
            }
            Ok(read(to_yaml(&page.doc)?))
        }
        "page_write" => {
            let project = project()?;
            writable(&project)?;
            let page = if let Some(yaml) = args.get("yaml").and_then(Value::as_str) {
                let doc = from_yaml(yaml)?;
                let slug = match text("slug") {
                    Some(slug) => slug.to_owned(),
                    None => {
                        let taken: Vec<String> = list(store, &project)?.into_iter().map(|p| p.slug).collect();
                        free_slug(&doc.title, &taken)
                    }
                };
                save(
                    store,
                    &project,
                    Page {
                        slug,
                        doc,
                        error: None,
                        file: None,
                    },
                    Origin::Agent,
                )?
            } else if let Some(template) = text("template") {
                match text("slug") {
                    // The slug asked for: the template's page is written there, as a YAML one would be.
                    Some(slug) => {
                        check_slug(slug)?;
                        let mut doc = template_doc(template)
                            .ok_or_else(|| format!("There is no template “{template}”: see page_kinds."))?;
                        if let Some(title) = text("title") {
                            title.clone_into(&mut doc.title);
                        }
                        save(
                            store,
                            &project,
                            Page {
                                slug: slug.to_owned(),
                                doc,
                                error: None,
                                file: None,
                            },
                            Origin::Agent,
                        )?
                    }
                    None => create(
                        store,
                        &project,
                        text("title").unwrap_or_default(),
                        template,
                        Origin::Agent,
                    )?,
                }
            } else {
                return Err("Give the page as yaml, or a template.".into());
            };
            let where_ = page.file.clone().unwrap_or_else(|| "AVA's data".into());
            Ok(Answer {
                text: format!(
                    "Wrote “{}” ({}) to {where_}:\n{}",
                    page.doc.title,
                    page.slug,
                    to_yaml(&page.doc)?
                ),
                changed: Some(project),
            })
        }
        "page_delete" => {
            let project = project()?;
            writable(&project)?;
            let slug = text("slug").ok_or("Give the page's slug: see page_list.")?;
            delete(store, &project, slug)?;
            Ok(Answer {
                text: format!("Deleted the page {slug}."),
                changed: Some(project),
            })
        }
        "page_import_grafana" => {
            let project = project()?;
            writable(&project)?;
            let json = args
                .get("json")
                .and_then(Value::as_str)
                .ok_or("Give the dashboard's JSON.")?;
            let update = args.get("update").and_then(Value::as_bool).unwrap_or(true);
            let (page, notes) = crate::grafana::import_into(
                store,
                &project,
                json,
                &std::collections::BTreeMap::new(),
                text("title"),
                update,
                Origin::Agent,
            )?;
            let where_ = page.file.clone().unwrap_or_else(|| "AVA's data".into());
            let mut text = format!("Imported “{}” ({}) to {where_}.\n", page.doc.title, page.slug);
            for note in notes {
                text.push_str(&format!("- {note}\n"));
            }
            text.push('\n');
            text.push_str(&to_yaml(&page.doc)?);
            Ok(Answer {
                text,
                changed: Some(project),
            })
        }
        "page_kinds" => {
            let kinds: Vec<Value> = KINDS
                .iter()
                .map(|k| json!({ "kind": k.kind, "about": k.about, "w": k.size.0, "h": k.size.1 }))
                .collect();
            let templates: Vec<Value> = TEMPLATES
                .iter()
                .map(|t| json!({ "id": t.id, "label": t.label, "about": t.about }))
                .collect();
            let mut out = Map::new();
            out.insert("kinds".into(), json!(kinds));
            out.insert(
                "filter".into(),
                json!({
                    "statuses": "backlog, draft, todo, inProgress, inTesting, inReview, waitingForMerge, done",
                    "types": "feature, bug, chore, improvement, epic",
                    "priorities": "urgent, high, medium, low, none",
                    "services": "the services' ids (list_projects), or none",
                    "tags": "tag names, or none",
                    "members": "assignee ids: you, a person's or a member's id, or none",
                    "versions": "version names, or none",
                    "dues": "overdue, week, none",
                    "links": "pullRequest, issue, none",
                    "doneWithin": "done in the last so many days",
                    "text": "words in the title or description",
                    "archived": "true for the archived tasks only",
                }),
            );
            out.insert("fields".into(), json!(crate::profile::FIELDS));
            out.insert(
                "grid".into(),
                json!("6 columns by default (12 or 24 for a finer grid, as a Grafana import gets); w is 1 to columns, h 1 to 3 rows; blocks pack in order."),
            );
            out.insert(
                "monitoring".into(),
                json!({
                    "sources": "The project's data sources, set by the user in Settings: Prometheus APIs, PostgreSQL databases (read-only), Grafana instances (any of their data sources). A block reads `datasource` (an entry of the page's `datasources` map, or a source's id), the project's first source when unset.",
                    "queries": "a list of { expr: PromQL or SQL, legend: \"{{label}} text\", format: time_series | table, datasource }; SQL takes Grafana's macros ($__timeFilter(col), $__timeGroupAlias(col, '5m'[, 0]), $__timeFrom()…): a time column and value columns make series, a `metric` column names them; $__rate_interval, $__interval and $__range are filled",
                    "variables": "the page's `variables`: { name, type: custom | constant | textbox | interval | query, query, datasource, multi, includeAll, allValue, current: [values] }; queries say $name, ${name}, ${name:sqlstring|csv|pipe|regex|raw|singlequote|doublequote}",
                    "page": "`range` (6h) and `refresh` (1m) at the page's level; a block's own range or refresh wins",
                    "fields": "a block's `fields`: { name, rename, unit, decimals, color, hidden } for its series or columns",
                    "unit": "Grafana's unit ids: percent, percentunit, s, ms, bytes, decbytes, bps, reqps, ops…",
                    "thresholds": "a list of { value, color } from the lowest; the first has no value; colors: green, yellow, orange, red, blue, purple, gray",
                    "range": "the window back from now: 15m, 1h, 6h, 24h, 7d",
                    "refresh": "how often it reads again: 30s, 1m, 5m (10s at least); never when unset",
                    "reduce": "a stat's or a gauge's value: last (default), mean, max, min, sum, first",
                    "min, max, decimals": "a gauge's ends; the decimals shown",
                    "grafana": "page_import_grafana makes a page of a Grafana dashboard's JSON",
                }),
            );
            out.insert("templates".into(), json!(templates));
            Ok(read(serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?))
        }
        _ => Err(format!("There is no tool called {name}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_slugs_from_titles() {
        assert_eq!(free_slug("Sprint review", &[]), "sprint-review");
        assert_eq!(free_slug("  Q3 — Plan!  ", &[]), "q3-plan");
        assert_eq!(free_slug("Été", &[]), "t");
        assert_eq!(free_slug("!!!", &[]), "page");
        assert_eq!(free_slug("Weekly", &["weekly".into(), "weekly-2".into()]), "weekly-3");
        assert!(check_slug("../x").is_err());
        assert!(check_slug("Weekly").is_err());
        assert!(check_slug("weekly-2").is_ok());
    }

    #[test]
    fn every_template_is_a_page_the_grid_takes() {
        for t in TEMPLATES {
            let doc = template_doc(t.id).unwrap();
            let page = clean(Page {
                slug: "x".into(),
                doc: doc.clone(),
                error: None,
                file: None,
            })
            .unwrap_or_else(|e| panic!("{}: {e}", t.id));
            assert_eq!(page.doc.blocks.len(), doc.blocks.len());
            // Its YAML reads back as the same page.
            let back = from_yaml(&to_yaml(&page.doc).unwrap()).unwrap();
            assert_eq!(back, page.doc, "{}", t.id);
        }
        assert!(template_doc("nope").is_none());
        assert!(template_doc("blank").unwrap().blocks.is_empty());
    }

    #[test]
    fn reads_yaml_written_by_hand() {
        let doc = from_yaml(
            "title: Launch\nblocks:\n  - kind: taskCount\n    title: Open bugs\n    filter:\n      types: [bug]\n  - kind: note\n    text: |\n      ## Go/no-go\n      - [ ] Docs\n",
        )
        .unwrap();
        assert_eq!(doc.columns, 6);
        assert_eq!(doc.blocks[0].id, "b1");
        assert_eq!((doc.blocks[0].w, doc.blocks[0].h), (1, 1));
        assert_eq!(doc.blocks[1].id, "b2");
        assert_eq!((doc.blocks[1].w, doc.blocks[1].h), (2, 1));
        assert!(doc.blocks[1].text.as_deref().unwrap().contains("- [ ] Docs"));
        let yaml = to_yaml(&doc).unwrap();
        assert!(!yaml.contains("hidden"), "{yaml}");
        assert!(!yaml.contains("links"), "{yaml}");
        assert!(yaml.contains("types:"), "{yaml}");
        assert!(from_yaml("- a\n- b").is_err());
        assert!(from_yaml("title: [").is_err());
    }

    /// A folder of its own for each test.
    fn scratch(name: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("ava-pages-{name}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn store_with(path: Option<&Path>) -> Store {
        let store = Store::open(scratch("data").join("ava.json")).unwrap();
        let mut project: Project = serde_json::from_str(r#"{"id":"p1","name":"Halden","createdAt":1}"#).unwrap();
        project.path = path.map(|p| p.to_string_lossy().into_owned());
        store
            .write(|d| -> Result<()> {
                d.projects.push(project);
                Ok(())
            })
            .unwrap();
        store
    }

    #[test]
    fn a_project_without_a_folder_keeps_its_pages_in_its_data() {
        let store = store_with(None);
        let weekly = create(&store, "p1", "", "weekly", Origin::User).unwrap();
        assert_eq!(weekly.slug, "weekly");
        assert!(weekly.file.is_none());
        let again = create(&store, "p1", "Weekly", "blank", Origin::User).unwrap();
        assert_eq!(again.slug, "weekly-2");
        let listed = list(&store, "p1").unwrap();
        assert_eq!(
            listed.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>(),
            ["weekly", "weekly-2"]
        );
        assert_eq!(store.read(|d| d.projects[0].pages.len()), 2);
        let mut renamed = listed[0].clone();
        renamed.doc.title = "  The week  ".into();
        let saved = save(&store, "p1", renamed, Origin::Agent).unwrap();
        assert_eq!(saved.doc.title, "The week");
        assert_eq!(saved.doc.origin, Origin::Agent);
        assert_eq!(saved.doc.created, weekly.doc.created, "a page keeps when it was made");
        delete(&store, "p1", "weekly-2").unwrap();
        assert!(delete(&store, "p1", "weekly-2").is_err());
        assert_eq!(list(&store, "p1").unwrap().len(), 1);
    }

    #[test]
    fn a_project_with_a_folder_keeps_its_pages_as_yaml_files() {
        let root = scratch("root");
        // A repository where an older AVA kept the whole `.ava/` out of git: the pages show to git again.
        crate::sessions::git(&root, &["init", "-q"]).unwrap();
        fs::write(root.join(".git/info/exclude"), "# git ls-files\n.ava/\n").unwrap();
        let store = store_with(Some(&root));
        let page = create(&store, "p1", "Services", "servicesHealth", Origin::User).unwrap();
        let file = root.join(".ava/pages/services.yaml");
        assert_eq!(page.file.as_deref(), Some(file.to_string_lossy().as_ref()));
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("# An AVA page"), "{text}");
        assert!(text.contains("kind: services"), "{text}");
        assert!(store.read(|d| d.projects[0].pages.is_empty()), "nothing in ava.json");
        let exclude = fs::read_to_string(root.join(".git/info/exclude")).unwrap();
        assert_eq!(exclude, "# git ls-files\n.ava/design/\n");
        // A file written by hand shows; a broken one says why.
        fs::write(root.join(".ava/pages/launch.yml"), "title: Launch\ncreated: 1\n").unwrap();
        fs::write(root.join(".ava/pages/broken.yaml"), "title: [\n").unwrap();
        fs::write(root.join(".ava/pages/notes.txt"), "not a page").unwrap();
        let pages = list(&store, "p1").unwrap();
        assert_eq!(pages.len(), 3);
        assert_eq!(pages[0].slug, "launch");
        let broken = pages.iter().find(|p| p.slug == "broken").unwrap();
        assert!(broken.error.is_some());
        // The UI never writes the empty page it shows over a file that can't be read.
        assert!(save_from_ui(&store, "p1", broken.clone()).is_err());
        assert_eq!(
            fs::read_to_string(root.join(".ava/pages/broken.yaml")).unwrap(),
            "title: [\n"
        );
        // Saving the hand-written `.yml` writes it as `.yaml`, once.
        save(&store, "p1", pages[0].clone(), Origin::User).unwrap();
        assert!(!root.join(".ava/pages/launch.yml").exists());
        assert!(root.join(".ava/pages/launch.yaml").exists());
        delete(&store, "p1", "services").unwrap();
        assert!(!file.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn agents_write_pages_through_the_tools() {
        let store = store_with(None);
        let agent = Caller {
            project: Some("p1".into()),
            ..Caller::default()
        };
        let made = run(
            "page_write",
            &json!({ "yaml": "title: Launch\nblocks:\n  - kind: taskList\n    filter: { statuses: [todo] }\n" }),
            &store,
            &agent,
        )
        .unwrap();
        assert_eq!(made.changed.as_deref(), Some("p1"));
        assert!(made.text.contains("(launch)"), "{}", made.text);
        let yaml = run("page_read", &json!({ "slug": "launch" }), &store, &agent)
            .unwrap()
            .text;
        assert!(yaml.contains("origin: agent"), "{yaml}");
        assert!(yaml.contains("kind: taskList"), "{yaml}");
        let from_template = run(
            "page_write",
            &json!({ "template": "sprintReview", "title": "Sprint 12", "slug": "sprint-12" }),
            &store,
            &agent,
        )
        .unwrap();
        assert!(from_template.text.contains("(sprint-12)"), "{}", from_template.text);
        let listed = run("page_list", &json!({}), &store, &agent).unwrap().text;
        assert!(
            listed.contains("\"sprint-12\"") && listed.contains("\"launch\""),
            "{listed}"
        );
        assert_eq!(
            list(&store, "p1").unwrap().len(),
            2,
            "no page under the template's own slug"
        );
        // A slug that is not a file's name is refused before anything is written.
        assert!(
            run(
                "page_write",
                &json!({ "template": "weekly", "slug": "../weekly" }),
                &store,
                &agent
            )
            .is_err()
        );
        assert_eq!(list(&store, "p1").unwrap().len(), 2, "nothing left behind");
        // A wrong block says so; nothing is written.
        assert!(
            run(
                "page_write",
                &json!({ "slug": "launch", "yaml": "title: X\nblocks:\n  - kind: agents\n" }),
                &store,
                &agent
            )
            .is_err()
        );
        let kinds = run("page_kinds", &json!({}), &store, &agent).unwrap().text;
        assert!(kinds.contains("taskChart") && kinds.contains("servicesHealth"));
        run("page_delete", &json!({ "slug": "launch" }), &store, &agent).unwrap();
        assert!(run("page_read", &json!({ "slug": "launch" }), &store, &agent).is_err());
        // An agent from outside AVA reads, and writes only when the user lets it.
        store
            .write(|d| -> Result<()> {
                d.settings.board_access.outside = false;
                Ok(())
            })
            .unwrap();
        let outside = Caller::default();
        assert!(run("page_list", &json!({ "project": "Halden" }), &store, &outside).is_ok());
        assert!(
            run(
                "page_write",
                &json!({ "project": "Halden", "template": "blank" }),
                &store,
                &outside
            )
            .is_err()
        );
    }
}
